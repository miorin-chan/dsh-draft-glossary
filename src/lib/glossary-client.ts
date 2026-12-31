import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type * as ReactModule from 'react'
import { fetchBridge } from '@miorin/dsh-http-bridge/client'
import { termKey, type EffectiveRule } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex, type DraftIndex } from './acronyms.js'
import type { GlossaryVersion, ResolvedGlossary } from './glossary.js'
import { isSharing, record, strings, type DirectoryInfo, type ScopePreview, type Sharing, type WorkspaceDiscoveryView } from './sharing.js'

export type WorkspaceDiscoveryRequest = { action: 'listWorkspaces' }
type CheckRequest = GlossaryVersion & { action: 'check', sessionId: string }
type ResolveRequest = { action: 'resolve', sessionId: string, workspaceId?: string | null }
type GlossaryRequest = CheckRequest | ResolveRequest | WorkspaceDiscoveryRequest
  | { action: 'inspectDirectory'; path: string }
  | { action: 'prepareSharing'; sharing: Sharing }
  | { action: 'previewScope'; workspaceId: string | null }

export interface GlossaryScope extends GlossaryVersion {
  sessionId: string
  projection: string | null
  index: DraftIndex
}

const channelName = 'dsh-draft-glossary'
const listeners = new Set<() => void>()

export function notifyGlossary() {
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

function effectiveRule(value: unknown): value is EffectiveRule {
  return record(value) && typeof value.from === 'string' && !!value.from.trim()
    && (value.to === null || typeof value.to === 'string')
    && (!('previous' in value) || (value.to === null && typeof value.previous === 'string'))
    && 'source' in value
    && (value.source === 'base' || value.source === 'global' || value.source === 'workspace')
    && (!('mixed' in value) || typeof value.mixed === 'boolean')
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

export async function readGlossaryResponse(action: 'resolve' | 'check', response: Response) {
  const result = await readResponse(response)
  if (!record(result)) throw new Error('unavailable')
  const { workspaceId, version, rules } = result
  if ((workspaceId !== null && typeof workspaceId !== 'string') || typeof version !== 'string') throw new Error('unavailable')
  if (action === 'check') return { workspaceId, version } satisfies GlossaryVersion
  if (!Array.isArray(rules) || !rules.every(effectiveRule) || typeof result.baseEnabled !== 'boolean') {
    throw new Error('unavailable')
  }
  return { workspaceId, version, rules, baseEnabled: result.baseEnabled } satisfies ResolvedGlossary
}

function post(body: GlossaryRequest, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(8000)
  return fetchBridge(new URL('api/draft-glossary', document.baseURI), {
    method: 'POST', mode: 'same-origin', json: body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function source(value: unknown) {
  return record(value) && typeof value.path === 'string'
    && typeof value.status === 'string' && ['ready', 'invalid', 'missing', 'unreadable', 'changed'].includes(value.status)
}

function directory(value: unknown): value is DirectoryInfo {
  return source(value) && record(value) && typeof value.stamp === 'string' && strings(value.aliases) && strings(value.masks)
    && count(value.ruleCount) && count(value.exampleCount) && count(value.selectedCount)
    && count(value.pinnedCount) && count(value.dictationCount)
}

function desktopTerms(value: unknown): value is WorkspaceDiscoveryView['desktopTerms'] {
  if (!Array.isArray(value)) return false
  const seen = new Set<string>()
  for (const term of value) {
    if (!record(term) || typeof term.from !== 'string' || !term.from.trim() || typeof term.to !== 'string' || !term.to.trim()
      || term.key !== termKey(term.from) || seen.has(term.key)) return false
    seen.add(term.key)
  }
  return true
}

function discovery(value: unknown): value is WorkspaceDiscoveryView {
  return record(value) && record(value.base) && typeof value.base.name === 'string' && count(value.base.count)
    && typeof value.base.updatedAt === 'string' && isSharing(value.sharing)
    && desktopTerms(value.desktopTerms)
    && Array.isArray(value.directories) && value.directories.every(directory)
    && Array.isArray(value.workspaces) && value.workspaces.every(ws => record(ws) && typeof ws.id === 'string'
      && typeof ws.title === 'string' && strings(ws.paths) && ws.paths.length > 0)
    && Array.isArray(value.overflow) && value.overflow.every(ws => record(ws) && typeof ws.workspaceId === 'string'
      && strings(ws.selected) && strings(ws.pinned))
}

function preview(value: unknown): value is ScopePreview {
  return record(value) && typeof value.baseEnabled === 'boolean'
    && Array.isArray(value.sources) && value.sources.every(item => source(item)
      && (item.scope === 'global' || item.scope === 'workspace'))
    && Array.isArray(value.conflicts) && value.conflicts.every(item => record(item)
      && typeof item.from === 'string' && strings(item.paths))
    && count(value.selectedCount) && count(value.pinnedCount) && count(value.dynamicCount) && count(value.dictationCount)
}

async function settingsRequest<T>(body: GlossaryRequest, validate: (value: unknown) => value is T, signal?: AbortSignal) {
  const raw = await readResponse(await post(body, signal))
  if (!validate(raw)) throw new Error('unavailable')
  return raw
}

export function workspaceDiscoveryRequest(body: WorkspaceDiscoveryRequest, signal?: AbortSignal) {
  return settingsRequest(body, discovery, signal)
}

export function inspectDirectory(path: string, signal?: AbortSignal) {
  return settingsRequest({ action: 'inspectDirectory', path }, directory, signal)
}

export function prepareSharing(sharing: Sharing, signal?: AbortSignal) {
  return settingsRequest({ action: 'prepareSharing', sharing }, discovery, signal)
}

export function previewScope(workspaceId: string | null, signal?: AbortSignal) {
  return settingsRequest({ action: 'previewScope', workspaceId }, preview, signal)
}

export function glossaryRequest(body: ResolveRequest, signal?: AbortSignal): Promise<ResolvedGlossary>
export function glossaryRequest(body: CheckRequest, signal?: AbortSignal): Promise<GlossaryVersion>
export async function glossaryRequest(body: ResolveRequest | CheckRequest, signal?: AbortSignal) {
  return readGlossaryResponse(body.action, await post(body, signal))
}

type WorkspaceCatalog = { readonly items: readonly Pick<WorkspaceView, 'sessionIds' | 'workspaceId'>[] }

export function sessionWorkspace(catalog: WorkspaceCatalog | null | undefined, sessionId: string | undefined): string | null {
  return catalog?.items?.find(item => item.sessionIds?.some(id => id === sessionId))?.workspaceId ?? null
}

// Sessions use host membership. A standalone editor explicitly chooses a
// registered workspace or global scope without a session.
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
        const result = await glossaryRequest({
          action: 'resolve',
          sessionId,
          workspaceId: sessionId ? workspaceId ?? undefined : workspaceId,
        }, controller.signal)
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
