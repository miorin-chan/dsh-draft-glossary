import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GlossaryConfig } from './glossary.js'
import { notifyGlossary, prepareSharing, workspaceDiscoveryRequest } from './glossary-client.js'
import type { GlossaryLabel } from './glossary-labels.js'
import type { DirectoryInfo, Sharing, WorkspaceDiscoveryView } from './sharing.js'

export const directoryErrors = {
  missing: 'wsMissingPlan', invalid: 'invalidPlan', unreadable: 'unreadable', changed: 'moved',
} as const satisfies Record<Exclude<DirectoryInfo['status'], 'ready'>, GlossaryLabel>

const errors = {
  ...directoryErrors, missingPlan: 'wsMissingPlan', duplicate: 'wsDuplicate', limit: 'wsLimit',
  changed: 'conflict', moved: 'moved', readOnly: 'readOnly', saveFailed: 'saveFailed', unavailable: 'glossUnavailable',
} as const satisfies Record<string, GlossaryLabel>

export function errorLabel(error: unknown): GlossaryLabel {
  if (typeof error === 'object' && error && 'code' in error && typeof error.code === 'string'
    && Object.hasOwn(errors, error.code)) return errors[error.code as keyof typeof errors]
  return 'glossUnavailable'
}

export function reject(code: keyof typeof errors): never {
  throw Object.assign(new Error(code), { code })
}

export interface Prepared {
  revision: number
  next: Sharing
  preview: WorkspaceDiscoveryView
}

interface Edit {
  signal: AbortSignal
  check(): void
  setBase(enabled: boolean): Promise<void>
  receive(workspaceId: string, enabled: boolean): Promise<void>
  prepare(next: Sharing): Promise<Prepared>
  save(plan: Prepared): Promise<void>
}

export type WorkspaceForm = ReturnType<typeof useWorkspaceForm>

export function useWorkspaceForm(form: ConfigForm<GlossaryConfig>) {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { revision } = snap
  const [tick, setTick] = useState(0)
  const [discovery, setDiscovery] = useState<{ view: WorkspaceDiscoveryView; revision?: number; tick: number }>()
  const [loadError, setLoadError] = useState<GlossaryLabel>()
  const [error, setError] = useState<{ target: string; label: GlossaryLabel }>()
  const [busy, setBusy] = useState<string>()
  const active = useRef<AbortController | undefined>(undefined)
  const refresh = () => setTick(n => n + 1)
  const writable = snap.status === 'ready' && revision !== undefined && snap.writable
  const loading = !discovery || discovery.revision !== revision || discovery.tick !== tick
  const locked = !writable || loading || !!busy || !!loadError

  useEffect(() => {
    setBusy(undefined)
    return () => active.current?.abort()
  }, [form])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoadError(undefined)
    void workspaceDiscoveryRequest({ action: 'listWorkspaces' }, signal).then(
      view => { if (!signal.aborted) setDiscovery({ view, revision, tick }) },
      err => { if (!signal.aborted) setLoadError(errorLabel(err)) },
    )
    return () => controller.abort()
  }, [form, revision, tick])

  // Carry the revision from before the first inspection through both confirmations and the atomic write.
  async function run(target: string, action: (edit: Edit) => Promise<void>) {
    if ((target === 'base' ? !writable : locked) || revision === undefined || active.current) return
    const expected = revision
    const controller = active.current = new AbortController()
    const { signal } = controller
    setBusy(target)
    setError(undefined)
    function check() {
      signal.throwIfAborted()
      const live = form.getSnapshot()
      if (!live.writable || live.status !== 'ready') reject('readOnly')
      if (live.revision !== revision) reject('changed')
    }
    async function prepare(next: Sharing) {
      check()
      const preview = await prepareSharing(next, signal)
      check()
      return { next, preview, revision: expected }
    }
    async function save(plan: Prepared) {
      if (plan.revision !== revision) reject('changed')
      // The environment and the glossary itself can change without a form revision.
      const current = await prepare(plan.next)
      if (JSON.stringify(current.preview) !== JSON.stringify(plan.preview)) reject('changed')
      await writeSharing(plan.next)
    }
    async function receive(workspaceId: string, enabled: boolean) {
      const sharing = discovery?.view.sharing
      if (!sharing) reject('unavailable')
      const isolated = sharing.isolated.filter(id => id !== workspaceId)
      if (!enabled) isolated.push(workspaceId)
      const { next, preview } = await prepare({ ...sharing, isolated })
      if (!preview.workspaces.some(ws => ws.id === workspaceId)) reject('changed')
      await writeSharing(next)
    }
    async function writeSharing(next: Sharing) {
      await mutate([
        { op: 'set', path: ['sharing'], value: next },
        { op: 'set', path: ['paths'], value: [] },
      ])
    }
    async function mutate(ops: Parameters<typeof form.mutate>[0]) {
      check()
      const ok = await form.mutate(ops, revision).catch(() => reject('saveFailed'))
      if (!ok) reject(form.getSnapshot().revision === revision ? 'saveFailed' : 'changed')
      notifyGlossary()
      signal.throwIfAborted()
      if (form.getSnapshot().revision === revision) refresh()
    }
    try {
      check()
      const setBase = (value: boolean) => mutate([{ op: 'set', path: ['baseEnabled'], value }])
      await action({ signal, check, prepare, save, setBase, receive })
    } catch (err) {
      if (signal.aborted) return
      const label = form.getSnapshot().revision === expected ? errorLabel(err) : 'conflict'
      setError({ target, label })
      if (label === 'conflict' && form.getSnapshot().revision === revision) refresh()
    } finally {
      if (active.current === controller) active.current = undefined
      if (!signal.aborted) setBusy(undefined)
    }
  }

  return {
    view: discovery?.view, revision, baseEnabled: snap.value?.baseEnabled !== false,
    readOnly: !writable && snap.status !== 'loading', loading: loading && !loadError, loadError,
    baseLocked: !writable || !!busy,
    locked, busy, error, refresh, run, clearError: () => setError(undefined),
  }
}
