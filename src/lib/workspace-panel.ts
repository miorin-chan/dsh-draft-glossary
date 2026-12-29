import * as React from 'react'
import { KnobRow, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { WORKSPACE_PATH_LIMIT, type WorkspaceDiscoveryView } from './glossary.js'
import { workspaceDiscoveryRequest } from './glossary-client.js'
import type { GlossaryLabel, glossaryText } from './glossary-labels.js'
import type { GlossaryUi } from './glossary-panel.js'

export const workspaceStyles = `
.draft-glossary-workspaces{display:grid;gap:8px;min-width:0}
.draft-glossary-ws-list{display:grid;min-width:0;max-height:min(40dvh,360px);overflow:auto;overflow-wrap:anywhere;padding:2px 4px;margin:0 -4px}
.draft-glossary-ws-add{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;margin-top:6px}
.draft-glossary-ws-add .draft-glossary-ws-input{box-sizing:border-box;flex:1 1 200px;width:auto;min-width:0}
.draft-glossary-ws-muted{opacity:0.55}
`

const errors = {
  invalid: 'wsMissingPlan',
  missingPlan: 'wsMissingPlan',
  duplicate: 'wsDuplicate',
  limit: 'wsLimit',
  changed: 'glossChanged',
  denied: 'glossDenied',
  unavailable: 'glossUnavailable',
} as const satisfies Record<string, GlossaryLabel>

function hasErrorCode(error: unknown): error is { code: keyof typeof errors } {
  return typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string' && Object.hasOwn(errors, error.code)
}

export function createWorkspacePanel(ui: Pick<GlossaryUi, 'Button' | 'Input' | 'Tag'>) {
  const { createElement: h, useState, useEffect, useRef } = React
  const { Button, Input, Tag } = ui

  return function WorkspacePanel({ t, onBusyChange }: {
    t: ReturnType<typeof glossaryText>
    onBusyChange?: (busy: boolean) => void
  }) {
    const [view, setView] = useState<WorkspaceDiscoveryView>()
    const [pathInput, setPathInput] = useState('')
    const [pending, setPending] = useState(true)
    const [error, setError] = useState<keyof typeof errors>()
    const [notice, setNotice] = useState<'glossSaved'>()
    const alive = useRef(true)
    const activeWrite = useRef<AbortController | undefined>(undefined)

    useEffect(() => {
      alive.current = true
      const controller = new AbortController()
      void workspaceDiscoveryRequest({ action: 'listWorkspaces' }, controller.signal).then(
        next => {
          if (!alive.current || controller.signal.aborted) return
          setView(next)
          setPending(false)
        },
        err => {
          if (!alive.current || controller.signal.aborted) return
          setError(hasErrorCode(err) ? err.code : 'unavailable')
          setPending(false)
        },
      )
      return () => {
        alive.current = false
        controller.abort()
        activeWrite.current?.abort()
      }
    }, [])

    useEffect(() => {
      onBusyChange?.(pending)
    }, [pending, onBusyChange])

    async function loadList() {
      if (activeWrite.current) return
      setPending(true)
      setError(undefined)
      setNotice(undefined)
      try {
        const next = await workspaceDiscoveryRequest({ action: 'listWorkspaces' })
        if (!alive.current) return
        setView(next)
      } catch (err) {
        if (!alive.current) return
        setError(hasErrorCode(err) ? err.code : 'unavailable')
      } finally {
        if (alive.current) setPending(false)
      }
    }

    async function savePaths(nextPaths: string[], onDone?: () => void) {
      if (!view || activeWrite.current) return
      const controller = new AbortController()
      activeWrite.current = controller
      setPending(true)
      setError(undefined)
      setNotice(undefined)
      try {
        const next = await workspaceDiscoveryRequest({
          action: 'saveWorkspaces', version: view.version, paths: nextPaths,
        }, controller.signal)
        if (!alive.current || controller.signal.aborted) return
        setView(next)
        setNotice('glossSaved')
        onDone?.()
      } catch (err) {
        if (!alive.current || controller.signal.aborted) return
        setError(hasErrorCode(err) ? err.code : 'unavailable')
      } finally {
        if (activeWrite.current === controller) activeWrite.current = undefined
        if (alive.current) setPending(false)
      }
    }

    const locked = pending
    const reloadNeeded = Boolean(error && (!view || ['changed', 'denied', 'unavailable'].includes(error)))
    const feedback = error
      ? h('div', { role: 'alert', className: 'draft-glossary-feedback' },
          t(errors[error], { limit: WORKSPACE_PATH_LIMIT }),
          reloadNeeded && h(Button, { size: 'sm', variant: 'outline', onClick: () => void loadList() }, t('glossReload')))
      : notice
        ? h('div', { role: 'status', className: 'draft-glossary-feedback' }, t(notice))
        : null

    const submitInput = () => {
      const candidate = pathInput.trim()
      if (locked || !view || !candidate) return
      void savePaths([...view.added.map(item => item.path), candidate], () => setPathInput(''))
    }

    return h('div', { className: 'draft-glossary-workspaces' },
      feedback,
      view && (view.added.length === 0
        ? h('div', { className: KNOBS_PREVIEW_CLASS, role: 'status' }, t('wsEmpty'))
        : h('div', { className: 'draft-glossary-ws-list', role: 'region', 'aria-label': t('workspaceTab') },
            view.added.map(item => h(KnobRow, {
              key: item.path,
              title: item.title,
              wrap: 'wide',
              indicator: h(Tag, { tone: item.ready ? 'info' : 'warning' },
                item.ready ? t('wsCounts', { rules: item.ruleCount, examples: item.exampleCount }) : t('wsMissing')),
              description: item.path,
              control: h(Button, {
                variant: 'outline', size: 'sm', className: KNOBS_DANGER_CLASS, disabled: locked,
                onClick: () => void savePaths(view.added.filter(entry => entry.path !== item.path).map(entry => entry.path)),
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
            variant: 'primary', size: 'sm', disabled: locked || !view || !pathInput.trim(),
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
              onClick: () => void savePaths([...view.added.map(entry => entry.path), item.path]),
            }, t('wsJoin')),
          }))))))
  }
}
