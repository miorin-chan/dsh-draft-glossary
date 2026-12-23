import { createElement as h, Fragment, useEffect, useId, useState } from 'react'
import { KnobRow, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { EXAMPLE_LIMIT } from '@miorin/text-morphisms/glossary'
import type { Candidate, CandidateList, StoredCandidate } from './glossary.js'
import { candidateRequest, type CandidateReview } from './glossary-client.js'
import type { glossaryText } from './glossary-labels.js'
import type { GlossaryUi } from './glossary-panel.js'

export interface CandidateProps {
  t: ReturnType<typeof glossaryText>
  workspaceId: string
  scopeLabel: string
  locked: boolean
  review(body: CandidateReview): Promise<CandidateList>
}

export const candidateStyles = `
.draft-glossary-candidates .draft-glossary-rows{display:grid;gap:4px;padding-block:4px;margin-inline-end:0;margin-bottom:8px}
.draft-glossary-candidate{display:flex;gap:8px;align-items:flex-start;min-width:0;padding-block:2px;font-size:13.5px;line-height:20px;cursor:pointer}
.draft-glossary-candidate input{flex:none;width:16px;height:16px;margin:2px 0;accent-color:var(--dsw-alias-brand-primary)}
.draft-glossary-candidate input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:2px}
.draft-glossary-candidate small{margin-inline-start:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.draft-glossary-candidate>span{white-space:pre-wrap;min-width:0}
.draft-glossary-candidates [data-edited]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent);font-weight:600}
.draft-glossary-candidates [data-restored]{text-decoration:underline double var(--dsw-alias-state-success-primary);text-underline-offset:2px}
.draft-glossary-candidates [data-deletion]::after{content:'⌫';padding-inline:2px}
.draft-glossary-candidates .draft-glossary-bar,.draft-glossary-candidates .draft-glossary-actions{min-width:0;max-width:100%;overflow-wrap:anywhere}
`

// Both signals refer to the sent text. Split at all endpoints so an edit can
// overlap a restoration and a deletion can sit inside either, even at the end.
export function candidateParts({ text, edits, restored }: Candidate) {
  const offsets = [...new Set([0, ...edits.flat(), ...restored.flat(), text.length])].sort((a, b) => a - b)
  function part(start: number, end: number) {
    const marked = (ranges: Candidate['edits']) => ranges.some(([a, b]) =>
      start === end ? a === start && b === end : a <= start && b >= end)
    return { text: text.slice(start, end), edited: marked(edits), restored: marked(restored) }
  }
  return offsets.flatMap((start, index) => {
    const point = part(start, start)
    const parts = point.edited || point.restored ? [point] : []
    if (index + 1 < offsets.length) parts.push(part(start, offsets[index + 1]))
    return parts
  })
}

function failureLabel(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === 'exampleLimit') return 'exampleLimit'
  if (code === 'denied') return 'glossDenied'
  if (code === 'changed') return 'candidateChanged'
  return 'candidateUnavailable'
}

export function createCandidatePanel({ Button, Checkbox, Modal, Switch }: GlossaryUi) {
  return function CandidatePanel({ t, workspaceId, scopeLabel, locked, review }: CandidateProps) {
    const id = useId()
    const [list, setList] = useState<CandidateList>()
    const [open, setOpen] = useState(false)
    const [confirm, setConfirm] = useState(false)
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [read, setRead] = useState(0)
    const [status, setStatus] = useState<'loading' | 'glossSaving' | 'glossSaved' | undefined>('loading')
    const [error, setError] = useState<ReturnType<typeof failureLabel>>()
    const candidates = list?.candidates ?? []
    const count = selected.size
    const busy = status === 'loading' || status === 'glossSaving'
    const disabled = locked || busy || !list || (!!error && error !== 'exampleLimit')

    useEffect(() => {
      const controller = new AbortController()
      setStatus('loading')
      setError(undefined)
      candidateRequest({ action: 'listCandidates', workspaceId }, controller.signal).then(next => {
        if (controller.signal.aborted) return
        setList(next)
        setSelected(new Set())
        setStatus(undefined)
      }, failure => {
        if (controller.signal.aborted) return
        setError(failureLabel(failure))
        setStatus(undefined)
      })
      return () => controller.abort()
    }, [workspaceId, read])

    function select(next: Set<string>) {
      setSelected(next)
      setStatus(undefined)
      setError(undefined)
    }
    async function save(action: 'accept' | 'reject' | boolean) {
      if (disabled || !list || (typeof action !== 'boolean' && !count)) return
      setConfirm(false)
      setStatus('glossSaving')
      setError(undefined)
      try {
        const change = typeof action === 'boolean' ? { enabled: action }
          : action === 'accept' ? { accept: [...selected] } : { reject: [...selected] }
        const next = await review({ action: 'reviewCandidates', workspaceId, version: list.version, ...change })
        setList(next)
        if (typeof action !== 'boolean') setSelected(new Set())
        setStatus('glossSaved')
      } catch (failure) {
        setError(failureLabel(failure))
        setStatus(undefined)
      }
    }

    const reload = h(Button, { size: 'sm', variant: 'outline', disabled: locked || busy,
      onClick: () => setRead(read + 1) }, t('glossReload'))
    const discard = t('candidateDiscard', { count })
    const cancel = { 'data-modal-autofocus': true, onClick: () => setConfirm(false) }
    const title = t('candidateCollect')
    const reviewLabel = t('candidateReview')
    const edited = t('candidateEdited'), restored = t('candidateRestored'), deleted = t('candidateDeleted')

    // A native label permits inline annotations inside the checkbox text.
    function row(item: StoredCandidate) {
      const parts = candidateParts(item).map(part => ({ ...part,
        hint: [part.edited && edited, part.restored && restored, !part.text && deleted].filter(Boolean).join(' · '),
      }))
      const changes = parts.filter(part => part.hint).map(part => `${part.hint} ${part.text}`)
      return h('label', { key: item.id, className: 'draft-glossary-candidate' },
        h('input', { type: 'checkbox', checked: selected.has(item.id), disabled,
          'aria-description': changes.join(' · ') || t('candidateKept'),
          onChange: event => {
            const next = new Set(selected)
            if (event.currentTarget.checked) next.add(item.id)
            else next.delete(item.id)
            select(next)
          } }),
        h('span', null, parts.map((part, index) => part.hint ? h('span', {
          key: index, role: 'mark', title: part.hint, 'data-edited': part.edited || undefined,
          'data-restored': part.restored || undefined, 'data-deletion': !part.text || undefined,
        }, part.text) : part.text), h('small', null, t(item.source === 'raw' ? 'candidateRaw' : 'candidatePolished'))))
    }

    return h('div', { className: 'draft-glossary-candidates' },
      h(KnobRow, {
        title, description: t('candidateHint'), descriptionId: `${id}-hint`, wrap: 'wide',
        onTitleClick: disabled ? undefined : () => void save(!list.enabled),
        control: h(Fragment, null,
          h(Button, { size: 'sm', variant: 'outline', 'aria-controls': id, 'aria-expanded': open,
            disabled: !list || busy, onClick: () => setOpen(!open) },
            open ? t('glossCollapse') : `${reviewLabel} · ${candidates.length}`),
          h(Switch, { label: title, checked: list?.enabled ?? false, disabled, describedBy: `${id}-hint`,
            onChange: enabled => void save(enabled) })),
      }),
      error && h('div', { role: 'alert', className: 'draft-glossary-feedback' },
        t(error, { exampleLimit: EXAMPLE_LIMIT }), reload),
      status && h('div', { role: 'status', className: 'draft-glossary-feedback' },
        busy && h('progress', { 'aria-hidden': true }), t(status)),
      h('div', { id, hidden: !open }, open && h(Fragment, null,
        h('div', { className: `draft-glossary-bar ${KNOBS_PREVIEW_CLASS}` },
          candidates.length ? h('span', null,
            h('span', { 'data-edited': true }, edited), ' · ', h('span', { 'data-restored': true }, restored),
            ` · ⌫ ${deleted} · ${t('candidateKept')}`) : h('span', { role: 'status' }, t('candidateEmpty')),
          !error && reload),
        candidates.length > 0 && h(Fragment, null,
          h('div', { className: KNOBS_PREVIEW_CLASS }, t('candidateSelection')),
          h('div', { className: 'draft-glossary-bar' },
            h(Checkbox, { label: t('candidateAll'), className: 'draft-glossary-select-all', disabled, checked: count === candidates.length,
              indeterminate: count > 0 && count < candidates.length,
              onChange: checked => select(new Set(checked ? candidates.map(item => item.id) : [])) }),
            h('div', { className: 'draft-glossary-actions' },
              h(Button, { size: 'sm', variant: 'outline', className: KNOBS_DANGER_CLASS, disabled: disabled || !count,
                onClick: () => setConfirm(true) }, discard),
              h(Button, { size: 'sm', variant: 'primary', disabled: disabled || !count,
                onClick: () => void save('accept') }, t('exampleImport', { count })))),
          h('div', { className: 'draft-glossary-rows', role: 'region', tabIndex: 0, 'aria-label': reviewLabel },
            candidates.map(row))))),
      confirm && h(Modal, { open: true, tone: 'warning', title: discard, description: scopeLabel,
        className: 'draft-glossary-edit', contentClassName: 'draft-glossary-body', closeLabel: t('cancel'),
        onClose: cancel.onClick,
        footer: h('div', { className: 'draft-glossary-actions' },
          h(Button, { variant: 'outline', ...cancel }, t('cancel')),
          h(Button, { variant: 'primary', className: 'draft-glossary-remove', onClick: () => void save('reject') }, discard)),
      }, candidates.filter(item => selected.has(item.id)).map(item => h('div', { key: item.id }, item.text))))
  }
}
