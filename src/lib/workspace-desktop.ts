import { createElement as h, Fragment, useState } from 'react'
import { KnobRow } from '@miorin/dsh-plugin-knobs-ui'
import { termKey } from '@miorin/text-morphisms/glossary'
import type { WorkspaceDiscoveryView } from './sharing.js'
import { directoryErrors, type Prepared } from './workspace-form.js'
import {
  action, actions, confirmedProviders, conflict, feedback, note, stack, type PanelProps, type Translate,
} from './workspace-ui.js'

const target = 'desktop'
const pageSize = 50

interface Review {
  origin: HTMLElement
  before: WorkspaceDiscoveryView
  plan: Prepared
  exceptions: Set<string>
}

// Keep edits to individual keys without overwriting unrelated changes from another window.
function rebaseExceptions(view: WorkspaceDiscoveryView, review?: Review) {
  const exceptions = new Set(view.sharing.desktop?.exceptions)
  if (review) {
    const before = new Set(review.before.sharing.desktop?.exceptions)
    for (const key of before) if (!review.exceptions.has(key)) exceptions.delete(key)
    for (const key of review.exceptions) if (!before.has(key)) exceptions.add(key)
  }
  return exceptions
}

function count(view: WorkspaceDiscoveryView, exceptions: ReadonlySet<string>) {
  return view.desktopTerms.filter(term => !exceptions.has(term.key)).length
}

function sources(t: Translate, view: WorkspaceDiscoveryView) {
  const folders = view.directories.flatMap(({ path, status }) => {
    const names = confirmedProviders(t, view, path)
    if (!names.length) return []
    return [h('div', { key: path }, `${names.join(' · ')} · ${path}`,
      status !== 'ready' && h('div', { role: 'alert' }, t(directoryErrors[status])))]
  })
  return note(h('strong', null, t('desktopSources')), folders.length ? folders : h('div', null, t('desktopNoSources')))
}

interface TermsProps extends Pick<PanelProps, 'ui' | 't' | 'view'> {
  exceptions: ReadonlySet<string>
  disabled: boolean
  toggle(key: string, checked: boolean): void
}

function Terms({ ui, t, view, exceptions, disabled, toggle }: TermsProps) {
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const active = new Set(view.desktopTerms.map(term => term.key))
  // Keep a removed exception visible until save so it can still be undone.
  const inactive = (view.sharing.desktop?.exceptions ?? []).filter(key => !active.has(key))
    .map(key => ({ key, from: key, to: null }))
  const terms = [...inactive, ...view.desktopTerms]
  const query = termKey(search)
  const matches = !query ? terms : terms.filter(term => term.key.includes(query) || (term.to && termKey(term.to).includes(query)))
  return stack(
    note(h('strong', null, t('desktopTerms')), h('div', null, t('desktopExceptionHint'))),
    terms.length > pageSize && h(ui.Input, {
      className: 'draft-glossary-input', 'aria-label': t('desktopSearch'), placeholder: t('desktopSearch'),
      value: search, onChange: event => { setSearch(event.target.value); setLimit(pageSize) },
    }),
    !view.desktopTerms.length && note(t('desktopEmpty')),
    !!query && !matches.length && note(t('glossCount', { count: 0 })),
    h('div', { role: 'group', 'aria-label': t('desktopTerms') }, matches.slice(0, limit).map(({ from, to, key }) => {
      const label = to === null ? `${from} · ${t('desktopInactive')}` : `${from} → ${to}`
      return h('label', { key, className: 'draft-glossary-term', 'data-term-key': key },
        h('span', null, label), h('span', { className: 'draft-glossary-copy' }, t('desktopException'), h(ui.Switch, {
          label: `${label} · ${t('desktopException')}`, checked: exceptions.has(key), disabled, onChange: checked => toggle(key, checked),
        })))
    })),
    matches.length > limit && action(ui, t('desktopMore'), () => setLimit(limit + pageSize)))
}

export function DesktopDictation(props: PanelProps) {
  const { ui, t, view, editor } = props
  const [review, setReview] = useState<Review>()
  const { desktop } = view.sharing
  const enabled = desktop?.enabled === true

  function start(origin: HTMLElement) {
    void editor.run(target, async edit => {
      const exceptions = rebaseExceptions(view, review)
      const plan = await edit.prepare({ ...view.sharing, desktop: { enabled: true, exceptions: [...exceptions] } })
      setReview({ origin, before: view, plan, exceptions })
    })
  }

  function disable() {
    if (!desktop) return
    void editor.run(target, async edit => {
      const plan = await edit.prepare({ ...view.sharing, desktop: { ...desktop, enabled: false } })
      await edit.save(plan)
    })
  }

  function dialog(draft: Review) {
    const { before, plan, exceptions, origin } = draft
    const stale = before !== view || plan.revision !== editor.revision || editor.error?.label === 'conflict'
    function cancel() {
      if (editor.busy) return
      setReview(undefined)
      editor.clearError()
      queueMicrotask(() => { if (origin.isConnected) origin.focus({ preventScroll: true }) })
    }
    function toggle(key: string, checked: boolean) {
      const next = new Set(exceptions)
      if (checked) next.add(key)
      else next.delete(key)
      setReview({ ...draft, exceptions: next })
    }
    function confirm() {
      if (stale) return
      void editor.run(target, async edit => {
        // The candidate list includes exceptions. Editing them changes only the sharing field of this preview.
        const next = { ...plan.next, desktop: { enabled: true, exceptions: [...exceptions] } }
        await edit.save({ ...plan, next, preview: { ...plan.preview, sharing: next } })
        setReview(undefined)
      })
    }
    const footer = stack(
      editor.loadError ? h('div', { role: 'alert', className: 'draft-glossary-copy' }, t(editor.loadError))
        : editor.readOnly ? note(t('readOnly')) : editor.error?.label !== 'conflict' && feedback(props, target),
      !stale && h('div', { role: 'status', className: 'draft-glossary-copy' }, t('desktopCount', { count: count(plan.preview, exceptions) })),
      actions(
        action(ui, t('cancel'), cancel, { disabled: !!editor.busy, ...{ 'data-modal-autofocus': '' } }),
        editor.loadError ? action(ui, t('glossReload'), editor.refresh, { disabled: !!editor.busy })
          : stale ? action(ui, t('reviewAgain'), () => start(origin), { disabled: editor.locked })
          : action(ui, t(enabled ? 'confirmChange' : 'desktopConfirm'), confirm, { disabled: editor.locked, variant: 'primary' })))
    return h(ui.Modal, {
      open: true, tone: enabled ? undefined : 'warning', title: t('desktopDictation'), closeLabel: t('cancel'),
      onClose: cancel, className: 'draft-glossary-dialog draft-glossary-desktop', contentClassName: 'draft-glossary-dialog-content', footer,
    }, stale ? conflict(props, before) : stack(
      note(t('desktopHint')), note(t('desktopImpact')), sources(t, plan.preview),
      h(Terms, { ui, t, view: plan.preview, exceptions, disabled: editor.locked, toggle })))
  }

  return h(Fragment, null, h(KnobRow, {
    title: t('desktopDictation'), description: t('desktopHint'), 'data-desktop-dictation': '',
    indicator: h(ui.Tag, { tone: enabled ? 'info' : 'neutral' }, t(enabled ? 'desktopEnabled' : 'off')),
    extraCopy: enabled && note(t('desktopCount', { count: count(view, new Set(desktop.exceptions)) })),
    control: actions(
      action(ui, t(enabled ? 'manage' : 'desktopEnable'), event => start(event.currentTarget), { disabled: editor.locked }),
      enabled && action(ui, t('disable'), disable, { disabled: editor.locked })),
    below: (!review && feedback(props, target)) || undefined,
  }), review && dialog(review))
}
