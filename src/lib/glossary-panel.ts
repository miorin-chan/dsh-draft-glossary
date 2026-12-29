import * as React from 'react'
import type * as Primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { KnobRow, KnobsPanel, KNOBS_DANGER_CLASS, KNOBS_PREVIEW_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import { cycleKeys, EXAMPLE_LENGTH, EXAMPLE_LIMIT, mutedRule, PINNED_LIMIT, termKey, termMatches, type EffectiveRule, type Rule } from '@miorin/text-morphisms/glossary'
import { exampleRequest, type ExampleChange, type ExampleEdit } from './example-manager.js'
import { createExamplePanel, exampleStyles } from './example-panel.js'
import { createWorkspacePanel, workspaceStyles } from './workspace-panel.js'
import { GLOBAL_VOCABULARY_LIMIT, VOCABULARY_LIMIT, TERM_LENGTH, TERM_LIMIT, TERM_WORDS, validateTerms } from './glossary.js'
import { candidateRequest, glossaryRequest, type CandidateReview, type GlossaryCatalog, type ManagerRequest } from './glossary-client.js'
import type { GlossaryLabel, glossaryText } from './glossary-labels.js'

export type GlossaryUi = Pick<typeof Primitives, 'Button' | 'Modal' | 'Menu' | 'IconChevronDownOutlineRegular' | 'Input' | 'Switch' | 'Tag' | 'SegmentedControl' | 'Checkbox'>
  & Partial<Pick<typeof Primitives, 'isMobileDevice'>>
type PanelProps = { t: ReturnType<typeof glossaryText> }
type Row = ({ own: Rule, parent?: EffectiveRule } | { own?: never, parent: EffectiveRule }) & { inactive?: boolean }
type Edit = { key?: string, from: string, to: string, select?: boolean, remove?: false } | { key: string, remove: true }
type RequestState = { controller: AbortController, writing: boolean }

const styles = `
${exampleStyles}
${workspaceStyles}
.draft-glossary-tabs{align-self:flex-start;max-width:100%;margin:4px 0 10px}
.draft-glossary-edit[role=dialog]{width:min(440px,100%);max-height:100%}
.draft-glossary-body{min-height:0;overflow:auto;overflow-wrap:anywhere}
.draft-glossary .knobs-control,.draft-glossary-bar,.draft-glossary-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.draft-glossary-actions{justify-content:flex-end}
.draft-glossary .knobs-control button:not([role=switch]),.draft-glossary-bar button{max-width:100%;min-height:28px;height:auto;white-space:normal;overflow-wrap:anywhere}
.draft-glossary-edit .draft-glossary-actions button{max-width:100%;min-height:36px;height:auto}
.draft-glossary-bar{padding:10px 0;justify-content:space-between}
.draft-glossary-bar .draft-glossary-search{flex:1 1 150px;min-width:0}
.draft-glossary .draft-glossary-scope{max-width:100%;min-width:0}
.draft-glossary-scope span{max-width:240px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.draft-glossary-option,.draft-glossary-option small{display:block;white-space:normal;overflow-wrap:anywhere}
.draft-glossary-option small{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.draft-glossary-rows,.draft-glossary-vocabulary{max-height:min(40dvh,360px);overflow:auto;overflow-wrap:anywhere;padding:2px 4px;margin:0 -4px}
.draft-glossary-rows:focus-visible,.draft-glossary-vocabulary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.draft-glossary-rows .knobs-title,.draft-glossary-rows .knobs-desc{white-space:pre-wrap}
.draft-glossary-vocabulary .knobs-title,.draft-glossary .knobs-preview{min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}
.draft-glossary-edit form,.draft-glossary-edit form>label{display:grid;min-width:0;gap:6px;font-size:13.5px;line-height:20px}
.draft-glossary-edit form{gap:14px}
.draft-glossary-choice{display:flex;align-items:center;justify-content:space-between;gap:12px}
.draft-glossary-choice span{cursor:pointer}
.draft-glossary-edit label>span:has(input[aria-invalid=true]){border-color:var(--dsw-alias-state-error-primary)}
.draft-glossary-edit input:read-only{color:var(--dsw-alias-label-secondary)}
.draft-glossary-edit small,.draft-glossary-feedback{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.draft-glossary-feedback{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0}
.draft-glossary-feedback[role=alert]{color:var(--dsw-alias-state-error-primary)}
.draft-glossary-feedback progress{width:120px;max-width:100%;accent-color:var(--dsw-alias-brand-primary)}
.draft-glossary-edit .draft-glossary-remove{--dsw-alias-button-primary-fill:var(--dsw-alias-state-error-primary);--dsw-alias-button-primary-hover:color-mix(in srgb,var(--dsw-alias-state-error-primary) 90%,var(--dsw-alias-label-primary))}
`

// Show each input once, with its inherited value beside any local change.
export function glossaryRows({ rules, inherited }: { rules: readonly Rule[], inherited: readonly EffectiveRule[] }) {
  const rows = new Map<string, Row>(rules.map(own => [termKey(own.from), { own }]))
  for (const source of ['global', 'base']) {
    for (const parent of inherited) {
      if (parent.source !== source) continue
      const key = termKey(parent.from)
      rows.set(key, { ...rows.get(key), parent })
    }
  }
  const cycles = cycleKeys(Array.from(rows.values(), row => row.own ? row.own : row.parent))
  for (const key of cycles) {
    const row = rows.get(key)
    if (row) row.inactive = true
  }
  return rows
}

export function glossaryPage(rows: ReadonlyMap<string, Row>, query: string, page: number) {
  const size = 25, needle = termKey(query)
  const all = [...rows]
  const matches = needle ? all.filter(([, { own, parent }]) => termMatches(own, needle) || termMatches(parent, needle)) : all
  const count = matches.length, last = Math.max(0, Math.ceil(count / size) - 1)
  const index = Math.min(page, last), start = index * size
  return { items: matches.slice(start, start + size), index, start, last, count }
}

// Only replace the explicit edit target. Adding a second local key must fail validation.
export function changeGlossaryRule(rules: readonly Rule[], key: string | undefined, entry: Rule | null) {
  // Filling in an alias for the same name must retain its case correction.
  const addingAlias = entry?.to && entry.from.trim() && termKey(entry.from) !== key && rules.some(rule =>
    termKey(rule.from) === key && rule.from === rule.to && rule.to === entry.to?.trim())
  const rest = addingAlias ? rules : rules.filter(rule => termKey(rule.from) !== key)
  if (!entry) return validateTerms(rest)
  return validateTerms([{ ...entry, from: entry.from.trim() || entry.to }, ...rest])
}

export function editSelection(selected: string[], rules: Rule[], spelling: string, select: boolean) {
  const kept = selected.filter(text => rules.some(rule => (rule.to ?? rule.previous) === text))
  if (!select) return kept.filter(text => text !== spelling)
  return kept.includes(spelling) ? kept : [...kept, spelling]
}

export function toggleExclusion(excluded: readonly string[], text: string) {
  const key = termKey(text)
  const rest = excluded.filter(name => termKey(name) !== key)
  return rest.length < excluded.length ? rest : [...rest, text]
}

const errors = {
  vocabularyLimit: 'glossVocabularyLimit',
  exampleLimit: 'exampleLimit', pinnedLimit: 'examplePinnedLimit',
  invalid: 'glossInvalid', duplicate: 'glossDuplicate', limit: 'glossLimit', cycle: 'glossCycle',
  changed: 'glossChanged', denied: 'glossDenied', update: 'glossUpdateFailed', unavailable: 'glossUnavailable',
} as const satisfies Record<string, GlossaryLabel>

function hasErrorCode(error: unknown): error is { code: keyof typeof errors } {
  return typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string' && Object.hasOwn(errors, error.code)
}

export function createGlossaryPanel(ui: GlossaryUi) {
  const { createElement: h, Fragment, useState, useEffect, useMemo, useRef, useId } = React
  const { Button, Modal, Menu, IconChevronDownOutlineRegular, Input, Switch, Tag, SegmentedControl } = ui
  const ExamplePanel = createExamplePanel(ui)
  const WorkspacePanel = createWorkspacePanel(ui)

  return function GlossaryPanel({ t }: PanelProps) {
    const [catalog, setCatalog] = useState<GlossaryCatalog>()
    const [scope, setScope] = useState<string | null>(null)
    const [menu, setMenu] = useState(false)
    const [tab, setTab] = useState<'terms' | 'examples' | 'workspaces'>('terms')
    const [workspacesBusy, setWorkspacesBusy] = useState(false)
    const [exampleEdit, setExampleEdit] = useState<ExampleEdit>()
    const [exampleQuery, setExampleQuery] = useState('')
    const [showVocabulary, setShowVocabulary] = useState(false)
    const [query, setQuery] = useState('')
    const [page, setPage] = useState(0)
    const [edit, setEdit] = useState<Edit>()
    const [pending, setPending] = useState<ManagerRequest['action'] | 'reviewCandidates' | undefined>('list')
    const [error, setError] = useState<keyof typeof errors>()
    const [notice, setNotice] = useState<'glossCurrent' | 'glossUpdated' | 'glossSaved'>()
    const current = useRef<RequestState | undefined>(undefined)
    const formId = useId()
    const tabId = useId()
    const data = catalog?.workspaceId === scope ? catalog : undefined
    const rows = useMemo(() => tab === 'terms' && data ? glossaryRows(data) : undefined, [tab, data])
    const result = useMemo(() => rows && glossaryPage(rows, query, page), [rows, query, page])
    const writing = !!pending && pending !== 'list'
    const reload = error && (!data || ['changed', 'denied', 'unavailable'].includes(error))
    const locked = !!pending || !!reload

    async function request(body: ManagerRequest) {
      // A new scope can supersede a read, never a write. Ignore even late successful reads.
      if (current.current?.writing) return
      current.current?.controller.abort()
      const controller = new AbortController()
      current.current = { controller, writing: body.action !== 'list' }
      if (body.workspaceId !== scope) {
        setExampleEdit(undefined)
        setExampleQuery('')
        setEdit(undefined)
        setQuery('')
      }
      setPending(body.action)
      setScope(body.workspaceId)
      setError(undefined)
      setNotice(undefined)
      try {
        const next = await glossaryRequest(body, controller.signal)
        if (controller.signal.aborted) return
        if (next.workspaceId !== body.workspaceId) throw new Error()
        setCatalog(next)
        setPage(0)
        if (body.action === 'update') {
          const same = data && next.base.name === data.base.name && next.base.updatedAt === data.base.updatedAt
          setNotice(same ? 'glossCurrent' : 'glossUpdated')
        } else if (body.action !== 'list') setNotice('glossSaved')
        // A conflict reload keeps typed text, but requires a fresh confirmation against the new row.
        if (body.action !== 'list' || edit?.remove) setEdit(undefined)
        if (body.action === 'saveExamples' || exampleEdit?.kind === 'remove'
          || exampleEdit?.kind === 'edit' && exampleEdit.key !== undefined) setExampleEdit(undefined)
        if (body.action === 'saveExamples' && exampleEdit && exampleEdit.kind !== 'remove') setExampleQuery('')
        if (body.action === 'save' && edit && !edit.remove) setQuery('')
      } catch (failure) {
        if (!controller.signal.aborted) setError(hasErrorCode(failure) ? failure.code : 'unavailable')
      } finally {
        if (!controller.signal.aborted) {
          current.current = undefined
          setPending(undefined)
        }
      }
    }
    const load = (workspaceId: string | null) => void request({ action: 'list', workspaceId })
    useEffect(() => {
      load(null)
      return () => current.current?.controller.abort()
    }, [])

    // Share the write lock with the scope picker and the example editor. Candidate
    // revisions are independent, so only an import needs a fresh catalog version.
    async function review(body: CandidateReview) {
      if (current.current || locked || scope !== body.workspaceId) throw new Error('unavailable')
      const controller = new AbortController()
      current.current = { controller, writing: true }
      setPending(body.action)
      clearFeedback()
      let next
      try {
        next = await candidateRequest(body, controller.signal)
        controller.signal.throwIfAborted()
      } finally {
        current.current = undefined
        setPending(undefined)
      }
      if ('accept' in body) {
        setExampleQuery('')
        load(scope)
      }
      return next
    }

    function save(key: string | undefined, entry: Rule | null, select?: boolean) {
      if (locked || !data) return
      try {
        const rules = changeGlossaryRule(data.rules, key, entry)
        const selected = select === undefined || !entry?.to ? undefined : editSelection(data.selected, rules, entry.to.trim(), select)
        void request({ action: 'save', workspaceId: scope, version: data.version, rules, selected })
      } catch (failure) {
        setError(hasErrorCode(failure) ? failure.code : 'invalid')
      }
    }
    function saveExamples(change: ExampleChange) {
      if (locked || !data) return
      try {
        void request(exampleRequest(data, change))
      } catch (failure) {
        setError(hasErrorCode(failure) ? failure.code : 'invalid')
      }
    }
    const button = (key: GlossaryLabel, onClick: () => void, options?: React.ComponentProps<typeof Button>) => h(Button, {
      variant: 'outline', size: 'sm', disabled: locked, onClick, ...options,
    }, t(key))
    const clearFeedback = () => {
      setNotice(undefined)
      if (!reload) setError(undefined)
    }
    const begin = (value: Edit | undefined) => { setEdit(value); clearFeedback() }
    const source = (rule: EffectiveRule) => t(rule.source === 'base' ? 'glossBase' : 'glossGlobal')
    function display({ from, to, previous }: Rule) {
      const spelling = to ?? previous
      const text = spelling && spelling !== from ? `${from} → ${spelling}` : from
      return to === null ? `${text} · ${t('glossDisabled')}` : text
    }
    const workspace = catalog?.workspaces.find(item => item.id === scope)
    const scopeName = scope === null ? t('glossGlobal') : workspace?.title || workspace?.path || scope
    const scopeLabel = workspace?.path && workspace.path !== scopeName ? `${scopeName} · ${workspace.path}` : scopeName
    const maximum = scope === null ? GLOBAL_VOCABULARY_LIMIT : VOCABULARY_LIMIT
    const status = pending === 'reviewCandidates' ? undefined : pending === 'update' ? 'glossUpdating'
      : writing ? 'glossSaving' : pending ? 'loading' : notice
    const exampleError = tab === 'examples' && (error === 'invalid' ? 'exampleInvalidHint' : error === 'duplicate' ? 'exampleDuplicate' : undefined)
    const feedback = error ? h('div', { id: `${formId}-error`, role: 'alert', className: 'draft-glossary-feedback' },
      t(exampleError || errors[error], { length: TERM_LENGTH, words: TERM_WORDS, limit: TERM_LIMIT, maximum,
        exampleLength: EXAMPLE_LENGTH, exampleLimit: EXAMPLE_LIMIT, pinnedLimit: PINNED_LIMIT }),
      reload && button('glossReload', () => load(scope), { disabled: false }))
      : status ? h('div', { role: 'status', className: 'draft-glossary-feedback' },
          pending && h('progress', { 'aria-hidden': true }), t(status)) : null

    function scopeRow({ workspaces }: GlossaryCatalog) {
      const items = [{ id: '', label: t('glossGlobal') }, ...workspaces.map(({ id, title, path }) => ({
        id, label: h('span', { className: 'draft-glossary-option' }, title, h('small', null, path)),
      }))]
      return h(KnobRow, {
        title: t('glossScope'), description: workspace?.path ?? t(tab === 'examples' ? 'examplePriority' : 'glossPriority'),
        control: h(Menu, {
          items, open: menu, portal: true, autoFocus: true, align: 'end', selectedId: scope ?? '',
          onClose: () => setMenu(false), onSelect: id => {
            setMenu(false)
            if (id !== (scope ?? '')) load(id || null)
          },
          anchor: h(Button, { size: 'sm', variant: 'outline', disabled: writing, className: 'draft-glossary-scope',
            'aria-label': `${t('glossScope')} · ${scopeLabel}`, 'aria-haspopup': 'menu', 'aria-expanded': menu,
            onClick: () => setMenu(!menu) }, h('span', null, scopeName), h(IconChevronDownOutlineRegular, { size: 12 })),
        }),
      })
    }

    function baseRow({ base, version }: GlossaryCatalog) {
      const change = (enabled: boolean) => void request({ action: 'base', workspaceId: null, version, enabled })
      const details = [base.name, t('glossCount', { count: base.count }),
        base.updatedAt && t('glossDate', { date: base.updatedAt.slice(0, 10) })]
      return h(KnobRow, {
        title: t('glossBase'), description: details.filter(Boolean).join(' · '),
        onTitleClick: locked ? undefined : () => change(!base.enabled),
        control: h(Fragment, null,
          button('glossUpdate', () => void request({ action: 'update', workspaceId: null, version })),
          h(Switch, { label: t('glossBase'), checked: base.enabled, onChange: change, disabled: locked })),
      })
    }

    function vocabularyRows(view: GlossaryCatalog) {
      const { selected, excluded, globalSelected, vocabulary, rules, version } = view
      const saveChoice = (change: { selected: string[] } | { excluded: string[] }) =>
        void request({ action: 'save', workspaceId: scope, version, rules, ...change })
      const blockedKeys = new Set(excluded.map(termKey))
      const currentKeys = new Set(globalSelected.map(termKey))
      const choices = [...selected.map(text => ({ text, inherited: false })),
        ...globalSelected.map(text => ({ text, inherited: true })),
        ...excluded.filter(text => !currentKeys.has(termKey(text))).map(text => ({ text, inherited: true }))]
      return h(Fragment, null,
        h(KnobRow, {
          title: `${t('glossVocabulary')} · ${t(scope === null ? 'glossGlobal' : 'glossWorkspace')} ${selected.length}/${maximum}`,
          description: t('glossVocabularyHint'),
          extraCopy: h('div', { className: KNOBS_PREVIEW_CLASS, 'aria-live': 'polite' },
            h('div', null, `${t('glossEffective')} · ${vocabulary.length}`),
            ['workspace', 'global'].map(source => {
              const names = vocabulary.filter(item => item.source === source).map(item => item.text)
              return names.length ? h('div', { key: source },
                `${t(source === 'global' ? 'glossGlobal' : 'glossWorkspace')} · ${names.join(' · ')}`) : null
            })),
          control: choices.length ? button(showVocabulary ? 'glossCollapse' : 'glossManage',
            () => setShowVocabulary(!showVocabulary), { 'aria-expanded': showVocabulary }) : undefined,
        }),
        showVocabulary && choices.length > 0 && h('div', { className: 'draft-glossary-vocabulary',
          role: 'region', tabIndex: 0, 'aria-label': t('glossVocabulary') }, choices.map(({ text, inherited }) => {
          const source = inherited || scope === null ? 'global' : 'workspace'
          const active = vocabulary.some(item => item.text === text && item.source === source)
          const blocked = inherited && blockedKeys.has(termKey(text))
          const label = t(source === 'global' ? 'glossGlobal' : 'glossWorkspace')
          return h(KnobRow, {
            key: `${source}-${text}`, title: text, role: 'group', 'aria-label': `${text} · ${label}`,
            indicator: h(Tag, { tone: inherited ? 'neutral' : 'info' }, label),
            description: active ? undefined : t(blocked ? 'glossExcluded' : 'glossOmitted'),
            control: inherited ? button(blocked ? 'glossRestore' : 'glossExclude',
              () => saveChoice({ excluded: toggleExclusion(excluded, text) }))
              : button('glossUnselect', () => saveChoice({ selected: selected.filter(name => name !== text) })),
          })
        })))
    }

    function row([key, entry]: [string, Row]) {
      const { own, parent, inactive } = entry
      const rule = own ? own : parent, { from, to } = rule
      const previous = own?.previous
      const modify = () => begin({ key, from: !parent && from === to ? '' : from, to: to ?? parent?.to ?? from })
      const disable = () => { if (data) save(key, mutedRule(data.rules, from)) }
      const label = own ? t(scope === null ? 'glossGlobal' : 'glossWorkspace') : source(parent)
      return h(KnobRow, {
        key, title: display(rule), role: 'group', wrap: 'wide', 'aria-label': `${display(rule)} · ${label}`,
        indicator: h(Tag, { tone: own ? 'info' : 'neutral' }, label),
        description: own && parent ? `${source(parent)} · ${display(parent)}` : undefined,
        feedback: inactive ? { tone: 'alert', text: t('glossInactive') } : undefined,
        control: h(Fragment, null,
          previous !== undefined
            ? button('glossEnable', () => save(key, { from, to: previous }))
            : button(own && to !== null ? 'glossEdit' : 'glossOverride', modify),
          to !== null && button('glossDisable', disable),
          own && button(parent ? 'glossRestore' : 'remove', () => begin({ key, remove: true }),
            { className: parent ? undefined : KNOBS_DANGER_CLASS })),
      })
    }

    function entries({ items, count, start, index, last }: ReturnType<typeof glossaryPage>) {
      return h(Fragment, null,
        h('div', { className: 'draft-glossary-bar' },
          h(Input, { className: 'draft-glossary-search', value: query, 'aria-label': t('glossSearch'), placeholder: t('glossSearch'),
            onChange: event => { setQuery(event.target.value); setPage(0) } }),
          button('glossAdd', () => begin({ from: '', to: '' }), { variant: 'primary' })),
        count > 0 && h('div', { key: `${index}-${query}`, className: 'draft-glossary-rows', role: 'region',
          tabIndex: 0, 'aria-label': t('glossTitle') }, items.map(row)),
        h('div', { className: `draft-glossary-bar ${KNOBS_PREVIEW_CLASS}` },
          h('span', { role: 'status' }, count ? `${start + 1}–${start + items.length} / ${count}`
            : t(query.trim() ? 'glossNoMatch' : 'glossEmpty')),
          last > 0 && h('div', { className: 'draft-glossary-actions' },
            button('glossPrev', () => setPage(index - 1), { disabled: !index }),
            button('glossNext', () => setPage(index + 1), { disabled: index === last }))))
    }

    function editor(edit: Edit) {
      const { own, parent } = (edit.key ? rows?.get(edit.key) : undefined) ?? {}
      const before = own ?? parent
      const overriding = !!parent && !own
      const cancel = () => { if (!writing) begin(undefined) }
      const action = edit.remove ? parent ? 'glossRestore' : 'remove' : 'glossSave'
      const title = edit.remove ? action : !before ? 'glossAdd' : own && own.to !== null ? 'glossEdit' : 'glossOverride'
      const selected = !edit.remove && (edit.select ?? !!data?.selected.includes(edit.to.trim()))
      const choice = `${t('glossVocabulary')} · ${t(scope === null ? 'glossGlobal' : 'glossWorkspace')}`
      const inherited = !edit.remove && data?.globalSelected.some(text => termKey(text) === termKey(edit.to))
      const select = (checked: boolean) => {
        if (locked || edit.remove || !edit.to.trim()) return
        setEdit({ ...edit, select: checked })
        setError(undefined)
      }
      function field(key: 'from' | 'to', label: GlossaryLabel, options: React.InputHTMLAttributes<HTMLInputElement> & {
        'data-modal-autofocus'?: boolean
      }) {
        if (edit.remove) return null
        return h('label', null, t(label), h(Input, {
          value: edit[key], disabled: !!pending, spellCheck: false, autoComplete: 'off', ...options,
          'aria-invalid': error === 'invalid' || error === 'duplicate' && key === (edit.from.trim() ? 'from' : 'to'),
          'aria-describedby': error ? `${formId}-error` : undefined,
          onChange: event => {
            setEdit({ ...edit, [key]: event.target.value, ...(key === 'to' && { select: undefined }) })
            if (!reload) setError(undefined)
          },
        }))
      }
      return h(Modal, {
        open: true, title: t(title), onClose: cancel, closeLabel: t('cancel'), description: scopeLabel,
        className: 'draft-glossary-edit', contentClassName: 'draft-glossary-body', tone: edit.remove ? 'warning' : undefined,
        footer: h('div', { className: 'draft-glossary-actions' },
          h(Button, { variant: 'outline', ...(edit.remove && { 'data-modal-autofocus': true }), disabled: writing, onClick: cancel }, t('cancel')),
          h(Button, { variant: 'primary', className: edit.remove ? 'draft-glossary-remove' : undefined,
            type: 'submit', form: formId, disabled: locked || !edit.remove && !edit.to.trim() }, t(action))),
      },
      h('form', { id: formId, onSubmit: (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        event.stopPropagation()
        if (edit.remove) save(edit.key, null)
        else save(edit.key, { from: edit.from, to: edit.to }, edit.select)
      } },
        before && h('div', null, overriding ? `${source(parent)} · ${display(parent)}` : display(before)),
        edit.remove && parent && h('small', null, `${source(parent)} · ${display(parent)}`),
        !edit.remove && h(Fragment, null,
          field('to', 'glossSpelling', { required: true, 'data-modal-autofocus': ui.isMobileDevice?.() ? undefined : true }),
          field('from', 'glossAlias', { readOnly: !!parent }),
          !parent && h('small', null, t('glossAliasHint')),
          h('div', null,
            h('div', { className: 'draft-glossary-choice' },
              h('span', { onClick: () => select(!selected) }, choice),
              h(Switch, { label: choice, checked: selected, describedBy: `${formId}-disclosure`,
                disabled: locked || !edit.to.trim(), onChange: select })),
            h('small', { id: `${formId}-disclosure` }, t('glossDisclosure')),
            inherited && h('div', null, h('small', null, t('glossInheritance')))))), feedback)
    }

    return h(KnobsPanel, {
      scope: 'draft-glossary', className: 'draft-glossary', heading: t('glossTitle'), styles, after: tab !== 'workspaces' && edit && editor(edit),
    }, catalog && tab !== 'workspaces' && scopeRow(catalog), catalog && h(SegmentedControl<typeof tab>, {
      id: tabId, label: t('glossTitle'), value: tab, className: 'draft-glossary-tabs', disabled: writing || workspacesBusy,
      options: [
        { value: 'terms', label: t('termTab') },
        { value: 'examples', label: t('exampleTab') },
        { value: 'workspaces', label: t('workspaceTab') },
      ],
      onChange: next => { setTab(next); setExampleEdit(undefined); setEdit(undefined); clearFeedback() },
    }), h('div', { role: 'tabpanel', id: `${tabId}-${tab}-panel`, 'aria-labelledby': `${tabId}-${tab}` },
      tab === 'workspaces' ? h(WorkspacePanel, { t, onBusyChange: setWorkspacesBusy })
        : tab === 'examples' && data ? h(ExamplePanel, {
          key: scope, t, data, scopeLabel, locked, writing, feedback, edit: exampleEdit, save: saveExamples, review,
          query: exampleQuery, setQuery: setExampleQuery,
          begin: value => { setExampleEdit(value); clearFeedback() },
        }) : h(Fragment, null, data && scope === null && baseRow(data), data && vocabularyRows(data),
          !edit && feedback, result && entries(result))))
  }
}
