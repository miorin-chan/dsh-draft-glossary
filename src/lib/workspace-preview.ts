import { createElement as h, useEffect, useState } from 'react'
import { KnobRow } from '@miorin/dsh-plugin-knobs-ui'
import { previewScope } from './glossary-client.js'
import type { GlossaryLabel } from './glossary-labels.js'
import type { ScopePreview } from './sharing.js'
import { directoryErrors, errorLabel } from './workspace-form.js'
import {
  action, actions, capabilities, ChoiceMenu, note, overflow, providers, stack, workspaceName, type PanelProps,
} from './workspace-ui.js'

interface PreviewProps extends PanelProps {
  workspaceId: string | null
  select(id: string | null): void
  close(): void
}

export function Sources(props: PreviewProps) {
  const { ui, t, view, editor, workspaceId, select, close } = props
  const [response, setResponse] = useState<{
    workspaceId: string | null
    view: PanelProps['view']
    result: ScopePreview | GlossaryLabel
  }>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    function publish(result: ScopePreview | GlossaryLabel) {
      if (!signal.aborted) setResponse({ workspaceId, view, result })
    }
    void previewScope(workspaceId, signal).then(
      publish,
      err => {
        const label = errorLabel(err)
        publish(label === 'conflict' ? 'moved' : label)
      },
    )
    return () => controller.abort()
  }, [workspaceId, view])

  const items = [{ id: '@desktop', label: t('desktop') }, ...view.workspaces.map(ws => ({
    id: ws.id, label: workspaceName(view.workspaces, ws.id),
  }))]
  const choice = h(ChoiceMenu, {
    ui, items, label: workspaceId === null ? t('desktop') : workspaceName(view.workspaces, workspaceId),
    selectedId: workspaceId ?? '@desktop', choose: id => select(id === '@desktop' ? null : id),
  })
  const current = !editor.loading && response?.workspaceId === workspaceId && response.view === view
  const result = editor.loadError ?? (current ? response.result : undefined)
  const content = !result ? h('div', { role: 'status' }, t('busy'))
    : typeof result === 'string' ? h('div', { role: 'alert', className: 'draft-glossary-copy' }, t(result))
    : stack(
        note(`${t('glossBase')} · ${result.baseEnabled ? t('glossCount', { count: view.base.count }) : t('off')}`),
        ...result.sources.map(source => {
          const info = view.directories.find(d => d.path === source.path)
          const names = providers(t, view, source.path)
          return note(h('strong', null, t(source.scope === 'workspace' ? 'provided' : 'shared')), ' · ', source.path,
            source.scope === 'global' && names.length > 0 && h('div', null, names.join(' · ')),
            source.status !== 'ready' ? h('div', { role: 'alert' }, t(directoryErrors[source.status]))
              : info && h('div', null, t('wsCounts', { rules: info.ruleCount, examples: info.exampleCount })))
        }),
        result.conflicts.length > 0 && note(h('strong', null, t('conflicts')),
          result.conflicts.map(({ from, paths }) => h('div', { key: from }, `${from} · ${paths.join(' · ')}`))),
        note(workspaceId === null ? t('desktopCount', { count: result.dictationCount }) : capabilities(t, result)),
        workspaceId !== null && overflow(t, view, [workspaceId]),
        note(t('dynamic', { count: result.dynamicCount })), note(t('previewHint')))

  return h(KnobRow, {
    title: t('inspectSources'), control: action(ui, t('closePreview'), close),
    below: stack(actions(choice, action(ui, t('glossReload'), editor.refresh, { disabled: editor.loading })), content),
  })
}
