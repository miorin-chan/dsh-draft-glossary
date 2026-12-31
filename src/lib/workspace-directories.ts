import { createElement as h, Fragment, useState, type ReactNode } from 'react'
import { KnobRow, KNOBS_DANGER_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { inspectDirectory } from './glossary-client.js'
import type { GrantScope, WorkspaceDiscoveryView, WorkspaceInfo } from './sharing.js'
import { grantFor, legacyGroups, withExternal, withGrant } from './sharing-draft.js'
import { reject, type Prepared } from './workspace-form.js'
import {
  action, actions, conflict, directoryFacts, feedback, list, note, overflow, providers, stack, workspaceName, type PanelProps,
} from './workspace-ui.js'

type Change = { kind: 'workspace'; workspaceId: string; path: string; scope: GrantScope | 'off' }
  | { kind: 'external'; path: string; scope: 'shared' | 'off' }

interface Review {
  change: Change
  origin: HTMLElement
  target: string
  before: WorkspaceDiscoveryView
  plan?: Prepared
  physical: string
}

interface DirectoryProps extends PanelProps {
  reviewLegacy(path: string): void
  manage(id: string): void
}

function useDirectoryReview(props: DirectoryProps, onSaved?: () => void) {
  const { ui, t, view, editor, manage, reviewLegacy } = props
  const [review, setReview] = useState<Review>()

  function start(change: Change, origin: HTMLElement) {
    const target = change.kind === 'external' && change.scope === 'shared' ? 'external' : change.path
    void editor.run(target, async edit => {
      const { path, scope } = change
      const draft = { change, origin, target, before: view, physical: path }
      setReview(draft)
      const current = change.kind === 'workspace' && grantFor(view.sharing, change.workspaceId, path)
      const widening = scope === 'shared' || (scope === 'local' && !current)
      const info = widening ? await inspectDirectory(path, edit.signal) : view.directories.find(d => d.path === path)
      edit.check()
      const physical = info?.path ?? path
      if (change.kind === 'workspace' && physical !== path) reject('moved')
      if (widening && !current && legacyGroups(view).some(group => group.path === physical)) {
        reviewLegacy(physical)
        return
      }
      if (widening && info && info.status !== 'ready') reject(info.status === 'changed' ? 'moved' : info.status)
      const next = change.kind === 'workspace' ? withGrant(view.sharing, change.workspaceId, path, scope)
        : withExternal(view.sharing, physical, scope === 'shared')
      const plan = await edit.prepare(next)
      setReview({ ...draft, plan, physical })
    })
  }

  function cancel() {
    if (editor.busy) return
    setReview(undefined)
    editor.clearError()
    const origin = review?.origin
    queueMicrotask(() => { if (origin?.isConnected) origin.focus({ preventScroll: true }) })
  }

  function confirmation(target: string): ReactNode {
    if (!review || review.target !== target) return feedback(props, target)
    const { change, plan, physical: path } = review
    const stale = (plan && plan.revision !== editor.revision)
      || (editor.error?.target === target && editor.error.label === 'conflict')
    if (!plan && !stale) return feedback(props, target)
    const preview = plan?.preview ?? view
    const info = preview.directories.find(d => d.path === path)
    const owner = change.kind === 'workspace' ? change.workspaceId : undefined
    const global = change.scope === 'shared'
    const name = owner ? workspaceName(preview.workspaces, owner) : t('external')
    const canReview = !owner || view.workspaces.some(ws => ws.id === owner && ws.paths.includes(path))
    const confirm = () => {
      if (!plan || stale) return
      void editor.run(target, async edit => {
        await edit.save(plan)
        setReview(undefined)
        if (change.kind === 'external' && global) onSaved?.()
      })
    }
    const buttons = actions(
      h(ui.Button, { type: 'button', size: 'sm', variant: 'outline', disabled: !!editor.busy, onClick: cancel,
        ...{ 'data-modal-autofocus': '' } }, t('cancel')),
      stale ? action(ui, t('reviewAgain'), () => start(change, review.origin), { disabled: editor.locked || !canReview })
        : action(ui, t(global ? 'confirmShare' : 'confirmChange'), confirm, { disabled: editor.locked, variant: 'primary' }))
    const body = stack(
      note(h('strong', null, `${name} · ${t(change.scope)}`), h('div', null, path)),
      change.scope !== 'off' && info && directoryFacts(t, info, !!owner),
      owner && overflow(t, preview, [owner]),
      !global && list(t('remaining'), providers(t, preview, path)),
      stale ? conflict(props, review.before) : feedback(props, target))
    if (!global) return stack(body, buttons)
    return h(ui.Modal, {
      open: true, tone: 'warning', title: t('shareTitle', { name }), closeLabel: t('cancel'),
      onClose: cancel, className: 'draft-glossary-dialog', contentClassName: 'draft-glossary-dialog-content', footer: buttons,
    }, stack(body, !owner && note(t('externalHint')),
      !owner && preview.workspaces.filter(ws => ws.paths.includes(path)).map(ws => h('div', { key: ws.id },
        note(workspaceName(preview.workspaces, ws.id)),
        action(ui, t('goManage'), () => manage(ws.id), { disabled: !!editor.busy }))),
      note(t('shareImpact')), note(t('shareLimits'))))
  }
  return { start, confirmation, reviewing: !!review?.plan, target: review?.target }
}

export function WorkspaceManager(props: DirectoryProps & { workspace: WorkspaceInfo; inspect(): void; close(): void }) {
  const { ui, t, view, workspace, editor } = props
  const { id, paths } = workspace
  const { sharing } = view
  const { start, confirmation, reviewing, target } = useDirectoryReview(props)
  const receiving = !sharing.isolated.includes(id)
  const grants = sharing.grants.filter(g => g.workspaceId === id)
  const shared = grants.filter(g => g.scope === 'shared').length
  const directories = [...new Set([...paths, ...grants.map(g => g.path)])]
  const removed = target && !directories.includes(target) ? target : undefined
  const count = view.directories.filter(d => d.status === 'ready' && providers(t, view, d.path, id).length
    && !grantFor(sharing, id, d.path) && !d.aliases.includes(paths[0])).length
  const toggle = () => { void editor.run('receive', edit => edit.receive(id, !receiving)) }
  return h(Fragment, null,
    h(KnobRow, {
      title: workspaceName(view.workspaces, id), description: t('provided'), 'data-workspace-id': id,
      control: action(ui, t('done'), props.close, { disabled: !!editor.busy }), extraCopy: note(t('localHint')),
    }),
    ...directories.map((path, index) => {
      const info = view.directories.find(d => d.path === path || d.aliases.includes(path))
      const current = grantFor(sharing, id, path)?.scope ?? 'off'
      const legacy = info && info.aliases.length > 0
      const paused = !paths.includes(path)
      const inherited = receiving && current === 'off' && info?.status === 'ready' && providers(t, view, path, id).length > 0
      const choose = (scope: GrantScope | 'off') => {
        const label = scope === 'local' && current === 'shared' ? t('withdraw') : t(scope)
        return action(ui, label, event => start({ kind: 'workspace', workspaceId: id, path, scope }, event.currentTarget), {
          'aria-pressed': current === scope, variant: current === scope ? 'primary' : 'outline',
          disabled: editor.locked || current === scope || (paused && scope !== 'off'),
        })
      }
      return h('div', { key: path, role: 'group', 'aria-label': path, 'data-path': path, className: 'draft-glossary-directory' }, h(KnobRow, {
        title: path, indicator: h(ui.Tag, { tone: paused ? 'warning' : 'neutral' }, t(paused ? 'moved' : index ? 'additional' : 'primary')),
        extraCopy: info && directoryFacts(t, info, !!grantFor(sharing, id, path) || info.aliases.includes(paths[0])),
        below: legacy ? stack(
          note(t(info.status === 'ready' ? 'legacyActive' : 'legacyPaused'), info.aliases.includes(paths[0]) && ` · ${t('legacyLocal')}`),
          actions(action(ui, t('review'), () => props.reviewLegacy(info.path), { disabled: !!editor.busy })))
          : stack(actions(choose('off'), choose('local'), choose('shared')), inherited && note(t('stillReceived')), confirmation(path)),
      }))
    }),
    removed && stack(note(removed), note(t('moved')), confirmation(removed)),
    h(KnobRow, {
      title: t('receive'), description: t('receiveHint'), onTitleClick: editor.locked || reviewing ? undefined : toggle,
      extraCopy: !receiving && note(t('stoppedReceiving', { shared, count })),
      control: h(ui.Switch, { checked: receiving, label: t('receive'), disabled: editor.locked || reviewing, onChange: toggle }),
      below: feedback(props, 'receive') || undefined,
    }),
    h(KnobRow, { title: t('inspectSources'), control: action(ui, t('inspectLocal'), props.inspect) }))
}

export function ExternalDirectories(props: DirectoryProps) {
  const { ui, t, view, editor } = props
  const [path, setPath] = useState('')
  const { start, confirmation, target } = useDirectoryReview(props, () => setPath(''))
  const removed = target && target !== 'external' && !view.sharing.external.includes(target)
  const add = (origin: HTMLElement) => {
    if (path.trim() && !editor.locked) start({ kind: 'external', path: path.trim(), scope: 'shared' }, origin)
  }
  return h(Fragment, null,
    h(KnobRow, { title: t('external'), description: t('externalHint'),
      below: stack(actions(
        h(ui.Input, {
          className: 'draft-glossary-input', value: path, 'aria-label': t('external'), placeholder: t('wsAddPlaceholder'),
          disabled: editor.locked, onChange: event => { setPath(event.target.value); editor.clearError() },
          onKeyDown: event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) add(event.currentTarget) },
        }),
        action(ui, t('addDirectory'), event => add(event.currentTarget), { disabled: editor.locked || !path.trim() })),
        confirmation('external')),
    }),
    removed && stack(note(target), confirmation(target)),
    ...view.sharing.external.map(path => {
      const info = view.directories.find(d => d.path === path)
      return h('div', { key: path, 'data-path': path, className: 'draft-glossary-directory' }, h(KnobRow, {
        title: path, extraCopy: info && directoryFacts(t, info, false),
        control: action(ui, t('stopSharing'), event => start({ kind: 'external', path, scope: 'off' }, event.currentTarget),
          { disabled: editor.locked, className: KNOBS_DANGER_CLASS }),
        below: confirmation(path) || undefined,
      }))
    }))
}
