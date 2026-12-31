import { createElement as h, Fragment, useState } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { KnobRow, KnobsPanel } from '@miorin/dsh-plugin-knobs-ui'
import type { GlossaryConfig } from './glossary.js'
import { legacyGroups } from './sharing-draft.js'
import { DesktopDictation } from './workspace-desktop.js'
import { ExternalDirectories, WorkspaceManager } from './workspace-directories.js'
import { useWorkspaceForm } from './workspace-form.js'
import { Migration } from './workspace-migration.js'
import { Sources } from './workspace-preview.js'
import {
  action, actions, feedback, note, stack, workspaceName, workspaceStyles, type GlossaryUi, type PanelProps, type Translate,
} from './workspace-ui.js'

export { workspaceStyles, type GlossaryUi }

type Page = { kind: 'list' } | { kind: 'workspace'; id: string } | { kind: 'migration'; focusPath?: string }

function WorkspaceList(props: PanelProps & { manage(id: string): void }) {
  const { ui, t, editor, view, manage } = props
  const [search, setSearch] = useState('')
  const filter = search.trim().toLocaleLowerCase()
  const rows = view.workspaces.filter(ws => [ws.title, ws.id, ...ws.paths].some(s => s.toLocaleLowerCase().includes(filter)))
  return h(KnobRow, {
    title: t('workspaces'),
    below: stack(
      h(ui.Input, {
        className: 'draft-glossary-input', 'aria-label': t('search'), placeholder: t('search'),
        value: search, onChange: event => setSearch(event.target.value),
      }),
      h('div', { className: 'draft-glossary-list', role: 'region', 'aria-label': t('workspaces') },
        !rows.length && note(t('noWorkspaces')),
        rows.map(ws => {
          const grants = view.sharing.grants.filter(grant => grant.workspaceId === ws.id)
          const legacy = view.directories.find(d => d.aliases.includes(ws.paths[0]))
          const summary = t('wsSummary', { enabled: grants.length, shared: grants.filter(g => g.scope === 'shared').length })
          const receiving = !view.sharing.isolated.includes(ws.id)
          const name = workspaceName(view.workspaces, ws.id)
          return h(KnobRow, {
            key: ws.id, title: name, role: 'group', 'aria-label': name, 'data-workspace-id': ws.id,
            description: ws.paths[0], extraCopy: note(legacy && t(legacy.status === 'ready' ? 'legacyActive' : 'legacyPaused'),
              legacy && grants.length > 0 && ' · ', (!legacy || grants.length > 0) && summary, ' · ', t(receiving ? 'receiving' : 'isolated')),
            control: action(ui, t('manage'), () => manage(ws.id), { disabled: !!editor.busy }),
          })
        }))),
  })
}

function Directories(props: PanelProps) {
  const { ui, t, editor, view } = props
  const [page, setPage] = useState<Page>({ kind: 'list' })
  const [scope, setScope] = useState<string | null>()
  function navigate(next: Page) {
    editor.clearError()
    setScope(undefined)
    setPage(next)
  }
  const manage = (id: string) => navigate({ kind: 'workspace', id })
  const reviewLegacy = (focusPath?: string) => navigate({ kind: 'migration', focusPath })
  const close = () => navigate({ kind: 'list' })
  if (page.kind === 'migration') return h(Migration, { ...props, focusPath: page.focusPath, close })
  const sources = scope !== undefined && h(Sources, {
    ...props, workspaceId: scope, select: setScope, close: () => setScope(undefined),
  })
  if (page.kind === 'workspace') {
    const workspace = view.workspaces.find(ws => ws.id === page.id)
    if (!workspace) return h(KnobRow, { title: t('moved'), role: 'alert', control: action(ui, t('done'), close) })
    return h(Fragment, null, h(WorkspaceManager, {
      ...props, workspace, reviewLegacy, manage, close, inspect: () => setScope(workspace.id),
    }), sources)
  }
  const pending = legacyGroups(view)
  const active = pending.filter(item => item.status === 'ready').length
  return h(Fragment, null,
    pending.length > 0 && h(KnobRow, {
      title: t('pending'), description: t('pendingSummary', { active, paused: pending.length - active }),
      control: action(ui, t('review'), () => reviewLegacy(), { disabled: !!editor.busy }),
    }),
    h(DesktopDictation, props),
    h(WorkspaceList, { ...props, manage }),
    h(ExternalDirectories, { ...props, manage, reviewLegacy }),
    sources || h(KnobRow, { title: t('desktop'), control: action(ui, t('inspectSources'), () => setScope(null)) }))
}

export function createWorkspacePanel(ui: GlossaryUi) {
  return function WorkspacePanel({ t, form }: { t: Translate; form: ConfigForm<GlossaryConfig> }) {
    const editor = useWorkspaceForm(form)
    const { view, baseEnabled, baseLocked, readOnly, loading, loadError } = editor
    const toggle = () => { void editor.run('base', edit => edit.setBase(!baseEnabled)) }
    return h(KnobsPanel, {
      scope: '@miorin/dsh-draft-glossary', heading: t('glossTitle'), className: 'draft-glossary-panel',
      styles: workspaceStyles, 'aria-busy': loading || !!editor.busy,
    },
    h(KnobRow, {
      title: t('glossBase'), description: view?.base.name ?? t('glossBaseHint'),
      indicator: view && h(ui.Tag, { tone: 'neutral' }, t('glossCount', { count: view.base.count })),
      onTitleClick: baseLocked ? undefined : toggle,
      control: h(ui.Switch, { checked: baseEnabled, disabled: baseLocked, label: t('glossBase'), onChange: toggle }),
      below: feedback({ editor, t }, 'base') || undefined,
    }),
    readOnly && h('div', { role: 'status', className: 'draft-glossary-copy' }, t('readOnly')),
    loading && h('div', { role: 'status', className: 'draft-glossary-copy' }, t('busy')),
    loadError && actions(h('div', { role: 'alert', className: 'draft-glossary-copy' }, t(loadError)),
      action(ui, t('glossReload'), editor.refresh)),
    view && h(Directories, { editor, view, ui, t }))
  }
}
