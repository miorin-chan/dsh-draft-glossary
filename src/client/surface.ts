import type { InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { atom } from '../lib/review.js'
import type { TermMatch } from '@miorin/text-morphisms/glossary'

interface Leaf { node: Text, start: number, end: number }

// DSH 0.3.0-rc.4 publishes clipboard text but accepts detect offsets. Quote
// offsets aren't in InputState. Read only this slot's editor to count atoms
// and obtain browser Ranges. Never touch Lexical's nodes or selection.
export function project(editor: HTMLElement, state: InputState) {
  if (!editor.isContentEditable || editor.hasAttribute('data-composer-composing') || state.phase !== 'plain') return
  const leaves: Leaf[] = []
  let text = '', reference = 0
  const fragments = ['']
  function append(value: string) { fragments[fragments.length - 1] += value }
  function visit(node: Node): boolean {
    if (node instanceof Text) {
      const start = text.length
      text += node.data
      append(node.data)
      leaves.push({ node, start, end: text.length })
      return true
    }
    if (!(node instanceof HTMLElement)) return false
    if (node.matches('[data-composer-chip]')) {
      const ref = state.occurrences[reference++]
      if (!ref || state.draft.slice(ref.offset, ref.offset + ref.length) !== ref.clipboardText) return false
      text += atom
      append(ref.clipboardText)
    } else if (node.matches('[data-composer-quote]')) {
      text += atom
      fragments.push('')
    } else if (node.matches('[data-composer-text-ref]')) {
      const value = node.textContent ?? ''
      text += atom.repeat(value.length)
      append(value)
    } else if (node.tagName === 'BR') {
      // Lexical places a non-document BR at the end of an empty or broken line.
      if (node.nextSibling) { text += '\n'; append('\n') }
    } else if (node.matches('[contenteditable=false],[data-composer-command],[data-lexical-decorator]')) {
      return false
    } else {
      for (const child of node.childNodes) if (!visit(child)) return false
    }
    return true
  }
  for (const block of editor.childNodes) {
    if (block.previousSibling) { text += '\n'; append('\n') }
    if (!visit(block)) return
  }
  if (reference !== state.occurrences.length || !matchesClipboard(fragments, state.draft)) return
  return { text, revision: state.draftRev, leaves }
}

// Only quotes have an unknown clipboard expansion. Match the surrounding
// literal segments in order; never derive an editor offset from quote text.
function matchesClipboard(parts: string[], draft: string) {
  if (parts.length === 1) return parts[0] === draft
  if (!draft.startsWith(parts[0])) return false
  let cursor = parts[0].length
  for (let i = 1; i < parts.length; i++) {
    if (!draft.startsWith('> ', cursor)) return false
    const next = i === parts.length - 1 ? draft.length - parts[i].length : draft.indexOf(parts[i] + '> ', cursor + 2)
    if (next < cursor + 2 || !draft.startsWith(parts[i], next)) return false
    cursor = next + parts[i].length
  }
  return true
}

export function rangesFor(leaves: Leaf[], matches: TermMatch[]) {
  const ranges = new Map<TermMatch, Range>()
  let cursor = 0
  for (const item of matches) {
    while (leaves[cursor]?.end <= item.start) cursor++
    const first = leaves[cursor]
    while (leaves[cursor]?.end < item.end) cursor++
    const last = leaves[cursor]
    if (!first || !last || first.start > item.start || last.start >= item.end) continue
    const range = first.node.ownerDocument.createRange()
    range.setStart(first.node, item.start - first.start)
    range.setEnd(last.node, item.end - last.start)
    if (range.toString() === item.from) ranges.set(item, range)
  }
  return ranges
}

export function highlight(name: string, ranges: Map<TermMatch, Range>) {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return
  const mark = new Highlight()
  for (const range of ranges.values()) mark.add(range)
  CSS.highlights.set(name, mark)
  return () => { CSS.highlights.delete(name) }
}
