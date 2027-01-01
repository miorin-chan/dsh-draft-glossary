import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { TermMatch } from '@miorin/text-morphisms/glossary'
import type { DraftIndex } from './acronyms.js'

export interface Draft {
  text: string
  revision: number
}

// A decorator occupies one detect unit. Plain text references are protected
// with the same marker repeated to their original UTF-16 length.
export const atom = '\ufffc'

export function suggestions(index: DraftIndex, text: string) {
  const result: TermMatch[] = []
  for (const part of text.matchAll(/[^\ufffc]+/gu)) {
    for (const match of index(part[0])) {
      result.push({ ...match, start: part.index + match.start, end: part.index + match.end })
    }
  }
  return result
}

// Keep a dismissal only when this occurrence survived in an unchanged
// prefix or suffix. Never search for a similar occurrence in the new text.
export function rebaseIgnored(before: string, after: string, ignored: readonly TermMatch[]) {
  if (!ignored.length || before === after) return ignored
  let left = 0, right = 0
  const limit = Math.min(before.length, after.length)
  while (left < limit && before[left] === after[left]) left++
  while (right < limit - left && before.at(-1 - right) === after.at(-1 - right)) right++
  const shift = after.length - before.length
  return ignored.flatMap(item => {
    if (item.end <= left) return [item]
    if (item.start < before.length - right) return []
    return [{ ...item, start: item.start + shift, end: item.end + shift }]
  })
}

export function visibleMatches(matches: TermMatch[], ignored: readonly TermMatch[]) {
  const byStart = new Map(ignored.map(item => [item.start, item]))
  return matches.filter(({ start, from, to, source }) => {
    const skip = byStart.get(start)
    return !skip || skip.from !== from || skip.to !== to || skip.source !== source
  })
}

interface Edit { start: number, end: number, text: string }

export interface TextEditor {
  contextId: string
  workspaceId: string | null
  text: string
  editor(): HTMLElement | null
  onReviewChange?(open: boolean): void
  read(): string | undefined
  replace(expected: string, next: string): boolean
}

// Paste one contiguous run per undo step. A single plain insertion across
// chips would delete them. A literal newline would flatten paragraph breaks.
export function planEdits(text: string, selected: readonly TermMatch[]) {
  const edits: Edit[] = []
  for (const { start, end, from, to } of selected) {
    const last = edits.at(-1)
    if (start < (last?.end ?? 0) || end <= start || end > text.length || text.slice(start, end) !== from
      || /[\r\n\ufffc]/.test(from)) return []
    const gap = last && text.slice(last.end, start)
    if (last && gap !== undefined && !/[\r\n\ufffc]/.test(gap)) {
      last.text += gap + to
      last.end = end
    } else edits.push({ start, end, text: to })
  }
  return edits.reverse()
}

// Plain text editors own the final compare-and-replace, including selection,
// length limits and undo. Submit a whole batch in one call even across lines.
export function applyTextSelection(editor: Pick<TextEditor, 'text' | 'read' | 'replace'>, selected: readonly TermMatch[]) {
  const { text } = editor
  if (editor.read() !== text) return false
  const edits = planEdits(text, selected)
  if (!edits.length) return false
  const parts: string[] = []
  let cursor = 0
  for (const edit of edits.reverse()) {
    parts.push(text.slice(cursor, edit.start), edit.text)
    cursor = edit.end
  }
  parts.push(text.slice(cursor))
  return editor.replace(text, parts.join(''))
}

export function applySelection(actions: Pick<InputActions, 'insertText' | 'captureInsertion'>,
  draft: Draft, selected: readonly TermMatch[]) {
  const edits = planEdits(draft.text, selected)
  let draftRev = draft.revision
  for (const { start, end, text } of edits) {
    if (!actions.insertText(text, { start, end, draftRev })) return false
    // insertText commits synchronously. Right-to-left keeps earlier offsets stable.
    draftRev = actions.captureInsertion().draftRev
  }
  return edits.length > 0
}
