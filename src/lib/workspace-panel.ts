import * as React from 'react'
import type * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { KnobRow, KnobsPanel, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { WORKSPACE_PATH_LIMIT, type GlossaryConfig, type WorkspaceDiscoveryView } from './glossary.js'
import { notifyGlossary, validateWorkspacePathRequest, workspaceDiscoveryRequest } from './glossary-client.js'
import type { GlossaryLabel, glossaryText } from './glossary-labels.js'

export type GlossaryUi = Pick<typeof Primitives, 'Button' | 'Input' | 'Switch' | 'Tag'>

export const workspaceStyles = `
.draft-glossary-workspaces{display:grid;gap:8px;min-width:0}
.draft-glossary-ws-list{display:grid;min-width:0;max-height:min(40dvh,360px);overflow:auto;overflow-wrap:anywhere;padding:2px 4px;margin:0 -4px}
.draft-glossary-ws-add{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:6px}
.draft-glossary-ws-add .draft-glossary-ws-input{box-sizing:border-box;flex:1 1 200px;width:auto;min-width:0}
.draft-glossary-ws-muted{opacity:0.55}
.draft-glossary-feedback{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.draft-glossary-feedback[role=alert]{color:var(--dsw-alias-state-error-primary)}
`

const errors = {
  invalid: 'wsMissingPlan',
  missingPlan: 'wsMissingPlan',
  duplicate: 'wsDuplicate',
  limit: 'wsLimit',
  readOnly: 'readOnly',
  saveFailed: 'saveFailed',
  unavailable: 'glossUnavailable',
} as const satisfies Record<string, GlossaryLabel>

type ErrorKey = keyof typeof errors

function hasErrorCode(error: unknown): error is { code: ErrorKey } {
  return typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string' && Object.hasOwn(errors, error.code)
}

function readPaths(value: GlossaryConfig | undefined): string[] {
  return Array.isArray(value?.paths)
    ? value.paths.filter((entry): entry is string => typeof entry === 'string')
    : []
}

export function createWorkspacePanel(ui: GlossaryUi) {
  const { createElement: h, useCallback, useEffect, useRef, useState, useSyncExternalStore } = React
  const { Button, Input, Switch, Tag } = ui

  return function WorkspacePanel({ t, form }: {
    t: ReturnType<typeof glossaryText>
    form: ConfigForm<GlossaryConfig>
  }) {
    const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
    const getSnapshot = useCallback(() => form.getSnapshot(), [form])
    const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    const [view, setView] = useState<WorkspaceDiscoveryView>()
    const [pathInput, setPathInput] = useState('')
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState<ErrorKey>()
    const [refreshTick, setRefreshTick] = useState(0)
    const alive = useRef(true)
    const activeWrite = useRef<AbortController | undefined>(undefined)

    const ready = snap.status === 'ready' && snap.revision !== undefined
    const writable = ready && snap.writable
    const baseEnabled = snap.value?.baseEnabled !== false
    const locked = saving || !writable

    useEffect(() => {
      alive.current = true
      return () => {
        alive.current = false
        activeWrite.current?.abort()
      }
    }, [])

    useEffect(() => {
      const controller = new AbortController()
      setLoading(true)
      void workspaceDiscoveryRequest({ action: 'listWorkspaces' }, controller.signal).then(
        next => {
          if (!alive.current || controller.signal.aborted) return
          setView(next)
          setError(prev => (prev === 'unavailable' ? undefined : prev))
          setLoading(false)
        },
        err => {
          if (!alive.current || controller.signal.aborted) return
          setError(hasErrorCode(err) ? err.code : 'unavailable')
          setLoading(false)
        },
      )
      return () => { controller.abort() }
    }, [snap.revision, refreshTick])

    async function toggleBase(next: boolean) {
      if (locked || snap.revision === undefined) return
      setSaving(true)
      setError(undefined)
      try {
        const ok = await form.mutate([{ op: 'set', path: ['baseEnabled'], value: next }], snap.revision)
        if (!alive.current) return
        if (!ok) {
          setError('saveFailed')
          return
        }
        notifyGlossary()
        setRefreshTick(n => n + 1)
      } catch {
        if (alive.current) setError('saveFailed')
      } finally {
        if (alive.current) setSaving(false)
      }
    }

    async function mutatePaths(nextPaths: string[], onDone?: () => void) {
      const live = form.getSnapshot()
      if (!live.writable || live.status !== 'ready' || live.revision === undefined) {
        if (alive.current) setError('readOnly')
        return
      }
      try {
        const ok = await form.mutate([{ op: 'set', path: ['paths'], value: nextPaths }], live.revision)
        if (!alive.current) return
        if (!ok) {
          setError('saveFailed')
          return
        }
        notifyGlossary()
        setRefreshTick(n => n + 1)
        onDone?.()
      } catch {
        if (alive.current) setError('saveFailed')
      }
    }

    async function addPath(raw: string, onDone?: () => void) {
      if (locked || activeWrite.current) return
      const candidate = raw.trim()
      if (!candidate) return
      const controller = new AbortController()
      activeWrite.current = controller
      setSaving(true)
      setError(undefined)
      try {
        const normalized = await validateWorkspacePathRequest(candidate, controller.signal)
        if (!alive.current || controller.signal.aborted) return
        const live = form.getSnapshot()
        if (!live.writable || live.status !== 'ready' || live.revision === undefined) {
          setError('readOnly')
          return
        }
        const currentPaths = readPaths(live.value)
        if (currentPaths.includes(normalized) || view?.added.some(item => item.path === normalized)) {
          setError('duplicate')
          return
        }
        if (currentPaths.length >= WORKSPACE_PATH_LIMIT) {
          setError('limit')
          return
        }
        await mutatePaths([...currentPaths, normalized], onDone)
      } catch (err) {
        if (!alive.current || controller.signal.aborted) return
        setError(hasErrorCode(err) ? err.code : 'unavailable')
      } finally {
        if (activeWrite.current === controller) activeWrite.current = undefined
        if (alive.current) setSaving(false)
      }
    }

    async function removePath(targetPath: string) {
      if (locked || activeWrite.current) return
      const controller = new AbortController()
      activeWrite.current = controller
      setSaving(true)
      setError(undefined)
      try {
        const currentPaths = readPaths(form.getSnapshot().value)
        const filtered = currentPaths.filter(entry => entry !== targetPath)
        const nextPaths = filtered.length < currentPaths.length
          ? filtered
          : (view?.added ?? []).filter(entry => entry.path !== targetPath).map(entry => entry.path)
        await mutatePaths(nextPaths)
      } finally {
        if (activeWrite.current === controller) activeWrite.current = undefined
        if (alive.current) setSaving(false)
      }
    }

    const feedback = error
      ? h('div', { role: 'alert', className: 'draft-glossary-feedback' },
          t(errors[error], { limit: WORKSPACE_PATH_LIMIT }),
          error === 'unavailable' && h(Button, {
            size: 'sm', variant: 'outline', disabled: loading,
            onClick: () => setRefreshTick(n => n + 1),
          }, t('glossReload')))
      : !writable && snap.status !== 'loading'
        ? h('div', { role: 'status', className: 'draft-glossary-feedback' }, t('readOnly'))
        : null

    const submitInput = () => {
      if (locked || !pathInput.trim()) return
      void addPath(pathInput, () => setPathInput(''))
    }

    return h(KnobsPanel, {
      scope: '@miorin/dsh-draft-glossary',
      heading: t('glossTitle'),
      styles: workspaceStyles,
    },
    feedback,
    h(KnobRow, {
      title: t('glossBase'),
      indicator: view && h(Tag, { tone: 'neutral' }, t('glossCount', { count: view.base.count })),
      description: view?.base.name ?? t('glossBaseHint'),
      onTitleClick: locked ? undefined : () => { void toggleBase(!baseEnabled) },
      control: h(Switch, {
        label: t('glossBase'),
        checked: baseEnabled,
        disabled: locked,
        onChange: next => { void toggleBase(next) },
      }),
    }),
    view && (view.added.length === 0
      ? h('div', { className: KNOBS_PREVIEW_CLASS, role: 'status' }, t('wsEmpty'))
      : h('div', { className: 'draft-glossary-ws-list', role: 'region', 'aria-label': t('wsSectionTitle') },
          view.added.map(item => h(KnobRow, {
            key: item.path,
            title: item.title,
            wrap: 'wide',
            indicator: h(Tag, { tone: item.ready ? 'info' : 'warning' },
              item.ready ? t('wsCounts', { rules: item.ruleCount, examples: item.exampleCount }) : t('wsMissing')),
            description: item.path,
            control: h(Button, {
              variant: 'outline', size: 'sm', className: KNOBS_DANGER_CLASS, disabled: locked,
              onClick: () => { void removePath(item.path) },
            }, t('remove')),
          })))),
    h(KnobRow, {
      title: t('wsAddTitle'),
      wrap: 'wide',
      description: t('wsAddHint'),
      extraCopy: h('div', { className: 'draft-glossary-ws-add' },
        h(Input, {
          className: 'draft-glossary-ws-input',
          value: pathInput,
          placeholder: t('wsAddPlaceholder'),
          'aria-label': t('wsAddTitle'),
          disabled: locked,
          onChange: e => setPathInput(e.target.value),
          onKeyDown: e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitInput() },
        }),
        h(Button, {
          variant: 'primary', size: 'sm', disabled: locked || !pathInput.trim(),
          onClick: submitInput,
        }, t('wsJoin'))),
    }),
    view && view.recommended.length > 0 && h('div', { className: 'draft-glossary-workspaces' },
      h(KnobRow, { title: t('wsRecommendTitle'), description: t('wsRecommendHint') }),
      h('div', { className: 'draft-glossary-ws-list', role: 'region', 'aria-label': t('wsRecommendTitle') },
        view.recommended.map(item => h('div', {
          key: item.path,
          className: item.ready ? undefined : 'draft-glossary-ws-muted',
          'data-ready': String(item.ready),
        }, h(KnobRow, {
          title: item.title,
          wrap: 'wide',
          indicator: h(Tag, { tone: item.ready ? 'success' : 'neutral' },
            item.ready ? t('wsCounts', { rules: item.ruleCount, examples: item.exampleCount }) : t('wsNoData')),
          description: item.path,
          control: h(Button, {
            variant: 'outline', size: 'sm', disabled: locked || !item.ready,
            onClick: () => { void addPath(item.path) },
          }, t('wsJoin')),
        }))))))
  }
}
