import { createElement as h, Fragment, useState } from 'react'
import { KnobRow, KNOBS_DANGER_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { inspectDirectory, workspaceDiscoveryRequest } from './glossary-client.js'
import type { DirectoryInfo, Grant, WorkspaceInfo } from './sharing.js'
import {
  grantFor, legacyGroups, legacyOwners, migrate, selectGrant, stillPending, type Decision, type Selection,
} from './sharing-draft.js'
import { reject, type Prepared } from './workspace-form.js'
import {
  action, actions, ChoiceMenu, conflict, directoryFacts, feedback, list, note, overflow, providers, stack, workspaceName, type PanelProps,
} from './workspace-ui.js'

interface MigrationProps extends PanelProps {
  focusPath?: string
  close(): void
}

function describeGrant({ view, t }: PanelProps, grant: Grant, headingPath?: string) {
  const name = workspaceName(view.workspaces, grant.workspaceId)
  return grant.path === headingPath ? `${name} · ${t(grant.scope)}` : `${name} · ${grant.path} · ${t(grant.scope)}`
}

function summary(props: PanelProps, row: Selection, plan?: Prepared) {
  const { t, view } = props
  const { source, decision } = row
  const grants = decision.kind === 'bind' ? decision.grants : []
  const paths = new Set(decision.kind === 'external' ? [source.path] : grants.map(g => g.path))
  const details = plan?.preview.directories.filter(d => paths.has(d.path)) ?? []
  const lost = legacyOwners(view, source).filter(ws => !grantFor(view.sharing, ws.id, source.path)
    && !grants.some(g => g.workspaceId === ws.id && g.path === source.path))
  return stack(
    decision.kind === 'bind' ? grants.map(g => h('div', { className: 'draft-glossary-copy', key: g.workspaceId },
      describeGrant(props, g, source.path))) : note(t(decision.kind === 'disable' ? 'disable' : 'keepExternal')),
    decision.kind === 'external' && note(t('externalHint')),
    ...details.map(info => directoryFacts(t, info, decision.kind === 'bind')),
    list(t('loss'), lost.map(ws => workspaceName(view.workspaces, ws.id))),
    list(t('unmasked'), details.find(d => d.path === source.path)?.masks ?? source.masks))
}

interface RowProps extends PanelProps {
  source: DirectoryInfo
  choice?: Decision
  choose(next: Decision | undefined): void
}

function LegacyRow(props: RowProps) {
  const { ui, t, view, editor, source, choice, choose } = props
  const { path, aliases } = source
  const ready = source.status === 'ready'
  const owners = legacyOwners(view, source)
  const candidates = view.workspaces.filter(ws => ws.paths.includes(path))
  const [other, setOther] = useState<{ id: string; info: DirectoryInfo }>()
  const alternatives = view.workspaces.flatMap(ws => ws.paths
    .filter(p => !legacyGroups(view).some(group => group.path === p))
    .map(p => ({ ws, path: p })))
  const grants = choice?.kind === 'bind' ? choice.grants : []
  const selectOther = (id: string) => {
    const next = alternatives[Number(id)]
    if (!next) return
    void editor.run(path, async edit => {
      const info = await inspectDirectory(next.path, edit.signal)
      edit.check()
      if (info.path !== next.path) reject('moved')
      setOther({ id: next.ws.id, info })
    })
  }
  function candidate(ws: WorkspaceInfo, info: DirectoryInfo) {
    const original = info.path === path
    const main = ws.paths[0] === info.path
    const alias = original && !aliases.includes(path)
    const privileges = original && owners.some(owner => owner.id === ws.id)
    const bind = (scope: Grant['scope']) => {
      const current = grants.find(g => g.workspaceId === ws.id && g.path === info.path)
      const label = original ? t(scope === 'shared' ? 'bindShared' : 'bindLocal') : t(scope)
      const pressed = current?.scope === scope
      return action(ui, label, () => {
        const keep = grants.every(g => g.path === info.path) ? choice : undefined
        choose(selectGrant(keep, { workspaceId: ws.id, path: info.path, scope }))
      }, { disabled: editor.locked || info.status !== 'ready', 'aria-pressed': pressed, variant: pressed ? 'primary' : 'outline' })
    }
    const name = workspaceName(view.workspaces, ws.id)
    return h('div', { key: JSON.stringify([ws.id, info.path]), role: 'group', 'aria-label': name,
      'data-workspace-id': ws.id, className: 'draft-glossary-stack' },
      note(h('strong', null, name), ' · ', t(main ? 'primary' : 'additional'),
        alias && ` · ${t('alias')}`, !original && h('div', null, info.path)),
      !original && directoryFacts(t, info),
      info.status === 'ready' && !privileges && note(t('gain')),
      original && ready && candidates.length === 1 && privileges && note(t('recommend')),
      actions(bind('local'), bind('shared')))
  }
  const alternative = other && view.workspaces.find(ws => ws.id === other.id && ws.paths.includes(other.info.path))
  const extra = stack(
    ...aliases.filter(p => p !== path).map(p => note(`${t('alias')} · ${p}`)), directoryFacts(t, source),
    ready && note(t('legacyUse')),
    list(t('legacyLocal'), owners.map(ws => workspaceName(view.workspaces, ws.id))),
    candidates.length > 0 && note(h('strong', null, t('candidates'))),
    ...candidates.map(ws => candidate(ws, source)),
    alternatives.length > 0 && h(ChoiceMenu, {
      ui, label: t('chooseOther'), disabled: editor.locked, choose: selectOther,
      items: alternatives.map(({ ws, path }, i) => ({ id: String(i), label: `${workspaceName(view.workspaces, ws.id)} · ${path}` })),
    }),
    alternative && other && candidate(alternative, other.info),
    feedback(props, path),
    actions(
      action(ui, t('keepExternal'), () => choose({ kind: 'external' }), {
        disabled: editor.locked || !ready, 'aria-pressed': choice?.kind === 'external',
        variant: choice?.kind === 'external' ? 'primary' : 'outline',
      }),
      action(ui, t('disable'), () => choose({ kind: 'disable' }), {
        disabled: editor.locked, 'aria-pressed': choice?.kind === 'disable', className: KNOBS_DANGER_CLASS,
      }),
      action(ui, t('later'), () => { setOther(undefined); choose(undefined) }, { disabled: !!editor.busy })),
    choice && summary(props, { source, decision: choice }))
  return h('div', { role: 'group', 'aria-label': path, 'data-path': path, className: 'draft-glossary-directory' }, h(KnobRow, {
    title: path, indicator: h(ui.Tag, { tone: ready ? 'info' : 'warning' }, t(ready ? 'legacyActive' : 'legacyPaused')),
    below: extra,
  }))
}

function checklist(props: MigrationProps, rows: Selection[], plan: Prepared) {
  const { t } = props
  const { preview } = plan
  const grants = rows.flatMap(row => row.decision.kind === 'bind' ? row.decision.grants : [])
  const global = rows.flatMap(({ source, decision }) => decision.kind === 'external' ? [`${t('external')} · ${source.path}`] : [])
  global.push(...grants.filter(g => g.scope === 'shared').map(g => describeGrant(props, g)))
  return stack(
    ...rows.map(row => {
      const { source } = row
      const shared = row.decision.kind === 'bind' && row.decision.grants.some(g => g.path === source.path && g.scope === 'shared')
      return h('div', { key: source.path, 'data-path': source.path, className: 'draft-glossary-stack' },
        note(h('strong', null, source.path), source.aliases.filter(p => p !== source.path).map(p => h('div', { key: p }, p))),
        summary(props, row, plan),
        !shared && row.decision.kind !== 'external' && list(t('remaining'), providers(t, preview, source.path)))
    }),
    overflow(t, preview, grants.map(g => g.workspaceId)),
    list(t('sharingList'), global),
    global.length > 0 && note(t('shareImpact')), global.length > 0 && note(t('shareLimits')),
    note(t('pendingCount', { count: legacyGroups(preview).length })))
}

export function Migration(props: MigrationProps) {
  const { ui, t, view, editor, focusPath, close } = props
  const [selections, setSelections] = useState<Selection[]>([])
  const [plan, setPlan] = useState<Prepared>()
  const [basis, setBasis] = useState({ revision: editor.revision, view })
  const groups = legacyGroups(view)
  const stale = selections.filter(row => !stillPending(view, row.source))
  const changed = !!selections.length && (basis.revision !== editor.revision || editor.error?.label === 'conflict')
  const final = !changed && plan
  function choose(source: DirectoryInfo, decision: Decision | undefined) {
    const rows = selections.filter(row => row.source.path !== source.path)
    if (decision) rows.push({ source, decision })
    if (!selections.length) setBasis({ revision: editor.revision, view })
    setSelections(rows)
    setPlan(undefined)
    editor.clearError()
  }
  function preview() {
    void editor.run('migration', async edit => {
      const rows = selections.map(row => ({ ...row, source: groups.find(group => group.path === row.source.path) ?? row.source }))
      const prepared = await edit.prepare(migrate(view, rows))
      setSelections(rows)
      setBasis({ revision: prepared.revision, view })
      setPlan(prepared)
    })
  }
  function confirm(prepared: Prepared) {
    void editor.run('migration', async edit => {
      try {
        // A removed alias is no longer in the proposed view. Check its physical group before committing.
        const current = await workspaceDiscoveryRequest({ action: 'listWorkspaces' }, edit.signal)
        edit.check()
        for (const { source } of selections) {
          if (!stillPending(current, source)) reject('changed')
          // Disabled and replaced folders are absent from the proposed view.
          if (current.directories.find(d => d.path === source.path)?.stamp !== source.stamp) reject('changed')
        }
        await edit.save(prepared)
        close()
      } finally {
        if (!edit.signal.aborted) setPlan(undefined)
      }
    })
  }
  const header = h(KnobRow, {
    title: t(final ? 'previewChanges' : 'review'), description: t('legacyHint'),
    control: action(ui, t('cancel'), () => final ? setPlan(undefined) : close(), { disabled: !!editor.busy }),
    extraCopy: changed && conflict(props, basis.view),
  })
  if (final) {
    const review = { ...props, view: { ...view, workspaces: final.preview.workspaces } }
    return h(Fragment, null, header, checklist(review, selections, final), feedback(props, 'migration'),
      actions(action(ui, t('confirmList'), () => confirm(final), { disabled: editor.locked, variant: 'primary' })))
  }
  return h(Fragment, null, header,
    ...stale.map(row => h('div', { key: `stale:${row.source.path}` },
      note(row.source.path), summary(props, row), h('div', { role: 'alert' }, t('invalidDraft')),
      action(ui, t('later'), () => choose(row.source, undefined), { disabled: !!editor.busy }))),
    ...groups.sort((a, b) => Number(b.path === focusPath) - Number(a.path === focusPath)).map(source => h(LegacyRow, {
      ...props, key: source.path, source,
      choice: selections.find(row => row.source.path === source.path && !stale.includes(row))?.decision,
      choose: decision => choose(source, decision),
    })),
    editor.error?.label !== 'conflict' && feedback(props, 'migration'),
    actions(action(ui, t('previewChanges'), preview, { variant: 'primary', disabled: editor.locked || !selections.length || !!stale.length }),
      action(ui, t('glossReload'), editor.refresh, { disabled: !!editor.busy || editor.loading })))
}
