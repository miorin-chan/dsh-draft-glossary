import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { SessionHeader } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-settings'
import { jsonResponse, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { disableAutoSettingsForm } from '@miorin/dsh-plugin-knobs-ui/host'
import {
  compileTerms, exampleReferences, personalReferences, termKey,
  type CompiledTerms, type GlossaryRequest as BaseRequest, type GlossaryViews as BaseViews,
  type TermMatch, type VocabularyItem,
} from '@miorin/text-morphisms/glossary'
import { acronymView } from './acronyms.js'
import { currentSettings, fail, type GlossaryHostConfig } from './authorizations.js'
import { validId, type GlossaryVersion, type ResolvedGlossary } from './glossary.js'
import { bundledGlossary, prepareSource } from './glossary-source.js'
import { createSources } from './glossary-sources.js'
import { record, type DirectoryInfo, type ScopePreview, type WorkspaceDiscoveryView } from './sharing.js'
import { watchSharing } from './sharing-lifecycle.js'

export type { GlossaryHostConfig } from './authorizations.js'
export type { GlossaryVersion, ResolvedGlossary }

type DictationMatch = Pick<TermMatch, 'start' | 'end' | 'from' | 'to'>
export type GlossaryRequest = BaseRequest & (
  | { desktop?: never; dictation?: boolean }
  | { desktop: true; sessionId: ''; workspaceId?: never; dictation: true }
)
export type GlossaryViews = BaseViews & { readonly dictation?: (text: string) => readonly DictationMatch[] }

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/glossary/resolve'(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews | undefined>
  }
}

type Membership = Pick<Context, 'workspaceRegistry' | 'sessionPersistence'>
type GlossaryResult = ResolvedGlossary | GlossaryVersion | WorkspaceDiscoveryView | DirectoryInfo | ScopePreview
interface GlossaryStore {
  run(input: unknown, signal?: AbortSignal): Promise<GlossaryResult>
}

interface OpenGlossary extends GlossaryStore {
  resolve(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews>
  close(): Promise<void>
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

function dictationView(index: CompiledTerms, keys: ReadonlySet<string>, source: 'workspace' | 'global') {
  if (!keys.size) return () => []
  // Scan all layers first so masks, cycles and longer phrases still reserve their spans.
  return (text: string) => index.scan(text).matches
    .filter(hit => hit.source === source && keys.has(termKey(hit.from)))
    .map(({ start, end, from, to }) => ({ start, end, from, to }))
}

export function openGlossary(ctx: Membership, config: GlossaryHostConfig = {}): OpenGlossary {
  const base = prepareSource(bundledGlossary())
  const sources = createSources(ctx.workspaceRegistry)
  const lifetime = new AbortController()

  function read(workspaceId: string | null, desktop = false) {
    const { baseEnabled, sharing } = currentSettings(ctx.workspaceRegistry, config)
    const grant = desktop && workspaceId === null && sharing.desktop?.enabled ? sharing.desktop : undefined
    const state = sources.resolve(sharing, workspaceId, baseEnabled ? base.rules : [], grant ? 'desktop' : 'workspace')
    if (grant) for (const key of grant.exceptions) state.dictationKeys.delete(key)
    const stamps = state.sources.map(({ path, scope, legacy, plan }) => [path, scope, legacy, plan.stamp])
    const version = JSON.stringify([workspaceId, baseEnabled ? base.info.name : '', stamps])
    return { ...state, baseEnabled, version }
  }

  function preview(workspaceId: string | null): ScopePreview {
    const state = read(workspaceId, workspaceId === null)
    const pinnedCount = state.workspaceExamples.filter(item => item.pinned).length
    return {
      baseEnabled: state.baseEnabled,
      sources: state.sources.map(({ path, scope, plan }) => ({
        path, scope, status: plan.ready ? 'ready' : plan.stamp,
      })),
      conflicts: state.conflicts,
      selectedCount: state.selected.length, pinnedCount,
      dynamicCount: state.globalExamples.length + state.workspaceExamples.length - pinnedCount,
      dictationCount: state.dictationKeys.size,
    }
  }

  async function resolveScope(sessionId: unknown, id: unknown, signal: AbortSignal, desktop = false) {
    // Standalone editors explicitly choose a registered workspace or global.
    const workspaceId = sessionId === '' ? (id === undefined ? null : id) : await workspaceFor(ctx, sessionId)
    if (workspaceId !== null && !validId(workspaceId)) fail('invalid')
    if (id !== undefined && workspaceId !== id) fail('changed')
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    return { workspaceId, ...read(workspaceId, desktop) }
  }

  async function resolve(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews> {
    const { sessionId, workspaceId, acronyms, references, examples, dictation, desktop } = request
    signal.throwIfAborted()
    if (desktop !== undefined && (desktop !== true || sessionId !== '' || workspaceId !== undefined || dictation !== true)) {
      fail('invalid')
    }
    const state = await resolveScope(sessionId, workspaceId, signal, desktop)
    const { baseEnabled, rules } = state
    const views: GlossaryViews = examples
      ? { examples: exampleReferences(state.globalExamples, state.workspaceExamples, []) } : {}
    if (!acronyms && !references && dictation !== true) return Object.freeze(views)
    const index = compileTerms(rules)
    const vocabulary: VocabularyItem[] = state.selected.map(text => ({ text, source: 'workspace' }))
    return Object.freeze({
      ...views,
      ...(acronyms && { acronyms: acronymView(rules, baseEnabled, index.cycles, text => index.scan(text).ranges) }),
      ...(references && { references: personalReferences(index, vocabulary) }),
      ...(dictation === true && { dictation: dictationView(index, state.dictationKeys, desktop ? 'global' : 'workspace') }),
    })
  }

  async function run(input: unknown, signal = lifetime.signal): Promise<GlossaryResult> {
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    if (!record(input)) fail('invalid')
    const { action, workspaceId: id, sessionId, version } = input
    if (action === 'listWorkspaces' || action === 'prepareSharing') {
      const { baseEnabled, sharing } = currentSettings(ctx.workspaceRegistry, config)
      if (action === 'prepareSharing' && input.sharing === undefined) fail('invalid')
      const draft = action === 'prepareSharing' ? input.sharing : undefined
      return sources.discover(base.info, baseEnabled ? base.rules : [], sharing, draft)
    }
    if (action === 'inspectDirectory') return sources.inspect(input.path)
    if (action === 'previewScope') {
      if (id !== null && !validId(id)) fail('invalid')
      return preview(id)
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
  invalid: 400, limit: 400, duplicate: 400, missingPlan: 400, unreadable: 400, changed: 409, unavailable: 503,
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
  ctx.inject(['workspaceRegistry', 'sessionPersistence'], scope => {
    watchSharing(scope)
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
