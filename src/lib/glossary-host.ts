import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionHeader } from '@deepseek-ai/dsh-session-persistence'
import type { Domain, DomainGlobalSpec, DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import {
  EXAMPLE_LENGTH, EXAMPLE_LIMIT, PINNED_LIMIT, compileTerms, exampleKey, exampleReferences, mergeTerms, mutedRule,
  personalReferences, termKey, termMatches, vocabularyFor,
  type EffectiveRule, type Example, type GlossaryRequest, type GlossaryViews, type Rule, type VocabularyItem,
} from '@miorin/text-morphisms/glossary'
import { acronymView } from './acronyms.js'
import {
  GLOBAL_VOCABULARY_LIMIT, TERM_LIMIT, VOCABULARY_LIMIT, validateExamples, validateExcludedExamples,
  validateSpellings, validateTerms,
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
  baseEnabled: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/glossary/resolve'(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews | undefined>
  }
}

interface Preferences {
  rules: Rule[]
  selected: string[]
  excluded: string[]
}

interface WorkspaceExamples {
  examples: Example[]
  excludedExamples: string[]
}

export interface GlossaryView extends GlossaryVersion, Preferences, WorkspaceExamples {
  workspaces: { id: string, title: string, path: string }[]
  globalSelected: string[]
  globalExamples: Example[]
  vocabulary: VocabularyItem[]
  inherited: EffectiveRule[]
  base: SourceInfo & { enabled: boolean }
}

interface Layer extends Preferences {
  rev: string
  examples: Example[]
}

interface GlobalLayer extends Layer {
  enabled: boolean
  snapshot?: StoredSource
}

type Membership = Pick<Context, 'workspaceRegistry' | 'sessionPersistence'>
type GlossaryResult = GlossaryView | ResolvedGlossary | GlossaryVersion
interface GlossaryStore {
  run(input: unknown, signal?: AbortSignal, beforeWrite?: () => Promise<void>): Promise<GlossaryResult>
}

interface OpenGlossary extends GlossaryStore {
  resolve(request: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews>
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

function layer(value: Record<string, unknown>, isGlobal: boolean): Layer {
  if (typeof value.rev !== 'string' || !value.rev) fail('invalid')
  const examples = value.examples === undefined ? [] : validateExamples(value.examples)
  return { rev: value.rev, ...preferences(value, isGlobal), examples }
}

const empty: Layer = { rev: '0', rules: [], selected: [], excluded: [], examples: [] }
const emptyWorkspace: Layer & WorkspaceExamples = { ...empty, excludedExamples: [] }
const initial: GlobalLayer = { ...empty, enabled: true }
// Keep the original Qwen plugin's domain, version and table so all layers stay in place.
const spec = {
  name: 'qwen3_glossary', version: 1,
  global: {
    initial,
    schema: schema((value): GlobalLayer => {
      if (!record(value) || typeof value.enabled !== 'boolean' || 'excludedExamples' in value) fail('invalid')
      const global = { ...layer(value, true), enabled: value.enabled }
      return value.snapshot ? { ...global, snapshot: parseSource(value.snapshot) } : global
    }),
  },
  tables: { workspaces: { valueSchema: schema((value): Layer & WorkspaceExamples => {
    if (!record(value)) fail('invalid')
    const excludedExamples = value.excludedExamples === undefined ? [] : validateExcludedExamples(value.excludedExamples)
    return { ...layer(value, false), excludedExamples }
  }) } },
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
    const workspace = id === null ? emptyWorkspace : local.get(id) ?? emptyWorkspace
    const version = JSON.stringify([id, base.info.name, global.rev, workspace.rev])
    return { version, workspace, defaults: global.enabled ? base.rules : [] }
  }

  function list(workspaceId: string | null): GlossaryView {
    const { version, workspace, defaults } = read(workspaceId)
    const { rules, selected, excluded, examples } = workspaceId === null ? global : workspace
    const effective = mergeTerms(defaults, global.rules, workspace.rules)
    return {
      workspaceId, version,
      workspaces: ctx.workspaceRegistry.list().map(({ id, title, path }) => ({ id, title, path })),
      rules, selected, excluded, globalSelected: workspaceId === null ? [] : global.selected,
      examples, excludedExamples: workspace.excludedExamples, globalExamples: workspaceId === null ? [] : global.examples,
      vocabulary: vocabularyFor(effective, global.selected, workspace.selected, workspace.excluded, VOCABULARY_LIMIT),
      inherited: mergeTerms(defaults, workspaceId === null ? [] : global.rules, []),
      base: { ...base.info, enabled: global.enabled },
    }
  }

  async function saveGlobal(change: Preferences | { examples: Example[] } | { enabled: boolean } | { snapshot: Source }) {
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

  async function resolve({ sessionId, workspaceId, acronyms, references, examples }: GlossaryRequest, signal: AbortSignal): Promise<GlossaryViews> {
    signal.throwIfAborted()
    const id = sessionId === '' && workspaceId === undefined ? null : workspaceId
    const { defaults, global, workspace } = await resolveScope(sessionId, id, signal)
    const views = examples === true
      ? { examples: exampleReferences(global.examples, workspace.examples, workspace.excludedExamples) } : {}
    if (!acronyms && !references) return Object.freeze(views)
    const rules = mergeTerms(defaults, global.rules, workspace.rules)
    const index = compileTerms(rules)
    return Object.freeze({
      ...views,
      ...(acronyms && { acronyms: acronymView(rules, global.enabled, index.cycles, text => index.scan(text).ranges) }),
      ...(references && { references: personalReferences(index,
        vocabularyFor(rules, global.selected, workspace.selected, workspace.excluded, VOCABULARY_LIMIT, index.cycles)) }),
    })
  }

  async function run(input: unknown, signal = lifetime.signal, beforeWrite?: () => Promise<void>): Promise<GlossaryResult> {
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
      const current = read(id)
      if (version !== current.version) fail('changed')
      return current
    }

    // Keep downloads outside the queue. Recheck both revisions before publishing a change.
    const enqueue = (commit: () => Promise<void>) => {
      const write = tail.then(async () => {
        if (beforeWrite) await beforeWrite()
        signal.throwIfAborted()
        lifetime.signal.throwIfAborted()
        checkVersion()
        await commit()
        return list(id)
      })
      tail = write.then(() => {}, () => {})
      return write
    }

    if (action === 'saveExamples') {
      const { workspace } = checkVersion()
      const examples = validateExamples(input.examples)
      const excludedExamples = validateExcludedExamples(input.excludedExamples)
      if (id === null) {
        if (excludedExamples.length) fail('invalid')
        return enqueue(() => saveGlobal({ examples }))
      }
      const known = new Set([...global.examples.map(item => exampleKey(item.text)), ...workspace.excludedExamples])
      if (excludedExamples.some(key => !known.has(key))) fail('invalid')
      return enqueue(() => local.put(id, { ...workspace, examples, excludedExamples, rev: randomUUID() }))
    }
    if (action === 'save') {
      const { workspace } = checkVersion()
      const previous = id === null ? global : workspace
      const next = preferences(input, id === null, previous)
      if (next.selected.some(text => !previous.selected.includes(text) && !next.rules.some(rule => rule.to === text))) fail('invalid')
      const known = new Set([...global.selected, ...previous.excluded])
      if (next.excluded.some(text => !known.has(text))) fail('invalid')
      return enqueue(() => id === null ? saveGlobal(next) : local.put(id, { ...workspace, ...next, rev: randomUUID() }))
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
    run, resolve,
    async close() {
      lifetime.abort()
      await tail
      await domain.close()
    },
  }
}

const statuses = {
  invalid: 400, duplicate: 400, cycle: 400, limit: 400, vocabularyLimit: 400, exampleLimit: 400, pinnedLimit: 400,
  changed: 409, update: 502, unavailable: 503,
}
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

// Only the localized prompt contains personal text. Keep it out of the audit reason.
function approvalText(global: boolean, action: string, detail: string) {
  const actions = ['list', 'put', 'disable', 'remove', 'base', 'update', 'vocabulary', 'disableBase', 'listExamples', 'saveExamples']
  const index = actions.indexOf(action)
  if (index < 0) fail('invalid')
  const render = (scope: string, labels: string) => `${scope} · ${labels.split('|')[index]}${detail ? ` ${detail}` : ''}`
  return {
    en: render(global ? 'Personal glossary' : 'Workspace glossary', 'Read|Set|Disable|Remove|Enable base|Download base update|Replace dictation preferences|Disable base|Read examples|Replace all examples. If enabled, refinement may send these sentences to the model.'),
    zh: render(global ? '个人全局词表' : '当前工作区词表', '读取|设置|停用|移除|启用基础词库|下载并更新基础词库|替换口述随附设置|关闭基础词库|读取例句|替换全部例句。开启例句参考后，这些句子可能发送给润色模型。'),
    ja: render(global ? '個人用語集' : 'ワークスペース用語集', '読み取り|設定|無効化|削除|基本辞書を有効にする|基本辞書を更新|音声入力設定を置換|基本辞書を無効にする|例文を読み取る|すべての例文を置き換えます。例文の参照が有効な場合、これらの文が推敲モデルに送信されることがあります。'),
    de: render(global ? 'Persönliches Glossar' : 'Arbeitsbereichsglossar', 'Lesen|Festlegen|Deaktivieren|Entfernen|Basis aktivieren|Basis aktualisieren|Diktiervorgaben ersetzen|Basis deaktivieren|Beispielsätze lesen|Alle Beispielsätze ersetzen. Bei aktivierter Referenz können diese Sätze an das Überarbeitungsmodell gesendet werden.'),
    es: render(global ? 'Glosario personal' : 'Glosario del espacio de trabajo', 'Leer|Definir|Desactivar|Eliminar|Activar base|Actualizar base|Reemplazar preferencias de dictado|Desactivar base|Leer ejemplos|Reemplazar todos los ejemplos. Si se usan como referencia, estas frases pueden enviarse al modelo de revisión.'),
    fr: render(global ? 'Glossaire personnel' : 'Glossaire de cet espace', 'Lire|Définir|Désactiver|Supprimer|Activer la base|Mettre à jour la base|Remplacer les préférences de dictée|Désactiver la base|Lire les exemples|Remplacer tous les exemples. Si leur utilisation est activée, ces phrases peuvent être envoyées au modèle de révision.'),
    pt: render(global ? 'Glossário pessoal' : 'Glossário do espaço de trabalho', 'Ler|Definir|Desativar|Remover|Ativar base|Atualizar base|Substituir preferências de ditado|Desativar base|Ler exemplos|Substituir todos os exemplos. Se usados como referência, estes exemplos podem ser enviados ao modelo de revisão.'),
    ru: render(global ? 'Личный глоссарий' : 'Глоссарий рабочей области', 'Прочитать|Задать|Отключить|Удалить|Включить базу|Обновить базу|Заменить настройки диктовки|Отключить базу|Прочитать примеры|Заменить все примеры. Если включено использование примеров, эти фразы могут быть отправлены модели редактирования.'),
  }
}

export function glossaryTool(ctx: Membership & Pick<Context, 'sandboxPolicy' | 'get'>, store: GlossaryStore) {
  return {
    name: 'draft_glossary',
    description: 'Manage draft terms and examples. Start with list or listExamples and pass its version. Without full access, writes and global reads need one-time approval. Workspace reads omit global names. Put sets a spelling, disable mutes it, remove restores inheritance. Base and update are global only. Suggest dynamic examples for review. Change examples or dictation vocabulary only on explicit request. Refinement may send them to the model even if unspoken. This tool cannot authorize sending.',
    parameters: {
      type: 'object', required: ['action', 'scope'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'put', 'disable', 'remove', 'base', 'update', 'vocabulary', 'listExamples', 'saveExamples'] },
        scope: { type: 'string', enum: ['global', 'workspace'] },
        version: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
        enabled: { type: 'boolean' }, query: { type: 'string' },
        selected: { type: 'array', items: { type: 'string' }, description: 'Vocabulary only. Replace selected local preferred spellings, up to 2 global or 8 workspace.' },
        excluded: { type: 'array', items: { type: 'string' }, description: 'Workspace vocabulary only. Replace the list of excluded global spellings.' },
        examples: {
          type: 'array', maxItems: EXAMPLE_LIMIT,
          description: `saveExamples replaces this layer. Append to listExamples to keep existing entries and pins. Use natural sentences, never raw code or transcripts. Omit pinned for dynamic entries. Pin up to ${PINNED_LIMIT}.`,
          items: {
            type: 'object', required: ['text'], additionalProperties: false,
            properties: { text: { type: 'string', maxLength: EXAMPLE_LENGTH }, pinned: { type: 'boolean', enum: [true] } },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }] },
    async execute(input, exec) {
      const agent = exec.agent
      if (!agent?.session) fail('denied')
      const { session } = agent
      const mode = ctx.sandboxPolicy.resolve({ session }).mode
      const full = mode === 'danger-full-access'
      if (!record(input) || (input.scope !== 'global' && input.scope !== 'workspace')) fail('invalid')
      const { action, version, from, to, query = '' } = input
      if (typeof query !== 'string' || typeof action !== 'string') fail('invalid')
      const exampleAction = action === 'listExamples' || action === 'saveExamples'
      const reading = action === 'list' || action === 'listExamples'
      if ('excludedExamples' in input || (action !== 'saveExamples' && 'examples' in input)) fail('invalid')
      if (exampleAction && ('from' in input || 'to' in input || 'enabled' in input || 'query' in input)) fail('invalid')
      const sessionWorkspace = input.scope === 'workspace' || exampleAction ? await workspaceFor(ctx, session.id) : undefined
      const workspaceId = input.scope === 'global' ? null : sessionWorkspace
      if (input.scope === 'workspace' && !workspaceId) fail('unavailable')
      if (action !== 'vocabulary' && ('selected' in input || 'excluded' in input)) fail('invalid')
      const checkSession = async () => {
        if (sessionWorkspace !== undefined && await workspaceFor(ctx, session.id) !== sessionWorkspace) fail('changed')
      }
      const authorize = async (detail = '', operation = action) => {
        if (full || (mode === 'workspace-write' && workspaceId && reading)) return
        const approval = ctx.get('approval')
        if (!approval) fail('denied')
        const outcome = await approval.request({
          agent, toolName: 'draft_glossary', callId: exec.callId, signal: exec.signal,
          reason: `Glossary ${workspaceId ? 'workspace' : 'global'} ${operation}`,
          displayReason: approvalText(!workspaceId, operation, detail),
        })
        if (outcome !== 'allowed-once') fail('denied')
        exec.signal.throwIfAborted()
      }
      const run = async (options: { action: 'list' | 'save' | 'base' | 'update' | 'saveExamples', rules?: Rule[], enabled?: unknown,
        selected?: unknown, excluded?: unknown, examples?: Example[], excludedExamples?: string[] }) => {
        const result = await store.run({ ...options, workspaceId, version }, exec.signal, checkSession)
        if (!('base' in result)) fail('unavailable')
        return result
      }
      if (reading) await authorize()
      let view = await run({ action: 'list' })
      // Membership may change during approval or the first, asynchronous storage open.
      // Reads check before disclosure. Writes check in the queue just before commit.
      if (reading) {
        await checkSession()
        exec.signal.throwIfAborted()
      } else if (version !== view.version) fail('changed')
      if (exampleAction) {
        if (action === 'saveExamples') {
          const examples = validateExamples(input.examples)
          await authorize(JSON.stringify(examples))
          view = await run({ action, examples, excludedExamples: view.excludedExamples })
        }
        return JSON.stringify({ version: view.version, examples: view.examples })
      }
      if (action === 'update' || action === 'base') {
        const enabled = input.enabled
        if (workspaceId || (action === 'base' && typeof enabled !== 'boolean')) fail('invalid')
        await authorize('', action === 'base' && !enabled ? 'disableBase' : action)
        view = await run({ action, enabled })
      } else if (action === 'vocabulary') {
        if (input.selected === undefined && input.excluded === undefined) fail('invalid')
        const selected = input.selected === undefined ? undefined : validateSpellings(input.selected, workspaceId ? VOCABULARY_LIMIT : GLOBAL_VOCABULARY_LIMIT)
        const excluded = input.excluded === undefined ? undefined : validateSpellings(input.excluded, TERM_LIMIT)
        await authorize(JSON.stringify({ selected, excluded }))
        view = await run({ action: 'save', rules: view.rules, selected, excluded })
      } else if (action !== 'list') {
        if (action !== 'put' && action !== 'remove' && action !== 'disable') fail('invalid')
        if (typeof from !== 'string' || !from.trim()) fail('invalid')
        const key = termKey(from)
        const [entry] = validateTerms([{ from, to: action === 'put' ? to ?? from : null }])
        const rules = view.rules.filter(item => termKey(item.from) !== key)
        if (action === 'remove' && rules.length === view.rules.length) fail('invalid')
        if (action === 'put') {
          if (to !== undefined && typeof to !== 'string') fail('invalid')
          rules.push(entry)
        }
        if (action === 'disable') rules.push(mutedRule(view.rules, from))
        await authorize(entry.to ? `${entry.from} → ${entry.to}` : entry.from)
        view = await run({ action: 'save', rules })
      }
      const needle = termKey(query)
      const match = (rule: Rule) => termMatches(rule, needle)
      if (!full && workspaceId) {
        return JSON.stringify({ version: view.version, rules: view.rules.filter(match), selected: view.selected })
      }
      return JSON.stringify({ version: view.version, base: view.base, rules: view.rules.filter(match),
        selected: view.selected, excluded: view.excluded, globalSelected: view.globalSelected, vocabulary: view.vocabulary,
        ...(needle && { inherited: view.inherited.filter(match).slice(0, 50) }) })
    },
  } satisfies ToolDefinition
}

export function registerGlossary(ctx: Context) {
  // Only an absent provider yields undefined. Cordis serial also skips null and false.
  let open: (() => Promise<OpenGlossary>) | undefined
  ctx.on('miorin/glossary/resolve', async (request, signal) => {
    signal.throwIfAborted()
    if (!open) fail('unavailable')
    return (await open()).resolve(request, signal)
  })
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
    open = service
    const store: GlossaryStore = { async run(input, signal, beforeWrite) { return (await service()).run(input, signal, beforeWrite) } }
    scope.effect(() => async () => {
      open = undefined
      closed = true
      await (await ready)?.close()
    })
    scope.inject(['connection'], child => {
      child.effect(() => child.connection.fetch.register(glossaryRoute(store)))
    })
    scope.inject(['tools', 'sandboxPolicy', 'workspaceRegistry', 'sessionPersistence'], child => {
      child.effect(() => child.tools.register(glossaryTool(child, store)))
    })
  })
}
