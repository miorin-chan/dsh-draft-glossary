import { exampleKey, mergeExamples, PINNED_LIMIT, validExampleText, type EffectiveExample, type Example } from '@miorin/text-morphisms/glossary'
import type { GlossaryCatalog, ManagerRequest } from './glossary-client.js'
import { validateExamples, validateExcludedExamples } from './glossary.js'

type ExampleView = Pick<GlossaryCatalog, 'workspaceId' | 'version' | 'examples' | 'globalExamples' | 'excludedExamples'>
export type ExampleEdit =
  | { kind: 'edit', key?: string, text: string }
  | { kind: 'remove', key: string, text: string }
  | { kind: 'paste', text: string, skipped: ReadonlySet<string> }
export type ExampleChange = ExampleEdit | { kind: 'pin', item: EffectiveExample } | { kind: 'exclude' | 'restore', key: string }

// Removing a local override can bring back a global pin, unless the key is also excluded.
export function exampleRemoval(view: ExampleView, key: string) {
  const restored = view.workspaceId !== null && !view.excludedExamples.includes(key)
    ? view.globalExamples.find(item => exampleKey(item.text) === key) : undefined
  return restored ? { label: 'glossRestore', restored } as const : { label: 'remove' } as const
}

export function exampleGroups(view: ExampleView, query: string) {
  const { workspaceId, examples, globalExamples, excludedExamples } = view
  const effective = workspaceId === null ? mergeExamples(examples, [], [])
    : mergeExamples(globalExamples, examples, excludedExamples)
  const needle = exampleKey(query).toLowerCase()
  const matches = ({ text }: Example) => !needle || exampleKey(text).toLowerCase().includes(needle)
  const pinned = effective.filter(item => item.pinned)
  const global = new Map(globalExamples.map(item => [exampleKey(item.text), item]))
  // Keep old exclusions visible even after the global example is edited or deleted.
  const excluded = excludedExamples.map(key => ({ ...global.get(key) ?? { text: key }, source: 'global' as const }))
  return {
    used: Math.min(pinned.length, PINNED_LIMIT),
    pinned: pinned.map((item, index) => ({ ...item, rank: index + 1 })).filter(matches),
    dynamic: effective.filter(item => !item.pinned && matches(item)),
    excluded: excluded.filter(matches),
  }
}

export function previewExamples(view: ExampleView, edit: Extract<ExampleEdit, { kind: 'paste' }>) {
  const seen = new Set([...view.examples, ...view.globalExamples].map(item => exampleKey(item.text)))
  const fresh: string[] = [], existing: string[] = [], invalid: string[] = []
  const lines = edit.text.split(/\r\n?|\n/)
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    if (!validExampleText(line)) { invalid.push(line); continue }
    const key = exampleKey(line)
    if (seen.has(key)) existing.push(line.trim())
    else fresh.push(line.trim())
    seen.add(key)
  }
  const selected = fresh.filter(text => !edit.skipped.has(exampleKey(text))).map(text => ({ text }))
  return { fresh, existing, invalid, selected }
}

export function exampleRequest(view: ExampleView, change: ExampleChange): Extract<ManagerRequest, { action: 'saveExamples' }> {
  const { workspaceId, version } = view
  let { examples, excludedExamples } = view
  switch (change.kind) {
    case 'edit':
      examples = change.key === undefined ? [...examples, { text: change.text }]
        : examples.map(item => exampleKey(item.text) === change.key ? { ...item, text: change.text } : item)
      break
    case 'remove':
      examples = examples.filter(item => exampleKey(item.text) !== change.key)
      break
    case 'paste':
      examples = [...examples, ...previewExamples(view, change).selected]
      break
    case 'pin': {
      const { text, pinned, source } = change.item
      const next: Example = pinned ? { text } : { text, pinned: true }
      // A workspace changes the pin of an inherited example by shadowing it locally.
      examples = workspaceId !== null && source === 'global' ? [...examples, next]
        : examples.map(item => exampleKey(item.text) === exampleKey(text) ? next : item)
      break
    }
    case 'exclude': excludedExamples = [...excludedExamples, change.key]; break
    case 'restore': excludedExamples = excludedExamples.filter(key => key !== change.key); break
  }
  return { action: 'saveExamples', workspaceId, version,
    examples: validateExamples(examples), excludedExamples: validateExcludedExamples(excludedExamples) }
}
