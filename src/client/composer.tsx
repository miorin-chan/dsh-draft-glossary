import * as React from 'react'
import { Button, Checkbox, Modal, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { glossaryRequest, refreshGlossary, sessionWorkspace, useGlossary, verifyGlossary, type GlossaryScope } from '../lib/glossary-client.js'
import { mutedRule, termKey, type TermMatch } from '../lib/glossary.js'
import { applySelection, applyTextSelection, atom, rebaseIgnored, suggestions, visibleMatches, type TextEditor } from '../lib/review.js'
import { project, rangesFor, highlight } from './surface.js'
import type { Label } from './labels.js'
import { Hover } from './hover.js'

type RegisterHighlight = (name: string) => (() => void) | undefined
type Props = Pick<PropsRuntime<'conversation.input.right'>, 'inputActions' | 'sessionId' | 'useInput' | 'useWorkspaces'> & {
  t: Translate<Label>
  registerHighlight?: RegisterHighlight
}
type Source = TextEditor | { state: Parameters<typeof project>[1], inputActions: Props['inputActions'] }
interface Scan {
  editor?: HTMLElement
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
  // Spaced acronyms carry an explicit muteKey (e.g. "a p i") so muting the spaced form
  // leaves unspaced casing rules intact. Catalogue mixed phrases fall back to the compact key.
  const key = item.muteKey ?? (index.has(item.from) ? termKey(item.from) : termKey(item.from).replace(' ', ''))
  const rule = mutedRule(current.rules, key)
  const saved = await glossaryRequest({ action: 'save', workspaceId, version,
    rules: [rule, ...current.rules.filter(entry => termKey(entry.from) !== key)] }, signal)
  return { version: saved.version, undo: () => glossaryRequest({ action: 'save', workspaceId,
    rules: current.rules, version: saved.version }) }
}

export function Composer(props: Props) {
  const { useInput, useWorkspaces, sessionId, inputActions, t, registerHighlight } = props
  const state = useInput(current => current)
  const workspaceId = useWorkspaces(current => sessionWorkspace(current, sessionId))
  const scope = useGlossary(React, sessionId || undefined, workspaceId)
  return <Proofreader t={t} scope={scope} source={{ state, inputActions }} registerHighlight={registerHighlight} />
}

export function TextReview(props: TextEditor & Pick<Props, 't'>) {
  const scope = useGlossary(React, '', props.workspaceId)
  return <Proofreader t={props.t} scope={scope} source={props} />
}

function Proofreader({ source, scope, t, registerHighlight }: {
  source: Source, scope?: GlossaryScope, t: Translate<Label>, registerHighlight?: RegisterHighlight
}) {
  const native = 'state' in source
  const text = native ? source.state.draft : source.text
  const revision = native ? source.state.draftRev : 0
  const plain = !native || source.state.phase === 'plain'
  const anchor = React.useRef<HTMLSpanElement>(null)
  const [scan, setScan] = React.useState<Scan>()
  const [composing, setComposing] = React.useState(false)
  const [notice, notify] = React.useState<Notice>()
  const resume = React.useRef<Continuation>(undefined)
  const ignored = React.useRef<{ text: string, items: readonly TermMatch[] }>({ text: '', items: [] })
  const name = 'draft-glossary-' + React.useId().replace(/[^\w-]/g, '')
  React.useEffect(() => {
    if (!native) return
    const editor = anchor.current?.closest('[data-composer-card]')?.querySelector('[data-composer-input]')
    if (!editor) return
    const start = () => setComposing(true), end = () => setComposing(false)
    editor.addEventListener('compositionstart', start)
    editor.addEventListener('compositionend', end)
    return () => {
      editor.removeEventListener('compositionstart', start)
      editor.removeEventListener('compositionend', end)
    }
  }, [native])
  React.useLayoutEffect(() => {
    setScan(undefined)
    const previous = resume.current
    resume.current = undefined
    if (!text) ignored.current = { text: '', items: [] }
    if (!scope || !text || !plain || composing) return
    const scanDraft = () => {
      const editor = native ? anchor.current?.closest('[data-composer-card]')?.querySelector<HTMLElement>('[data-composer-input]') ?? undefined : undefined
      const draft = native ? editor && project(editor, source.state) : { text, revision, leaves: [] }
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
    if (previous || (scan && text.length <= 4096)) { scanDraft(); return }
    const timer = window.setTimeout(scanDraft, 160)
    return () => window.clearTimeout(timer)
  }, [scope, native, text, revision, plain, composing])
  const active = scan && scan.scope === scope && scan.draft.revision === revision && (native || scan.draft.text === text) && plain && !composing
  const hasHighlight = Boolean(native && active)
  const dropHighlightRule = React.useRef<(() => void) | undefined>(undefined)
  React.useLayoutEffect(() => () => {
    dropHighlightRule.current?.()
    dropHighlightRule.current = undefined
  }, [name, registerHighlight])
  React.useLayoutEffect(() => {
    if (hasHighlight && !dropHighlightRule.current) {
      dropHighlightRule.current = registerHighlight?.(name)
    }
  }, [hasHighlight, name, registerHighlight])
  return <>
    {native && <span hidden ref={anchor} />}
    {notice && <Toast key={notice.text} text={notice.text} onDone={() => notify(undefined)}
      actions={notice.undo && [{ label: t('undo'), onClick: () => {
        notify(undefined)
        void notice.undo?.().catch(() => notify({ text: t('error') }))
      } }]} />}
    {active && <Review source={source} t={t} key={`${revision}-${scope.version}`} scan={scan} name={name}
      resume={resume} notify={notify}
      ignore={item => { ignored.current.items = [...ignored.current.items, item] }} />}
  </>
}

function Review({ scan, name, t, source, ignore, resume, notify }: {
  scan: Scan, name: string, t: Translate<Label>, source: Source, ignore(item: TermMatch): void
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
  React.useLayoutEffect(() => editor ? highlight(name, ranges) : undefined, [editor, name, ranges])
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
      if ('state' in source) {
        if (!editor?.isConnected || source.inputActions.captureInsertion().draftRev !== draft.revision
          || project(editor, source.state)?.text !== draft.text) throw new Error('changed')
      } else if (source.read() !== draft.text) throw new Error('changed')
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
        const applied = 'state' in source ? applySelection(source.inputActions, draft, items) : applyTextSelection(source, items)
        if (!applied) throw new Error('changed')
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
    {editor && !open && <Hover editor={editor} ranges={ranges}>{item => <>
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
