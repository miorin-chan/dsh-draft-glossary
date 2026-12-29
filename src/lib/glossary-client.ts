import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type * as ReactModule from 'react'
import { fetchBridge } from '@miorin/dsh-http-bridge/client'
import type { EffectiveRule } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex, type DraftIndex } from './acronyms.js'
import type { DiscoveredWorkspaceItem, GlossaryVersion, ResolvedGlossary, WorkspaceDiscoveryView } from './glossary.js'

export type WorkspaceDiscoveryRequest = { action: 'listWorkspaces' }
type CheckRequest = GlossaryVersion & { action: 'check', sessionId: string }
type ResolveRequest = { action: 'resolve', sessionId: string, workspaceId?: string | null }
type GlossaryRequest = CheckRequest | ResolveRequest | WorkspaceDiscoveryRequest | { action: 'validatePath', path: string }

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

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function discoveredWorkspaceItem(value: unknown): value is DiscoveredWorkspaceItem {
  return record(value) && typeof value.title === 'string' && typeof value.path === 'string'
    && typeof value.ready === 'boolean'
    && typeof value.ruleCount === 'number' && Number.isInteger(value.ruleCount) && value.ruleCount >= 0
    && typeof value.exampleCount === 'number' && Number.isInteger(value.exampleCount) && value.exampleCount >= 0
}

function baseInfo(value: unknown): value is WorkspaceDiscoveryView['base'] {
  return record(value) && typeof value.name === 'string' && typeof value.count === 'number'
    && typeof value.updatedAt === 'string'
}

export async function workspaceDiscoveryRequest(body: WorkspaceDiscoveryRequest, signal?: AbortSignal): Promise<WorkspaceDiscoveryView> {
  const raw = await readResponse(await post(body, signal))
  if (!record(raw) || !baseInfo(raw.base)
    || !Array.isArray(raw.added) || !raw.added.every(discoveredWorkspaceItem)
    || !Array.isArray(raw.recommended) || !raw.recommended.every(discoveredWorkspaceItem)) {
    throw new Error('unavailable')
  }
  return { base: raw.base, added: raw.added, recommended: raw.recommended }
}

export async function validateWorkspacePathRequest(path: string, signal?: AbortSignal): Promise<string> {
  const raw = await readResponse(await post({ action: 'validatePath', path }, signal))
  if (!record(raw) || typeof raw.path !== 'string' || !raw.path) throw new Error('unavailable')
  return raw.path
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
