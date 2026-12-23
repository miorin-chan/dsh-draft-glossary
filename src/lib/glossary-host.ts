import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionHeader } from '@deepseek-ai/dsh-session-persistence'
import type { Domain, DomainGlobalSpec, DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { resolveGlossaryAcronyms, type ResolvedAcronymCatalogue } from './acronyms.js'
import {
  GLOBAL_VOCABULARY_LIMIT, TERM_LIMIT, VOCABULARY_LIMIT, mergeTerms, mutedRule, personalReferences, termKey, termMatches,
  validateSpellings, validateTerms, vocabularyFor, type EffectiveRule, type PersonalReferences, type Rule, type VocabularyItem,
} from './glossary.js'
import {
  bundledGlossary, currentSource, parseSource, prepareSource, updateSource,
  type Source, type SourceInfo, type StoredSource,
} from './glossary-source.js'

export interface GlossaryVersion {
  workspaceId: string | null
  version: string
}

export interface ResolvedGlossary extends GlossaryVersion {
  rules: EffectiveRule[]
  baseEnabled?: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/draft-glossary/personal-references'(sessionId: string, signal?: AbortSignal, workspaceId?: string): Promise<PersonalReferences | undefined>
    'miorin/draft-glossary/acronyms'(sessionId: string, signal?: AbortSignal, workspaceId?: string): Promise<ResolvedAcronymCatalogue | undefined>
  }
}

interface Preferences {
  rules: Rule[]
  selected: string[]
  excluded: string[]
}

export interface GlossaryView extends GlossaryVersion, Preferences {
  workspaces: { id: string, title: string, path: string }[]
  globalSelected: string[]
  vocabulary: VocabularyItem[]
  inherited: EffectiveRule[]
  base: SourceInfo & { enabled: boolean }
}

interface Layer extends Preferences {
  rev: string
}

interface GlobalLayer extends Layer {
  enabled: boolean
  snapshot?: StoredSource
}

type Membership = Pick<Context, 'workspaceRegistry' | 'sessionPersistence'>
type GlossaryResult = GlossaryView | ResolvedGlossary | GlossaryVersion
interface GlossaryStore {
  run(input: unknown, signal?: AbortSignal): Promise<GlossaryResult>
}

interface OpenGlossary extends GlossaryStore {
  references(sessionId: string, signal?: AbortSignal, workspaceId?: string): Promise<PersonalReferences>
  acronyms(sessionId: string, signal?: AbortSignal, workspaceId?: string): Promise<ResolvedAcronymCatalogue>
  close(): Promise<void>
}

function fail(code: 'invalid' | 'changed' | 'unavailable' | 'denied' | 'limit'): never {
  throw Object.assign(new Error(code), { code })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The storage domain uses parse for records and safeParse for the null sentinel.
function schema<T>(parse: (value: unknown) => T) {
  return {
    parse,
    safeParse(value: unknown) {
      try { return { success: true as const, data: parse(value) } }
      catch (error) { return { success: false as const, error } }
    },
  } as DomainGlobalSpec<T>['schema']
}

function preferences(value: Record<string, unknown>, isGlobal: boolean, previous?: Preferences): Preferences {
  const rules = validateTerms(value.rules)
  const targets = new Set(rules.map(rule => rule.to ?? rule.previous))
  const selected = value.selected === undefined ? previous?.selected.filter(text => targets.has(text)) ?? []
    : validateSpellings(value.selected, isGlobal ? GLOBAL_VOCABULARY_LIMIT : VOCABULARY_LIMIT)
  if (selected.some(text => !targets.has(text))) fail('invalid')
  const excluded = value.excluded === undefined ? previous?.excluded ?? []
    : validateSpellings(value.excluded, TERM_LIMIT)
  if (isGlobal && excluded.length) fail('invalid')
  return { rules, selected, excluded }
}

function layer(value: unknown, isGlobal = false): Layer {
  if (!record(value) || typeof value.rev !== 'string' || !value.rev) fail('invalid')
  return { rev: value.rev, ...preferences(value, isGlobal) }
}

const empty: Layer = { rev: '0', rules: [], selected: [], excluded: [] }
const initial: GlobalLayer = { ...empty, enabled: true }
// Keep the original Qwen plugin's domain, version and table so all layers stay in place.
const spec = {
  name: 'qwen3_glossary', version: 1,
  global: {
    initial,
    schema: schema((value): GlobalLayer => {
      if (!record(value) || typeof value.enabled !== 'boolean') fail('invalid')
      const global = { ...layer(value, true), enabled: value.enabled }
      return value.snapshot ? { ...global, snapshot: parseSource(value.snapshot) } : global
    }),
  },
  tables: { workspaces: { valueSchema: schema(layer) } },
} satisfies DomainSpec

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
}

// Host membership is authoritative even if the active window or path changes.
// DSH SessionPersistence.stat() observes in-process unmaterialized sessions,
// so an absent stat fails closed instead of leaking global rules or mutes.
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

export async function openGlossary(ctx: Membership & Pick<Context, 'storageDomain'>, refresh = updateSource): Promise<OpenGlossary> {
  const bundled = bundledGlossary()
  const domain = await ctx.storageDomain.open(spec)
  try {
    return createStore(ctx, domain, bundled, refresh)
  } catch (error) {
    await domain.close()
    throw error
  }
}

function createStore(ctx: Membership, domain: Domain<typeof spec>, bundled: Source, refresh: typeof updateSource) {
  const local = domain.table('workspaces')
  let global = domain.global.get()
  let snapshot = currentSource(bundled, global.snapshot)
  let base = prepareSource(snapshot)
  const lifetime = new AbortController()
  let tail = Promise.resolve()

  function read(id: string | null) {
    if (id !== null && (!validId(id) || !ctx.workspaceRegistry.get(id as WorkspaceId))) fail('changed')
    const workspace = id === null ? empty : local.get(id) ?? empty
    const version = JSON.stringify([id, base.info.name, global.rev, workspace.rev])
    return { version, workspace, defaults: global.enabled ? base.rules : [] }
  }

  function list(workspaceId: string | null): GlossaryView {
    const { version, workspace, defaults } = read(workspaceId)
    const { rules, selected, excluded } = workspaceId === null ? global : workspace
    const effective = mergeTerms(defaults, global.rules, workspace.rules)
    return {
      workspaceId, version,
      workspaces: ctx.workspaceRegistry.list().map(({ id, title, path }) => ({ id, title, path })),
      rules, selected, excluded, globalSelected: workspaceId === null ? [] : global.selected,
      vocabulary: vocabularyFor(effective, global.selected, workspace.selected, workspace.excluded),
      inherited: mergeTerms(defaults, workspaceId === null ? [] : global.rules, []),
      base: { ...base.info, enabled: global.enabled },
    }
  }

  async function saveGlobal(change: Preferences | { enabled: boolean } | { snapshot: Source }) {
    const updated = 'snapshot' in change ? change.snapshot : undefined
    if (updated === snapshot) return
    const prepared = updated ? prepareSource(updated) : base
    const next = { ...global, ...change, rev: randomUUID() }
    await domain.global.set(next)
    global = next
    base = prepared
    if (updated) snapshot = updated
  }

  async function resolveScope(sessionId: unknown, id: unknown, signal: AbortSignal) {
    // Standalone editors explicitly choose a registered workspace or global.
    const workspaceId = sessionId === '' ? id : await workspaceFor(ctx, sessionId)
    if (workspaceId !== null && !validId(workspaceId)) fail('invalid')
    if (id !== undefined && workspaceId !== id) fail('changed')
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    return { workspaceId, ...read(workspaceId), global }
  }

  async function references(sessionId: string, signal = lifetime.signal, workspaceId?: string) {
    signal.throwIfAborted()
    const id = sessionId === '' && workspaceId === undefined ? null : workspaceId
    const state = await resolveScope(sessionId, id, signal)
    const { workspace } = state
    const rules = mergeTerms(state.defaults, state.global.rules, workspace.rules)
    return personalReferences(rules, vocabularyFor(rules, state.global.selected, workspace.selected, workspace.excluded))
  }

  async function acronyms(sessionId: string, signal = lifetime.signal, workspaceId?: string): Promise<ResolvedAcronymCatalogue> {
    signal.throwIfAborted()
    const id = sessionId === '' && workspaceId === undefined ? null : workspaceId
    const state = await resolveScope(sessionId, id, signal)
    const rules = mergeTerms(state.defaults, state.global.rules, state.workspace.rules)
    const resolved = resolveGlossaryAcronyms(rules, state.global.enabled)
    return Object.freeze({
      entries: Object.freeze(resolved.entries.map(item => Object.freeze(item))),
      disabled: Object.freeze([...resolved.disabled]),
    })
  }

  async function run(input: unknown, signal = lifetime.signal): Promise<GlossaryResult> {
    signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    if (!record(input)) fail('invalid')
    const { action, workspaceId: id, sessionId, version, enabled } = input
    if (action === 'resolve' || action === 'check') {
      const state = await resolveScope(sessionId, id, signal)
      const { workspaceId } = state
      if (action === 'check') {
        if (workspaceId !== id || version !== state.version) fail('changed')
        return { workspaceId, version }
      }
      return {
        workspaceId,
        version: state.version,
        rules: mergeTerms(state.defaults, state.global.rules, state.workspace.rules),
        baseEnabled: state.global.enabled,
      }
    }
    if (id !== null && !validId(id)) fail('invalid')
    if (action === 'list') return list(id)
    const checkVersion = () => {
      if (version !== read(id).version) fail('changed')
    }

    // Keep downloads outside the queue. Recheck both revisions before publishing a change.
    const enqueue = (commit: () => Promise<void>) => {
      const write = tail.then(async () => {
        signal.throwIfAborted()
        lifetime.signal.throwIfAborted()
        checkVersion()
        await commit()
        return list(id)
      })
      tail = write.then(() => {}, () => {})
      return write
    }

    if (action === 'save') {
      checkVersion()
      const previous = id === null ? global : read(id).workspace
      const next = preferences(input, id === null, previous)
      if (next.selected.some(text => !previous.selected.includes(text) && !next.rules.some(rule => rule.to === text))) fail('invalid')
      const known = new Set([...global.selected, ...previous.excluded])
      if (next.excluded.some(text => !known.has(text))) fail('invalid')
      return enqueue(() => id === null ? saveGlobal(next) : local.put(id, { rev: randomUUID(), ...next }))
    }
    if (id !== null) fail('invalid')
    if (action === 'base' && typeof enabled === 'boolean') {
      checkVersion()
      return enqueue(() => saveGlobal({ enabled }))
    }
    if (action !== 'update') fail('invalid')
    checkVersion()
    const updated = await refresh(snapshot, AbortSignal.any([signal, lifetime.signal]))
    return enqueue(() => saveGlobal({ snapshot: updated }))
  }

  return {
    run, references, acronyms,
    async close() {
      lifetime.abort()
      await tail
      await domain.close()
    },
  }
}

const statuses = { invalid: 400, duplicate: 400, cycle: 400, limit: 400, vocabularyLimit: 400, changed: 409, update: 502, unavailable: 503 }
function errorCode(error: unknown): keyof typeof statuses {
  if (error instanceof SyntaxError) return 'invalid'
  if (record(error) && typeof error.code === 'string' && Object.hasOwn(statuses, error.code)) {
    return error.code as keyof typeof statuses
  }
  return 'unavailable'
}

// DSH admits only authenticated owners to exact Fetch routes.
export function glossaryRoute(store: GlossaryStore): ConnectionFetchRoute {
  const headers = { 'Cache-Control': 'no-store' }
  return {
    path: '/api/draft-glossary', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return Response.json({ error: 'invalid' }, { status: 415, headers })
      }
      try {
        const body = await request.text()
        if (body.length > 512 * 1024) fail('limit')
        return Response.json(await store.run(JSON.parse(body), request.signal), { headers })
      } catch (error) {
        const code = errorCode(error)
        return Response.json({ error: code }, { status: statuses[code], headers })
      }
    },
  }
}

export function glossaryTool(ctx: Membership & Pick<Context, 'sandboxPolicy'>, store: GlossaryStore) {
  return {
    name: 'draft_glossary',
    description: 'Manage draft terminology with full access. List first and pass its version. Put sets a spelling, disable mutes it, remove restores inheritance. Base and update are global only. Change dictation vocabulary only at the user’s request. A refinement model may receive these names even when absent from speech. This tool cannot authorize sending.',
    parameters: {
      type: 'object', required: ['action', 'scope'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'put', 'disable', 'remove', 'base', 'update', 'vocabulary'] },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        version: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
        enabled: { type: 'boolean' }, query: { type: 'string' },
        selected: { type: 'array', items: { type: 'string' }, description: 'Vocabulary only. Replace selected local preferred spellings, up to 2 global or 8 workspace.' },
        excluded: { type: 'array', items: { type: 'string' }, description: 'Workspace vocabulary only. Replace the list of excluded global spellings.' },
      },
    },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    async execute(input, exec) {
      const session = exec.agent?.session
      if (!session || ctx.sandboxPolicy.resolve({ session }).mode !== 'danger-full-access') fail('denied')
      if (!record(input) || (input.scope !== 'global' && input.scope !== 'workspace')) fail('invalid')
      const { action, version, from, to, query = '' } = input
      if (typeof query !== 'string') fail('invalid')
      const workspaceId = input.scope === 'global' ? null : await workspaceFor(ctx, session.id)
      if (input.scope === 'workspace' && !workspaceId) fail('unavailable')
      if (action !== 'vocabulary' && ('selected' in input || 'excluded' in input)) fail('invalid')
      const run = async (options: { action: 'list' | 'save' | 'base' | 'update', rules?: Rule[], enabled?: unknown,
        selected?: unknown, excluded?: unknown }) => {
        const result = await store.run({ ...options, workspaceId, version }, exec.signal)
        if (!('base' in result)) fail('unavailable')
        return result
      }
      let view = await run({ action: 'list' })
      if (action === 'update' || action === 'base') view = await run({ action, enabled: input.enabled })
      else if (action === 'vocabulary') {
        if (input.selected === undefined && input.excluded === undefined) fail('invalid')
        view = await run({ action: 'save', rules: view.rules, selected: input.selected, excluded: input.excluded })
      } else if (action !== 'list') {
        if (action !== 'put' && action !== 'remove' && action !== 'disable') fail('invalid')
        if (typeof from !== 'string' || !from.trim()) fail('invalid')
        const key = termKey(from)
        const rules = view.rules.filter(item => termKey(item.from) !== key)
        if (action === 'remove' && rules.length === view.rules.length) fail('invalid')
        if (action === 'put') {
          if (to !== undefined && typeof to !== 'string') fail('invalid')
          rules.push({ from, to: to ?? from })
        }
        if (action === 'disable') rules.push(mutedRule(view.rules, from))
        view = await run({ action: 'save', rules })
      }
      const needle = termKey(query)
      const match = (rule: Rule) => termMatches(rule, needle)
      return JSON.stringify({ version: view.version, base: view.base, rules: view.rules.filter(match),
        selected: view.selected, excluded: view.excluded, globalSelected: view.globalSelected, vocabulary: view.vocabulary,
        ...(needle && { inherited: view.inherited.filter(match).slice(0, 50) }) })
    },
  } satisfies ToolDefinition
}

export function registerGlossary(ctx: Context) {
  ctx.inject(['storageDomain', 'workspaceRegistry', 'sessionPersistence'], function glossary(scope) {
    // Register immediately, sharing one open across callers. The previous plugin
    // may still own the domain during reload, so a failed open must be retryable.
    let ready: Promise<OpenGlossary | undefined> | undefined
    let closed = false
    async function service() {
      if (closed) fail('unavailable')
      ready ??= openGlossary(scope).catch(() => {
        ready = undefined
        scope.logger.warn('Could not open the draft glossary')
        return undefined
      })
      const instance = await ready
      if (closed || !instance) fail('unavailable')
      return instance
    }
    const store: GlossaryStore = { async run(input, signal) { return (await service()).run(input, signal) } }
    scope.effect(() => async () => {
      closed = true
      await (await ready)?.close()
    })
    scope.on('miorin/draft-glossary/personal-references', async (sessionId, signal, workspaceId) => {
      if (signal?.aborted) return
      try { return await (await service()).references(sessionId, signal, workspaceId) }
      catch { return undefined }
    })
    scope.on('miorin/draft-glossary/acronyms', async (sessionId, signal, workspaceId) => {
      if (signal?.aborted) return
      try { return await (await service()).acronyms(sessionId, signal, workspaceId) }
      catch { return undefined }
    })
    scope.inject(['connection'], child => {
      child.effect(() => child.connection.fetch.register(glossaryRoute(store)))
    })
    scope.inject(['tools', 'sandboxPolicy', 'workspaceRegistry', 'sessionPersistence'], child => {
      child.effect(() => child.tools.register(glossaryTool(child, store)))
    })
  })
}
