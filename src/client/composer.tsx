import * as React from 'react'
import { Button, Checkbox, Modal, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { glossaryRequest, refreshGlossary, useGlossary, verifyGlossary, type GlossaryScope } from '../lib/glossary-client.js'
import { mutedRule, termKey, type TermMatch } from '../lib/glossary.js'
import { applySelection, atom, rebaseIgnored, suggestions, visibleMatches } from '../lib/review.js'
import { project, rangesFor, highlight } from './surface.js'
import type { Label } from './labels.js'
import { Hover } from './hover.js'
import { styles } from './styles.js'

type Props = Pick<PropsRuntime<'conversation.input.right'>, 'inputActions' | 'sessionId' | 'useInput' | 'useWorkspaces'> & {
  t: Translate<Label>
}
interface Scan {
  editor: HTMLElement
  draft: NonNullable<ReturnType<typeof project>>
  scope: GlossaryScope
  matches: TermMatch[]
  checked?: Set<TermMatch>
}

interface Continuation { text: string, version: string, checked: TermMatch[] }
interface Notice { text: string, undo?: () => Promise<unknown> }

async function disable(scope: GlossaryScope, item: TermMatch, signal: AbortSignal) {
  const { workspaceId, version, index } = scope
  const current = await glossaryRequest({ action: 'list', workspaceId }, signal)
  if (current.version !== version) throw new Error('changed')
  // A catalogue phrase like IP地址 may also match IP 地址. An explicit
  // spaced preference, when present, is a distinct rule.
  const key = index.has(item.from) ? termKey(item.from) : termKey(item.from).replace(' ', '')
  const rule = mutedRule(current.rules, key)
  const saved = await glossaryRequest({ action: 'save', workspaceId, version,
    rules: [rule, ...current.rules.filter(entry => termKey(entry.from) !== key)] }, signal)
  return { version: saved.version, undo: () => glossaryRequest({ action: 'save', workspaceId,
    rules: current.rules, version: saved.version }) }
}

export function Composer(props: Props) {
  const { useInput, useWorkspaces, sessionId } = props
  const state = useInput(current => current)
  const scope = useGlossary(React, sessionId, useWorkspaces)
  const anchor = React.useRef<HTMLStyleElement>(null)
  const [scan, setScan] = React.useState<Scan>()
  const [composing, setComposing] = React.useState(false)
  const [notice, notify] = React.useState<Notice>()
  const resume = React.useRef<Continuation>(undefined)
  const ignored = React.useRef<{ text: string, items: readonly TermMatch[] }>({ text: '', items: [] })
  const name = 'draft-glossary-' + React.useId().replace(/[^\w-]/g, '')
  React.useEffect(() => {
    const editor = anchor.current?.closest('[data-composer-card]')?.querySelector('[data-composer-input]')
    if (!editor) return
    const start = () => setComposing(true), end = () => setComposing(false)
    editor.addEventListener('compositionstart', start)
    editor.addEventListener('compositionend', end)
    return () => {
      editor.removeEventListener('compositionstart', start)
      editor.removeEventListener('compositionend', end)
    }
  }, [])
  React.useLayoutEffect(() => {
    setScan(undefined)
    const previous = resume.current
    resume.current = undefined
    if (!state.draft) ignored.current = { text: '', items: [] }
    if (!scope || !state.draft || state.phase !== 'plain' || composing) return
    const scanDraft = () => {
      const editor = anchor.current?.closest('[data-composer-card]')?.querySelector<HTMLElement>('[data-composer-input]')
      if (!editor) return
      const draft = project(editor, state)
      if (!draft) return
      const items = rebaseIgnored(ignored.current.text, draft.text, ignored.current.items)
      ignored.current = { text: draft.text, items }
      const matches = visibleMatches(suggestions(scope.index, draft.text), items)
      if (!matches.length) return
      // Restore only our own one-item operation, never external edits.
      let checked: Set<TermMatch> | undefined
      if (previous?.text === draft.text && previous.version === scope.version) {
        const byStart = new Map(previous.checked.map(m => [m.start, m]))
        checked = new Set(matches.filter(m => {
          const p = byStart.get(m.start)
          return p && p.from === m.from && p.to === m.to && p.source === m.source
        }))
      }
      setScan({ editor, draft, scope, matches, checked })
    }
    // Debounce initial discovery and large pastes. Once visible, refresh
    // short drafts before paint so the toolbar doesn't jump on each key.
    if (previous || (scan && state.draft.length <= 4096)) { scanDraft(); return }
    const timer = window.setTimeout(scanDraft, 160)
    return () => window.clearTimeout(timer)
  }, [scope, state.draftRev, state.phase, composing])
  const active = scan && scan.scope === scope && scan.draft.revision === state.draftRev && state.phase === 'plain' && !composing
  return <>
    <style ref={anchor}>{styles}{`::highlight(${name}) { background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent); }`}</style>
    {notice && <Toast key={notice.text} text={notice.text} onDone={() => notify(undefined)}
      actions={notice.undo && [{ label: props.t('undo'), onClick: () => {
        notify(undefined)
        void notice.undo?.().catch(() => notify({ text: props.t('error') }))
      } }]} />}
    {active && <Review {...props} key={`${state.draftRev}-${scope.version}`} scan={scan} name={name} currentText={() => project(scan.editor, state)?.text}
      resume={resume} notify={notify}
      ignore={item => { ignored.current.items = [...ignored.current.items, item] }} />}
  </>
}

function Review({ scan, name, t, inputActions, currentText, ignore, resume, notify }: Props & {
  scan: Scan, name: string, currentText(): string | undefined, ignore(item: TermMatch): void
  resume: React.RefObject<Continuation | undefined>, notify(message: Notice): void
}) {
  const { draft, editor, scope } = scan
  const [matches, setMatches] = React.useState(scan.matches)
  const [selected, choose] = React.useState(() => scan.checked ?? new Set(matches.filter(m => m.preselect)))
  const [open, setOpen] = React.useState(!!scan.checked)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState(false)
  const running = React.useRef<AbortController>(undefined)
  const ranges = React.useMemo(() => rangesFor(draft.leaves, matches), [draft, matches])
  React.useLayoutEffect(() => highlight(name, ranges), [name, ranges])
  React.useLayoutEffect(() => () => running.current?.abort(), [])

  function toggle(item: TermMatch, value: boolean) {
    const next = new Set(selected)
    if (value) next.add(item)
    else next.delete(item)
    choose(next)
  }
  async function commit(items: TermMatch[], action: 'apply' | 'accept' | 'mute' = 'apply') {
    if (running.current) return
    const controller = running.current = new AbortController()
    setBusy(true)
    setError(false)
    try {
      await verifyGlossary(scope, request => glossaryRequest(request, controller.signal))
      if (controller.signal.aborted) return
      if (!editor.isConnected || inputActions.captureInsertion().draftRev !== draft.revision || currentText() !== draft.text) {
        throw new Error('changed')
      }
      const item = items[0]
      if (action === 'mute') {
        const { undo, version } = await disable(scope, item, controller.signal)
        if (open) resume.current = { text: draft.text, version, checked: [...selected] }
        notify({ text: `${t('muted')} · ${item.from} · ${t(scope.workspaceId ? 'workspace' : 'global')}`, undo })
      } else {
        if (open && action === 'accept' && matches.length > 1) {
          const text = draft.text.slice(0, item.start) + item.to + draft.text.slice(item.end)
          const delta = item.to.length - item.from.length
          const checked = [...selected].filter(m => m !== item).map(m => m.start < item.start ? m
            : { ...m, start: m.start + delta, end: m.end + delta })
          resume.current = { text, version: scope.version, checked }
        }
        if (!applySelection(inputActions, draft, items)) throw new Error('changed')
      }
      setOpen(false)
    } catch {
      resume.current = undefined
      if (!controller.signal.aborted) { setError(true); notify({ text: t('error') }); refreshGlossary() }
    } finally {
      running.current = undefined
      setBusy(false)
    }
  }
  function actions(item: TermMatch) {
    return <div className="dg-actions">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void commit([item], 'accept')}>{t('accept')}</Button>
      <Button size="sm" disabled={busy} onClick={() => {
        ignore(item)
        toggle(item, false)
        setMatches(matches.filter(other => other !== item))
      }}>{t('ignore')}</Button>
      <Button size="sm" disabled={busy} onClick={() => void commit([item], 'mute')}>{t(scope.workspaceId ? 'mute' : 'muteAll')}</Button>
    </div>
  }
  if (!matches.length) return null
  const count = matches.length
  const title = `${t('review')} · ${count}`
  return <>
    <Tooltip label={title} side="top" portal>
      <button type="button" className="dg-trigger" aria-label={title} aria-haspopup="dialog" aria-expanded={open}
        onMouseDown={e => e.preventDefault()} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 14 6.5 3 11 14M4 10h5M11 9l2.2 2.2L18 5.5M2 17h9" />
        </svg><span>{t('review')}</span>{count}
      </button>
    </Tooltip>
    {!open && <Hover editor={editor} ranges={ranges}>{item => <>
      <div className="dg-pair"><span>{item.from} → <strong>{item.to}</strong></span> <small>{t(item.source)}</small></div>
      {actions(item)}
    </>}</Hover>}
    <Modal open={open} className="dg-review" title={title} closeLabel={t('close')}
      onClose={() => { running.current?.abort(); setOpen(false) }}
      footer={<Button variant="primary" disabled={!selected.size || busy}
        onClick={() => void commit(matches.filter(item => selected.has(item)))}>{t('apply')} · {selected.size}</Button>}>
      <div className="dg-all">
        <Checkbox label={t('select')} checked={selected.size === count} indeterminate={selected.size > 0 && selected.size < count}
          disabled={busy} onChange={all => choose(new Set(all ? matches : []))} />
        <small>{t('hint')}</small>
      </div>
      {error && <div role="alert" className="dg-error">{t('error')}</div>}
      <div className="dg-list">
        {matches.map(item => <div key={item.start} className="dg-row">
          <div className="dg-pair">
            <Checkbox label={`${item.from} → ${item.to}`} checked={selected.has(item)} disabled={busy} onChange={on => toggle(item, on)} />
            <small>{t(item.source)}</small>
          </div>
          <div className="dg-context" dir="auto">
            {draft.text.slice(Math.max(0, item.start - 20), item.start).split(atom).at(-1)}<b>{item.from}</b>
            {draft.text.slice(item.end, item.end + 20).split(atom)[0]}
          </div>
          {actions(item)}
        </div>)}
      </div>
    </Modal>
  </>
}
