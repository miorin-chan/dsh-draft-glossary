import { createElement as h, useState, type ComponentProps, type ReactNode } from 'react'
import type * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { WORKSPACE_PATH_LIMIT } from './glossary.js'
import type { glossaryText } from './glossary-labels.js'
import type { DirectoryInfo, ScopePreview, WorkspaceDiscoveryView, WorkspaceInfo } from './sharing.js'
import { directoryErrors, type WorkspaceForm } from './workspace-form.js'

export type GlossaryUi = Pick<typeof Primitives,
  'Button' | 'Input' | 'Switch' | 'Tag' | 'Menu' | 'Modal' | 'IconChevronDownOutlineRegular'>
export type Translate = ReturnType<typeof glossaryText>
export interface PanelProps {
  ui: GlossaryUi
  t: Translate
  view: WorkspaceDiscoveryView
  editor: WorkspaceForm
}

export const workspaceStyles = `
.draft-glossary-panel,.draft-glossary-dialog{overflow-wrap:anywhere}
.draft-glossary-list{min-width:0;max-height:min(48dvh,420px);overflow:auto;padding:2px 4px;margin:0 -4px}
.draft-glossary-panel .draft-glossary-directory{padding:8px 0;border-top:0.5px solid var(--dsw-alias-border-l1)}
.draft-glossary-actions{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0}
.draft-glossary-panel .draft-glossary-input{box-sizing:border-box;flex:1 1 200px;width:100%;min-width:0}
.draft-glossary-panel button:not([role=switch]),.draft-glossary-dialog .draft-glossary-actions button{overflow-wrap:anywhere;max-width:100%;white-space:normal;height:auto;min-height:28px}
.draft-glossary-panel .knobs-control{flex-wrap:wrap;margin-inline-start:0}
.draft-glossary-panel .knobs-title-line>*{min-width:0;max-width:100%}
.draft-glossary-panel .knobs-title,.draft-glossary-panel .knobs-desc,.draft-glossary-copy{user-select:text}
.draft-glossary-stack{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}
.draft-glossary-stack .draft-glossary-stack+.draft-glossary-stack{border-top:0.5px solid var(--dsw-alias-border-l1);padding-top:8px}
.draft-glossary-copy{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.draft-glossary-copy[role=alert]{color:var(--dsw-alias-state-error-primary)}
.draft-glossary-menu.draft-glossary-menu{max-width:min(460px,calc(100vw - 32px));min-width:min(160px,calc(100vw - 32px))}
.draft-glossary-menu span{white-space:normal;overflow-wrap:anywhere}
.draft-glossary-dialog.draft-glossary-dialog{min-width:0;max-height:100%}
.draft-glossary-dialog .draft-glossary-dialog-content{min-height:0;overflow:auto}
.draft-glossary-dialog.draft-glossary-desktop{width:min(520px,100%)}
.draft-glossary-desktop .draft-glossary-input{box-sizing:border-box;width:100%;min-width:0}
.draft-glossary-term{display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;padding:6px 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.draft-glossary-term+.draft-glossary-term{border-top:0.5px solid var(--dsw-alias-border-l1)}
.draft-glossary-term>span:first-child{min-width:0;flex:1 1 120px}
.draft-glossary-term>span:last-child{display:flex;align-items:center;gap:8px;margin-inline-start:auto;min-width:0}
@media(pointer:coarse){.draft-glossary-panel input,.draft-glossary-desktop input{font-size:16px}}
`

export function action(ui: GlossaryUi, label: string, onClick: ComponentProps<GlossaryUi['Button']>['onClick'],
  props?: ComponentProps<GlossaryUi['Button']>) {
  return h(ui.Button, { type: 'button', variant: 'outline', size: 'sm', onClick, ...props }, label)
}

export function stack(...children: ReactNode[]) {
  return h('div', { className: 'draft-glossary-stack' }, ...children)
}

export function actions(...children: ReactNode[]) {
  return h('div', { className: 'draft-glossary-actions' }, ...children)
}

export function note(...children: ReactNode[]) {
  return h('div', { className: 'draft-glossary-copy' }, ...children)
}

export function list(title: string, entries: string[]) {
  return entries.length > 0 && note(h('strong', null, title), entries.map((item, i) => h('div', { key: i }, item)))
}

// Compare effective settings, including legacy entries that were not yet present in Config.sharing.
export function conflict({ t, view }: PanelProps, before: WorkspaceDiscoveryView) {
  function scopes(source: WorkspaceDiscoveryView) {
    const rows = new Map<string, { name: string; scope: string }>()
    const name = (id: string) => workspaceName(source.workspaces, id)
    for (const grant of source.sharing.grants) {
      rows.set(JSON.stringify([grant.workspaceId, grant.path]), {
        name: `${name(grant.workspaceId)} · ${grant.path}`, scope: t(grant.scope),
      })
    }
    for (const path of source.sharing.external) rows.set(`external:${path}`, { name: `${t('external')} · ${path}`, scope: t('shared') })
    for (const path of source.sharing.pending) rows.set(`legacy:${path}`, { name: `${t('pending')} · ${path}`, scope: t('shared') })
    rows.set('desktop', { name: t('desktopDictation'), scope: t(source.sharing.desktop?.enabled ? 'desktopEnabled' : 'off') })
    for (const key of source.sharing.desktop?.exceptions ?? []) {
      rows.set(`desktop:${key}`, { name: `${t('desktopException')} · ${key}`, scope: t('desktopEnabled') })
    }
    for (const ws of source.workspaces) {
      rows.set(`receive:${ws.id}`, { name: name(ws.id), scope: t(source.sharing.isolated.includes(ws.id) ? 'isolated' : 'receiving') })
    }
    return rows
  }
  const previous = scopes(before)
  const current = scopes(view)
  const changes = [...new Set([...previous.keys(), ...current.keys()])].map(key => {
    const from = previous.get(key)
    const to = current.get(key)
    return from?.scope !== to?.scope && h('div', { key }, `${to?.name ?? from?.name} · ${from?.scope ?? t('off')} → ${to?.scope ?? t('off')}`)
  })
  return h('div', { role: 'alert', className: 'draft-glossary-copy' }, t('conflict'), changes)
}

export function feedback({ editor, t }: Pick<PanelProps, 'editor' | 't'>, target: string) {
  if (editor.busy === target) return h('div', { role: 'status', className: KNOBS_PREVIEW_CLASS }, t('busy'))
  return editor.error?.target === target && h('div', { role: 'alert', className: 'draft-glossary-copy' },
    t(editor.error.label, { limit: WORKSPACE_PATH_LIMIT }))
}

export function workspaceName(workspaces: WorkspaceInfo[], id: string) {
  const workspace = workspaces.find(ws => ws.id === id)
  if (!workspace?.title.trim()) return id
  const sameTitle = workspaces.filter(ws => ws.title === workspace.title)
  if (sameTitle.length < 2) return workspace.title
  const short = id.slice(-8)
  return `${workspace.title} · ${sameTitle.some(ws => ws.id !== id && ws.id.endsWith(short)) ? id : short}`
}

export function capabilities(t: Translate, info: DirectoryInfo | ScopePreview) {
  return t('capabilities', { selected: info.selectedCount, pinned: info.pinnedCount, dictation: info.dictationCount })
}

export function directoryFacts(t: Translate, info: DirectoryInfo, local = true) {
  if (info.status !== 'ready') return h('div', { className: 'draft-glossary-copy', role: 'alert' }, t(directoryErrors[info.status]))
  return note(t('wsCounts', { rules: info.ruleCount, examples: info.exampleCount }),
    local && h('div', null, capabilities(t, info)))
}

export function overflow(t: Translate, view: WorkspaceDiscoveryView, ids: string[]) {
  return view.overflow.filter(row => ids.includes(row.workspaceId)).map(row =>
    h('div', { key: row.workspaceId, role: 'status' },
      ids.length > 1 && workspaceName(view.workspaces, row.workspaceId),
      list(t('overSelected'), row.selected), list(t('overPinned'), row.pinned)))
}

export function confirmedProviders(t: Translate, view: WorkspaceDiscoveryView, path: string, excludeId?: string) {
  const owners = view.sharing.grants.filter(g => g.path === path && g.scope === 'shared' && g.workspaceId !== excludeId)
    .map(g => workspaceName(view.workspaces, g.workspaceId))
  if (view.sharing.external.includes(path)) owners.push(t('external'))
  return owners
}

export function providers(t: Translate, view: WorkspaceDiscoveryView, path: string, excludeId?: string) {
  const owners = confirmedProviders(t, view, path, excludeId)
  const legacy = view.directories.find(d => d.path === path && d.aliases.length)
  if (legacy) owners.push(t(legacy.status === 'ready' ? 'legacyActive' : 'legacyPaused'))
  return owners
}

export function shareNotice(t: Translate, preview: WorkspaceDiscoveryView) {
  return stack(note(t('shareImpact')), note(t(preview.sharing.desktop?.enabled ? 'desktopShareOn' : 'desktopShareOff')),
    note(t('shareLimits')))
}

interface ChoiceProps {
  ui: GlossaryUi
  label: string
  disabled?: boolean
  selectedId?: string
  items: { id: string; label: string }[]
  choose(id: string): void
}

export function ChoiceMenu({ ui, label, disabled, selectedId, items, choose }: ChoiceProps) {
  const [open, setOpen] = useState(false)
  return h(ui.Menu, {
    open, portal: true, align: 'end', selectedId, items, listClassName: 'draft-glossary-menu',
    anchor: h(ui.Button, {
      type: 'button', variant: 'outline', size: 'sm', disabled, 'aria-haspopup': 'menu', 'aria-expanded': open,
      onClick: () => setOpen(!open),
    }, label, h(ui.IconChevronDownOutlineRegular, { size: 12 })),
    onClose: () => setOpen(false),
    onSelect: id => { setOpen(false); choose(id) },
  })
}
