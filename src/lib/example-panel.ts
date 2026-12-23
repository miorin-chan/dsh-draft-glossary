import { createElement as h, Fragment, useId, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { KnobRow, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { EXAMPLE_LENGTH, EXAMPLE_LIMIT, exampleKey, PINNED_LIMIT, type EffectiveExample } from '@miorin/text-morphisms/glossary'
import { candidateStyles, createCandidatePanel, type CandidateProps } from './candidate-panel.js'
import { exampleGroups, exampleRemoval, previewExamples, type ExampleChange, type ExampleEdit } from './example-manager.js'
import type { GlossaryCatalog } from './glossary-client.js'
import type { GlossaryLabel, glossaryText } from './glossary-labels.js'
import type { GlossaryUi } from './glossary-panel.js'

interface ExampleProps {
  t: ReturnType<typeof glossaryText>
  data: GlossaryCatalog
  scopeLabel: string
  query: string
  setQuery(query: string): void
  locked: boolean
  writing: boolean
  feedback: ReactNode
  edit?: ExampleEdit
  begin(value?: ExampleEdit): void
  save(change: ExampleChange): void
  review: CandidateProps['review']
}

export const exampleStyles = `
${candidateStyles}
.draft-glossary-examples .draft-glossary-bar{padding-block:6px}
.draft-glossary-examples h5{margin:12px 0 4px;font-size:13.5px;line-height:20px;font-weight:500}
.draft-glossary-examples h5+div.knobs-preview{margin:0 0 6px}
.draft-glossary-edit textarea{min-width:0;width:100%;box-sizing:border-box;resize:vertical;padding:6px 8px;font:inherit;line-height:20px;color:var(--dsw-alias-label-primary);border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.draft-glossary-edit textarea:focus{border-color:var(--dsw-alias-state-business-primary)}
.draft-glossary-edit textarea:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.draft-glossary-preview{display:grid;min-width:0;gap:8px;white-space:pre-wrap}
.draft-glossary-preview label{min-width:0;align-items:flex-start;font-size:13.5px}
.draft-glossary-preview label>span:last-child{min-width:0}
.draft-glossary-preview small{overflow-wrap:anywhere}
@media (pointer:coarse){.draft-glossary-edit textarea{font-size:16px}}
@container (max-width:520px){.draft-glossary-examples .draft-glossary-search{flex-basis:100%}}
`

type Item = EffectiveExample & { rank?: number }
type SectionProps = Pick<ExampleProps, 't' | 'locked'> & {
  title: string, hint?: string, items: Item[], row(item: Item): ReactNode
}

export function createExamplePanel(ui: GlossaryUi) {
  const { Button, Input, Tag, Modal, Checkbox, isMobileDevice } = ui
  const CandidatePanel = createCandidatePanel(ui)
  function Section({ t, title, hint, items, row, locked }: SectionProps) {
    const [page, setPage] = useState(0)
    const size = 25, last = Math.max(0, Math.ceil(items.length / size) - 1)
    const index = Math.min(page, last), start = index * size
    const visible = items.slice(start, start + size)
    return h(Fragment, null,
      h('h5', null, title), hint && h('div', { className: KNOBS_PREVIEW_CLASS }, hint),
      visible.length > 0 && h('div', { key: index, className: 'draft-glossary-rows', role: 'region', tabIndex: 0,
        'aria-label': title }, visible.map(row)),
      last > 0 && h('div', { className: `draft-glossary-bar ${KNOBS_PREVIEW_CLASS}` },
        h('span', { role: 'status' }, `${start + 1}–${start + visible.length} / ${items.length}`),
        h('div', { className: 'draft-glossary-actions' },
          h(Button, { variant: 'outline', size: 'sm', disabled: locked || !index, onClick: () => setPage(index - 1) }, t('glossPrev')),
          h(Button, { variant: 'outline', size: 'sm', disabled: locked || index === last, onClick: () => setPage(index + 1) }, t('glossNext')))))
  }

  return function ExamplePanel({ t, data, scopeLabel, query, setQuery, locked, writing, feedback, edit, begin, save, review }: ExampleProps) {
    const formId = useId()
    const { pinned, dynamic, excluded, used } = useMemo(() => exampleGroups(data, query), [data, query])
    const filtering = !!query.trim()
    const disclosure = t('exampleDisclosure')
    const invalidHint = t('exampleInvalidHint', { exampleLength: EXAMPLE_LENGTH })
    const button = (key: GlossaryLabel, onClick: () => void, primary = false) => h(Button, {
      variant: primary ? 'primary' : 'outline', size: 'sm', disabled: locked, onClick,
      className: key === 'remove' ? KNOBS_DANGER_CLASS : undefined,
    }, t(key))

    function row(item: Item, blocked = false) {
      const { text, pinned, source, rank } = item
      const key = exampleKey(text)
      const inherited = data.workspaceId !== null && source === 'global'
      const label = t(source === 'global' ? 'glossGlobal' : 'glossWorkspace')
      const full = rank !== undefined && rank > PINNED_LIMIT
      return h(KnobRow, {
        key, title: rank && !full ? `${rank}. ${text}` : text, role: 'group', wrap: 'wide', 'aria-label': `${text} · ${label}`,
        indicator: h(Tag, { tone: inherited ? 'neutral' : 'info' }, label),
        description: full ? t('exampleDisplaced') : undefined,
        control: blocked ? button('glossRestore', () => save({ kind: 'restore', key })) : h(Fragment, null,
          button(pinned ? 'exampleUnpin' : 'examplePin', () => save({ kind: 'pin', item })),
          inherited ? button('glossExclude', () => save({ kind: 'exclude', key })) : h(Fragment, null,
            button('glossEdit', () => begin({ kind: 'edit', key, text })),
            button(exampleRemoval(data, key).label, () => begin({ kind: 'remove', key, text })))),
      })
    }

    function editor(edit: ExampleEdit) {
      const removal = edit.kind === 'remove' ? exampleRemoval(data, edit.key) : undefined
      const restored = removal?.restored
      const preview = edit.kind === 'paste' ? previewExamples(data, edit) : undefined
      const count = preview?.selected.length ?? 0
      const over = !!preview && data.examples.length + count > EXAMPLE_LIMIT
      const disabled = locked || (preview ? !count || over : !edit.text.trim())
      const title = removal?.label ?? (edit.kind === 'paste' ? 'examplePaste' : edit.key ? 'glossEdit' : 'exampleAdd')
      const cancel = () => { if (!writing) begin() }
      const autofocus = { 'data-modal-autofocus': isMobileDevice?.() ? undefined : true }
      return h(Modal, {
        open: true, title: t(title), description: scopeLabel, onClose: cancel, closeLabel: t('cancel'),
        className: 'draft-glossary-edit', contentClassName: 'draft-glossary-body', tone: removal ? 'warning' : undefined,
        footer: h('div', { className: 'draft-glossary-actions' },
          h(Button, { variant: 'outline', ...(removal && { 'data-modal-autofocus': true }), disabled: writing, onClick: cancel }, t('cancel')),
          h(Button, { variant: 'primary', className: removal?.label === 'remove' ? 'draft-glossary-remove' : undefined, type: 'submit', form: formId,
            disabled }, t(removal?.label ?? (preview ? 'exampleImport' : 'glossSave'), { count }))),
      }, h('form', { id: formId, onSubmit: (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        event.stopPropagation()
        if (!disabled) save(edit)
      } }, edit.kind === 'remove' ? restored ? h(Fragment, null,
        h('div', null, `${t('glossGlobal')} · ${t(restored.pinned ? 'examplePinned' : 'exampleDynamic')} · ${restored.text}`),
        h('small', null, t(restored.pinned ? 'examplePinnedHint' : 'exampleDynamicHint')),
        h('small', null, disclosure)) : h('div', null, edit.text) : h(Fragment, null,
        h('label', null, edit.kind === 'paste' ? t('exampleLines') : t('exampleTab'),
          edit.kind === 'paste' ? h('textarea', {
            rows: 4, value: edit.text, spellCheck: false, disabled: writing, ...autofocus,
            onChange: (event: ChangeEvent<HTMLTextAreaElement>) => begin({ ...edit, text: event.currentTarget.value }),
          }) : h(Input, {
            value: edit.text, spellCheck: false, autoComplete: 'off', disabled: writing, ...autofocus,
            onChange: event => begin({ ...edit, text: event.currentTarget.value }),
          })),
        h('small', null, disclosure),
        edit.kind === 'paste' && preview && h(Fragment, null,
          h('div', { role: 'status' }, `${t('exampleNew')} · ${preview.fresh.length}　${t('exampleExisting')} · ${preview.existing.length}　${t('exampleInvalid')} · ${preview.invalid.length}`),
          over && h('div', { role: 'alert', className: 'draft-glossary-feedback' }, t('exampleLimit', { exampleLimit: EXAMPLE_LIMIT })),
          preview.invalid.length > 0 && h('small', null, invalidHint),
          h('div', { className: 'draft-glossary-preview' },
            preview.fresh.map(text => {
              const key = exampleKey(text)
              return h(Checkbox, { key, label: text, checked: !edit.skipped.has(key), disabled: writing,
                onChange: checked => {
                  const skipped = new Set(edit.skipped)
                  if (checked) skipped.delete(key)
                  else skipped.add(key)
                  begin({ ...edit, skipped })
                } })
            }),
            preview.existing.map((text, i) => h('small', { key: i }, `${t('exampleExisting')} · ${text}`)),
            preview.invalid.map((text, i) => h('small', { key: i }, `${t('exampleInvalid')} · ${text}`))))), feedback))
    }

    return h('div', { className: 'draft-glossary-examples' },
      data.workspaceId !== null && h(CandidatePanel, { t, workspaceId: data.workspaceId, scopeLabel, locked, review }),
      h('div', { className: 'draft-glossary-bar' },
        h(Input, { className: 'draft-glossary-search', value: query, 'aria-label': t('exampleSearch'), placeholder: t('exampleSearch'),
          onChange: event => setQuery(event.target.value) }),
        button('examplePaste', () => begin({ kind: 'paste', text: '', skipped: new Set() })),
        button('exampleAdd', () => begin({ kind: 'edit', text: '' }), true)),
      h('div', { className: KNOBS_PREVIEW_CLASS }, disclosure), !edit && feedback,
      (!filtering || pinned.length > 0) && h(Section, { t, key: `p-${query}`, locked, items: pinned, row: item => row(item),
        title: `${t('examplePinned')} · ${filtering ? pinned.length : `${used}/${PINNED_LIMIT}`}`, hint: t('examplePinnedHint') }),
      (!filtering || dynamic.length > 0) && h(Section, { t, key: `d-${query}`, locked, items: dynamic, row: item => row(item),
        title: `${t('exampleDynamic')} · ${dynamic.length}`, hint: t('exampleDynamicHint') }),
      excluded.length > 0 && h(Section, { t, key: `x-${query}`, locked, items: excluded, row: item => row(item, true),
        title: `${t('glossExcluded')} · ${excluded.length}` }),
      !pinned.length && !dynamic.length && !excluded.length && h('div', { role: 'status', className: 'draft-glossary-feedback' },
        t(filtering ? 'exampleNoMatch' : 'exampleEmpty')),
      edit && editor(edit))
  }
}
