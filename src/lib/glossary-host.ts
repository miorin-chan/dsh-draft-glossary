import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { SessionHeader } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-settings'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { jsonResponse, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { disableAutoSettingsForm, readVolatile, type VolatileLike } from '@miorin/dsh-plugin-knobs-ui/host'
import {
  compileTerms, exampleKey, exampleReferences, mergeTerms, personalReferences, termKey,
  type CompiledTerms, type Example, type GlossaryRequest as BaseRequest, type GlossaryViews as BaseViews,
  type TermMatch, type VocabularyItem,
} from '@miorin/text-morphisms/glossary'
import { acronymView } from './acronyms.js'
import {
  VOCABULARY_LIMIT, WORKSPACE_PATH_LIMIT, validId,
  type DiscoveredWorkspaceItem, type GlossaryVersion, type ResolvedGlossary, type WorkspaceDiscoveryView,
} from './glossary.js'
import { bundledGlossary, prepareSource } from './glossary-source.js'
import { createWorkspacePlanCache, normalizeWorkspacePath } from './workspace-plans.js'

export type { GlossaryVersion, ResolvedGlossary }

type DictationMatch = Pick<TermMatch, 'start' | 'end' | 'from' | 'to'>
export type GlossaryRequest = BaseRequest & { dictation?: boolean }
export type GlossaryViews = BaseViews & { readonly dictation?: (text: string) => readonly DictationMatch[] }

export interface GlossaryHostConfig {
  readonly baseEnabled?: VolatileLike<boolean> | boolean
  readonly paths?: VolatileLike<readonly string[]> | readonly string[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/glossary/resolve'(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews | undefined>
  }
}

type Membership = Pick<Context, 'workspaceRegistry' | 'sessionPersistence'>
type GlossaryResult = ResolvedGlossary | GlossaryVersion | WorkspaceDiscoveryView | { path: string }
interface GlossaryStore {
  run(input: unknown, signal?: AbortSignal): Promise<GlossaryResult>
}

interface OpenGlossary extends GlossaryStore {
  resolve(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews>
  close(): Promise<void>
}

function fail(code: 'invalid' | 'changed' | 'unavailable' | 'limit' | 'missingPlan'): never {
  throw Object.assign(new Error(code), { code })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readConfig(config?: GlossaryHostConfig): { baseEnabled: boolean; paths: string[] } {
  const baseEnabled = Boolean(readVolatile(config?.baseEnabled, true))
  const rawPaths = readVolatile<readonly string[]>(config?.paths, [])
  const paths: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(rawPaths)) {
    for (const raw of rawPaths) {
      let normalized: string
      try {
        normalized = normalizeWorkspacePath(raw)
      } catch {
        continue
      }
      if (seen.has(normalized)) continue
      seen.add(normalized)
      paths.push(normalized)
      if (paths.length >= WORKSPACE_PATH_LIMIT) break
    }
  }
  return { baseEnabled, paths }
}

// Host membership is authoritative even if the active window or path changes.
// DSH SessionPersistence.stat() observes in-process unmaterialized sessions,
// so an absent stat fails closed instead of leaking enabled rules.
async function workspaceFor(ctx: Membership, value: unknown) {
  if (!validId(value)) fail('invalid')
  const sessionId = value as SessionHeader['id']
  const lookup = () => ctx.workspaceRegistry.list().filter(ws => ws.sessionIds.includes(sessionId))
  let entries = lookup()
  if (!entries.length) {
    if (!(await ctx.sessionPersistence.stat(sessionId))) fail('unavailable')
    entries = lookup()
  }
  if (entries.length > 1) fail('unavailable')
  return entries[0]?.id ?? null
}

function dictationView(index: CompiledTerms, keys?: ReadonlySet<string>) {
  if (!keys?.size) return () => []
  // Scan all layers first so masks, cycles and longer phrases still reserve their spans.
  return (text: string) => index.scan(text).matches
    .filter(hit => hit.source === 'workspace' && keys.has(termKey(hit.from)))
    .map(({ start, end, from, to }) => ({ start, end, from, to }))
}

export function openGlossary(ctx: Membership, config?: GlossaryHostConfig): OpenGlossary {
  const base = prepareSource(bundledGlossary())
  const planCache = createWorkspacePlanCache()
  const lifetime = new AbortController()

  function workspaceDir(workspaceId: string | null): string | null {
    if (workspaceId === null) return null
    const ws = ctx.workspaceRegistry.get(workspaceId as WorkspaceId)
    if (!ws) return null
    try {
      return normalizeWorkspacePath(ctx.workspaceRegistry.environments.mainDirectory(ws.defaultEnvironmentId))
    } catch {
      return null
    }
  }

  function listWorkspaces(): WorkspaceDiscoveryView {
    const { paths } = readConfig(config)
    const registered: { title: string; path: string }[] = []
    const registeredByPath = new Map<string, string>()
    for (const { title, defaultEnvironmentId } of ctx.workspaceRegistry.list()) {
      let path: string
      try {
        path = normalizeWorkspacePath(ctx.workspaceRegistry.environments.mainDirectory(defaultEnvironmentId))
      } catch {
        continue
      }
      if (registeredByPath.has(path)) continue
      const label = title.trim() || basename(path) || path
      registeredByPath.set(path, label)
      registered.push({ title: label, path })
    }
    const addedSet = new Set(paths)
    planCache.prune(new Set([...paths, ...registered.map(item => item.path)]))

    const describe = (path: string, title: string): DiscoveredWorkspaceItem => {
      const loaded = planCache.read(path)
      return { title, path, ready: loaded.ready, ruleCount: loaded.rules.length, exampleCount: loaded.examples.length }
    }
    const added = paths.map(path => describe(path, registeredByPath.get(path) ?? (basename(path) || path)))
    const recommended = registered
      .filter(item => !addedSet.has(item.path))
      .map(item => describe(item.path, item.title))
      .sort((a, b) => Number(b.ready) - Number(a.ready))
    return { base: base.info, added, recommended }
  }

  function read(workspaceId: string | null) {
    if (workspaceId !== null && (!validId(workspaceId) || !ctx.workspaceRegistry.get(workspaceId as WorkspaceId))) {
      fail('changed')
    }
    const { baseEnabled, paths } = readConfig(config)
    const currentDir = workspaceDir(workspaceId)
    const activeCurrentDir = currentDir !== null && paths.includes(currentDir) ? currentDir : null
    const otherDirs = paths.filter(path => path !== activeCurrentDir)
    const stamps = paths.map(path => [path, planCache.read(path).stamp] as const)
    const currentPlan = activeCurrentDir ? planCache.read(activeCurrentDir) : undefined
    const otherPlans = otherDirs.map(path => planCache.read(path)).filter(entry => entry.ready)
    const defaults = baseEnabled ? base.rules : []
    const otherRules = otherPlans.flatMap(entry => entry.rules)
    const currentRules = currentPlan?.ready ? currentPlan.rules : []
    const rules = mergeTerms(defaults, otherRules, currentRules)
    const version = JSON.stringify([workspaceId, baseEnabled ? base.info.name : '', stamps])
    return { version, baseEnabled, rules, currentPlan, otherPlans }
  }

  async function resolveScope(sessionId: unknown, id: unknown, signal: AbortSignal) {
    // Standalone editors explicitly choose a registered workspace or global.
    const workspaceId = sessionId === '' ? (id === undefined ? null : id) : await workspaceFor(ctx, sessionId)
    if (workspaceId !== null && !validId(workspaceId)) fail('invalid')
    if (id !== undefined && workspaceId !== id) fail('changed')
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    return { workspaceId, ...read(workspaceId) }
  }

  async function resolve(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews> {
    const { sessionId, workspaceId, acronyms, references, examples, dictation } = request
    signal.throwIfAborted()
    const isStandaloneGlobal = sessionId === '' && workspaceId === undefined
    const id = isStandaloneGlobal ? null : workspaceId
    const { baseEnabled, rules, currentPlan, otherPlans } = await resolveScope(sessionId, id, signal)

    let exampleView: ReturnType<typeof exampleReferences> | undefined
    if (examples === true) {
      const seen = new Set<string>()
      const otherDynamic: Example[] = []
      for (const plan of otherPlans) {
        for (const item of plan.examples) {
          const key = exampleKey(item.text)
          if (seen.has(key)) continue
          seen.add(key)
          otherDynamic.push({ text: item.text })
        }
      }
      const currentExamples = currentPlan?.ready ? currentPlan.examples : []
      exampleView = exampleReferences(otherDynamic, currentExamples, [])
    }

    const views: GlossaryViews = exampleView ? { examples: exampleView } : {}
    if (!acronyms && !references && dictation !== true) return Object.freeze(views)
    const index = compileTerms(rules)
    const vocabulary: VocabularyItem[] = currentPlan?.ready
      ? currentPlan.selected
          .filter(word => !index.cycles.has(termKey(word)))
          .slice(0, VOCABULARY_LIMIT)
          .map(text => ({ text, source: 'workspace' as const }))
      : []
    return Object.freeze({
      ...views,
      ...(acronyms && { acronyms: acronymView(rules, baseEnabled, index.cycles, text => index.scan(text).ranges) }),
      ...(references && { references: personalReferences(index, vocabulary) }),
      ...(dictation === true && { dictation: dictationView(index, currentPlan?.ready ? currentPlan.dictationKeys : undefined) }),
    })
  }

  async function run(input: unknown, signal = lifetime.signal): Promise<GlossaryResult> {
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    if (!record(input)) fail('invalid')
    const { action, workspaceId: id, sessionId, version } = input
    if (action === 'listWorkspaces') return listWorkspaces()
    if (action === 'validatePath') {
      const path = normalizeWorkspacePath(input.path)
      if (!planCache.read(path).ready) fail('missingPlan')
      return { path }
    }
    if (action === 'resolve' || action === 'check') {
      const state = await resolveScope(sessionId, id, signal)
      if (action === 'check') {
        if (state.workspaceId !== id || version !== state.version) fail('changed')
        return { workspaceId: state.workspaceId, version }
      }
      return {
        workspaceId: state.workspaceId,
        version: state.version,
        rules: state.rules,
        baseEnabled: state.baseEnabled,
      }
    }
    fail('invalid')
  }

  return {
    run,
    resolve,
    async close() {
      lifetime.abort()
    },
  }
}

const statuses = {
  invalid: 400, limit: 400, missingPlan: 400, changed: 409, unavailable: 503,
}
function errorCode(error: unknown): keyof typeof statuses {
  if (error instanceof SyntaxError) return 'invalid'
  if (record(error) && typeof error.code === 'string' && Object.hasOwn(statuses, error.code)) {
    return error.code as keyof typeof statuses
  }
  return 'unavailable'
}

// DSH admits only authenticated owners to exact Fetch routes.
export function glossaryRoute(store: GlossaryStore) {
  return {
    path: '/api/draft-glossary',
    methods: ['POST'] as const,
    requestBody: 'buffered' as const,
    async fetch(request: Request) {
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return jsonResponse({ error: 'invalid' }, 415)
      }
      try {
        const body = await request.text()
        if (body.length > 512 * 1024) fail('limit')
        return jsonResponse(await store.run(JSON.parse(body), request.signal))
      } catch (error) {
        const code = errorCode(error)
        return jsonResponse({ error: code }, statuses[code])
      }
    },
  }
}

export function registerGlossary(ctx: Pick<Context, 'fiber' | 'inject' | 'on'>, config: GlossaryHostConfig = {}) {
  disableAutoSettingsForm(ctx, 'dsh-draft-glossary: settings')
  // Only an absent provider yields undefined. Cordis serial also skips null and false.
  let activeStore: OpenGlossary | undefined
  ctx.on('miorin/glossary/resolve', async (request, signal) => {
    signal.throwIfAborted()
    if (!activeStore) fail('unavailable')
    return activeStore.resolve(request, signal)
  })
  ctx.inject(['workspaceRegistry', 'sessionPersistence'], function glossary(scope: Membership & Pick<Context, 'effect' | 'inject'>) {
    const store = openGlossary(scope, config)
    activeStore = store
    scope.effect(() => async () => {
      if (activeStore === store) activeStore = undefined
      await store.close()
    }, 'dsh-draft-glossary: store')
    scope.inject(['connection'], (child: Pick<Context, 'connection' | 'effect'>) => {
      const route = glossaryRoute(store)
      registerFetchRoute(child, {
        path: route.path,
        methods: [...route.methods],
        requestBody: route.requestBody,
        handle: request => route.fetch(request),
      })
    })
  })
}
