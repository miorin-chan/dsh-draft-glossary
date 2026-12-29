import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type * as ReactModule from 'react'
import { fetchBridge } from '@miorin/dsh-http-bridge/client'
import { termKey, type EffectiveRule, type Example, type Rule, type VocabularyItem } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex, type DraftIndex } from './acronyms.js'
import { GLOBAL_VOCABULARY_LIMIT, TERM_LIMIT, VOCABULARY_LIMIT, validateCandidateList, validateExamples, validateExcludedExamples } from './glossary.js'
import type { DiscoveredWorkspaceItem, GlossaryVersion, GlossaryView, ResolvedGlossary, WorkspaceDiscoveryView } from './glossary.js'

export type ManagerRequest =
  | { action: 'list', workspaceId: string | null }
  | { action: 'save', workspaceId: string | null, version: string, rules: Rule[], selected?: string[], excluded?: string[] }
  | { action: 'saveExamples', workspaceId: string | null, version: string, examples: Example[], excludedExamples: string[] }
  | { action: 'base', workspaceId: null, version: string, enabled: boolean }
  | { action: 'update', workspaceId: null, version: string }

export type WorkspaceDiscoveryRequest =
  | { action: 'listWorkspaces' }
  | { action: 'saveWorkspaces', version: string, paths: string[] }

type CheckRequest = GlossaryVersion & { action: 'check', sessionId: string }
type ResolveRequest = { action: 'resolve', sessionId: string, workspaceId?: string | null }
type GlossaryRequest = ManagerRequest | CheckRequest | ResolveRequest
export type CandidateReview = { action: 'reviewCandidates', workspaceId: string, version: string }
  & ({ enabled: boolean } | { accept: string[] } | { reject: string[] })
type CandidateRequest = { action: 'listCandidates', workspaceId: string } | CandidateReview

export type GlossaryCatalog = Omit<GlossaryView, 'base'> & {
  base: Pick<GlossaryView['base'], 'name' | 'updatedAt' | 'count' | 'enabled'>
}

export interface GlossaryScope extends GlossaryVersion {
  sessionId: string
  projection: string | null
  index: DraftIndex
}

const channelName = 'dsh-draft-glossary'
const listeners = new Set<() => void>()

function notifyGlossary() {
  refreshGlossary()
  // Only invalidate caches. No dictionary or draft content leaves this tab.
  try {
    const channel = new BroadcastChannel(channelName)
    channel.postMessage('reload')
    channel.close()
  } catch { /* focus and apply both revalidate without BroadcastChannel */ }
}

export function refreshGlossary() {
  for (const listener of listeners) listener()
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rule(value: unknown): value is Rule {
  return record(value) && typeof value.from === 'string' && !!value.from.trim()
    && (value.to === null || typeof value.to === 'string')
    && (!('previous' in value) || (value.to === null && typeof value.previous === 'string'))
}

function effectiveRule(value: unknown): value is EffectiveRule {
  return rule(value) && 'source' in value
    && (value.source === 'base' || value.source === 'global' || value.source === 'workspace')
    && (!('mixed' in value) || typeof value.mixed === 'boolean')
}

function workspace(value: unknown): value is GlossaryView['workspaces'][number] {
  return record(value) && typeof value.id === 'string' && typeof value.title === 'string' && typeof value.path === 'string'
}

function baseInfo(value: unknown): value is GlossaryCatalog['base'] {
  return record(value) && typeof value.name === 'string' && typeof value.updatedAt === 'string'
    && typeof value.count === 'number' && typeof value.enabled === 'boolean'
}

function spellings(value: unknown, limit: number): value is string[] {
  return Array.isArray(value) && value.length <= limit && value.every(text => typeof text === 'string' && !!text.trim())
    && new Set(value.map(termKey)).size === value.length
}

function vocabularyItem(value: unknown): value is VocabularyItem {
  return record(value) && typeof value.text === 'string' && (value.source === 'global' || value.source === 'workspace')
}

async function readResponse(response: Response): Promise<unknown> {
  if (!response.ok) {
    const error: unknown = await response.json().catch(() => undefined)
    const code = response.status === 403 ? 'denied'
      : record(error) && typeof error.error === 'string' ? error.error : 'unavailable'
    throw Object.assign(new Error(code), { code })
  }
  return response.json()
}

// A draft only needs the effective rules. A management response must also
// describe the inherited layer and every scope the user can switch to.
export async function readGlossaryResponse(action: GlossaryRequest['action'], response: Response) {
  const result = await readResponse(response)
  if (!record(result)) throw new Error('unavailable')
  const { workspaceId, version, rules, inherited, base, workspaces } = result
  if ((workspaceId !== null && typeof workspaceId !== 'string') || typeof version !== 'string') throw new Error('unavailable')
  if (action === 'check') return { workspaceId, version } satisfies GlossaryVersion
  if (!Array.isArray(rules)) throw new Error('unavailable')
  if (action === 'resolve') {
    if (!rules.every(effectiveRule) || typeof result.baseEnabled !== 'boolean') throw new Error('unavailable')
    return { workspaceId, version, rules, baseEnabled: result.baseEnabled } satisfies ResolvedGlossary
  }
  if (!rules.every(rule) || !Array.isArray(inherited) || !inherited.every(effectiveRule)
    || !Array.isArray(workspaces) || !workspaces.every(workspace) || !baseInfo(base)) throw new Error('unavailable')
  const { selected, excluded, globalSelected, vocabulary } = result
  const limit = workspaceId === null ? GLOBAL_VOCABULARY_LIMIT : VOCABULARY_LIMIT
  if (!spellings(selected, limit) || !spellings(excluded, workspaceId === null ? 0 : TERM_LIMIT)
    || !spellings(globalSelected, workspaceId === null ? 0 : GLOBAL_VOCABULARY_LIMIT)
    || !Array.isArray(vocabulary) || !vocabulary.every(vocabularyItem) || !spellings(vocabulary.map(item => item.text), limit)
    || vocabulary.some(({ text, source }) => source === 'workspace' ? !workspaceId || !selected.includes(text)
      : !(workspaceId === null ? selected : globalSelected).includes(text))) throw new Error('unavailable')
  try {
    const examples = validateExamples(result.examples)
    const globalExamples = validateExamples(result.globalExamples)
    const excludedExamples = validateExcludedExamples(result.excludedExamples)
    if (workspaceId === null && (globalExamples.length || excludedExamples.length)) throw new Error()
    return { workspaceId, version, rules, inherited, workspaces, base, selected, excluded, globalSelected, vocabulary,
      examples, globalExamples, excludedExamples } satisfies GlossaryCatalog
  } catch {
    throw new Error('unavailable')
  }
}

function post(body: GlossaryRequest | CandidateRequest | WorkspaceDiscoveryRequest, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(body.action === 'update' ? 25000 : 8000)
  return fetchBridge(new URL('api/draft-glossary', document.baseURI), {
    method: 'POST', mode: 'same-origin', json: body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
}

function discoveredWorkspaceItem(value: unknown): value is DiscoveredWorkspaceItem {
  return record(value) && typeof value.title === 'string' && typeof value.path === 'string'
    && typeof value.ready === 'boolean'
    && typeof value.ruleCount === 'number' && Number.isInteger(value.ruleCount) && value.ruleCount >= 0
    && typeof value.exampleCount === 'number' && Number.isInteger(value.exampleCount) && value.exampleCount >= 0
}

export async function workspaceDiscoveryRequest(body: WorkspaceDiscoveryRequest, signal?: AbortSignal): Promise<WorkspaceDiscoveryView> {
  const raw = await readResponse(await post(body, signal))
  if (!record(raw) || typeof raw.version !== 'string' || !raw.version
    || !Array.isArray(raw.added) || !raw.added.every(discoveredWorkspaceItem)
    || !Array.isArray(raw.recommended) || !raw.recommended.every(discoveredWorkspaceItem)) {
    throw new Error('unavailable')
  }
  if (body.action === 'saveWorkspaces') notifyGlossary()
  return { version: raw.version, added: raw.added, recommended: raw.recommended }
}

export async function candidateRequest(body: CandidateRequest, signal?: AbortSignal) {
  const list = validateCandidateList(await readResponse(await post(body, signal)))
  if (list.workspaceId !== body.workspaceId) throw new Error('unavailable')
  if ('accept' in body) notifyGlossary()
  return list
}

export function glossaryRequest(body: ManagerRequest, signal?: AbortSignal): Promise<GlossaryCatalog>
export function glossaryRequest(body: ResolveRequest, signal?: AbortSignal): Promise<ResolvedGlossary>
export function glossaryRequest(body: CheckRequest, signal?: AbortSignal): Promise<GlossaryVersion>
export async function glossaryRequest(body: GlossaryRequest, signal?: AbortSignal) {
  const result = await readGlossaryResponse(body.action, await post(body, signal))
  if (['save', 'saveExamples', 'base', 'update'].includes(body.action)) notifyGlossary()
  return result
}

type WorkspaceCatalog = { readonly items: readonly Pick<WorkspaceView, 'sessionIds' | 'workspaceId'>[] }

export function sessionWorkspace(catalog: WorkspaceCatalog | null | undefined, sessionId: string | undefined): string | null {
  return catalog?.items?.find(item => item.sessionIds?.some(id => id === sessionId))?.workspaceId ?? null
}

// Sessions use host membership. A standalone editor explicitly chooses a
// registered workspace or the global glossary without a session.
export function useGlossary(
  React: Pick<typeof ReactModule, 'useEffect' | 'useState'>,
  sessionId: string | undefined,
  workspaceId: string | null,
): GlossaryScope | undefined {
  const [current, set] = React.useState<GlossaryScope>()
  React.useEffect(() => {
    if (sessionId === undefined) return
    let request: AbortController | undefined
    let channel: BroadcastChannel | undefined
    const refresh = async () => {
      request?.abort()
      const controller = request = new AbortController()
      try {
        const result = await glossaryRequest({ action: 'resolve', sessionId,
          workspaceId: sessionId ? workspaceId ?? undefined : workspaceId }, controller.signal)
        if (controller.signal.aborted) return
        if ((!sessionId || workspaceId) && result.workspaceId !== workspaceId) { set(undefined); return }
        const { version, rules, baseEnabled } = result
        set(prev => prev?.version === version && prev.sessionId === sessionId
          && prev.projection === workspaceId && prev.workspaceId === result.workspaceId ? prev
          : { sessionId, workspaceId: result.workspaceId, projection: workspaceId, version, index: compileDraftIndex(rules, baseEnabled) })
      } catch {
        if (!controller.signal.aborted) set(undefined)
      }
    }
    listeners.add(refresh)
    window.addEventListener('focus', refresh)
    try {
      channel = new BroadcastChannel(channelName)
      channel.onmessage = refresh
    } catch { /* optional */ }
    void refresh()
    return () => {
      listeners.delete(refresh)
      window.removeEventListener('focus', refresh)
      channel?.close()
      request?.abort()
    }
  }, [sessionId, workspaceId])
  return current?.sessionId === sessionId && current?.projection === workspaceId ? current : undefined
}

export async function verifyGlossary(
  scope: GlossaryVersion & { sessionId: string },
  request: (body: CheckRequest) => Promise<GlossaryVersion> = glossaryRequest,
) {
  const { sessionId, workspaceId, version } = scope
  const result = await request({ action: 'check', sessionId, workspaceId, version })
  if (result.version !== version || result.workspaceId !== workspaceId) throw new Error('changed')
}
