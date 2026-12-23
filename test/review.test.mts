import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeTerms } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex } from '../lib/acronyms.js'
import { applySelection, applyTextSelection, atom, planEdits, rebaseIgnored, suggestions, visibleMatches } from '../lib/review.js'

const index = compileDraftIndex(mergeTerms([{ from: 'github', to: 'GitHub' }], [{ from: '猫屋', to: 'Cat House' }], []), true)

test('an editor atom splits both local steps and offsets their patches in the original text', () => {
  const text = `🙂A P${atom}I 和 github${atom}查 A P I。`
  const matches = suggestions(index, text)
  assert.deepEqual(matches.map(m => [text.slice(m.start, m.end), m.to, m.muteKey]), [
    ['github', 'GitHub', 'github'], ['A P I', 'API', 'a p i'],
  ])
})

test('batch edits use UTF-16 detect coordinates and never copy decorators or newlines into plain text', () => {
  const text = `🙂github 猫屋${atom}github\n猫屋和github`
  const matches = suggestions(index, text)
  assert.deepEqual(matches.map(m => m.preselect), [true, false, true, false, true])
  const selected = matches.filter((_, i) => i !== 3)
  const edits = planEdits(text, selected)
  assert.deepEqual(edits.map(e => e.text), ['GitHub', 'GitHub', 'GitHub Cat House'])
  let value = text, revision = 9
  const editor = {
    captureInsertion: () => ({ start: 0, end: 0, draftRev: revision }),
    insertText(replacement: string, span: { start: number, end: number, draftRev: number }) {
      if (span.draftRev !== revision) return false
      value = value.slice(0, span.start) + replacement + value.slice(span.end)
      revision++
      return true
    },
  }
  assert.equal(applySelection(editor, { text, revision: 8 }, selected), false)
  assert.equal(value, text)
  assert.equal(applySelection(editor, { text, revision }, selected), true)
  assert.equal(value, `🙂GitHub Cat House${atom}GitHub\n猫屋和GitHub`)
  assert.deepEqual(planEdits(text, [...selected, ...selected]), [])
})

test('standalone review commits one guarded batch and discards stale or invalid selections', () => {
  const text = '🙂github 猫屋\n\ngithub'
  const matches = suggestions(index, text)
  const replacements: string[] = []
  let live: string | undefined
  const editor = {
    text, contextId: 'note', workspaceId: null, read: () => live,
    replace(expected: string, next: string) {
      assert.equal(expected, text)
      replacements.push(next)
      return true
    },
  }
  assert.equal(applyTextSelection(editor, matches), false)
  live = text + '!'
  assert.equal(applyTextSelection(editor, matches), false)
  live = text
  assert.equal(applyTextSelection(editor, matches.toReversed()), false)
  assert.equal(applyTextSelection(editor, []), false)
  assert.equal(applyTextSelection({ ...editor, replace: () => false }, matches), false)
  assert.deepEqual(replacements, [])
  assert.equal(applyTextSelection(editor, matches.slice(1)), true)
  assert.deepEqual(replacements, ['🙂github Cat House\n\nGitHub'])
})

test('ignore follows one occurrence through surrounding edits and expires when the word changes', () => {
  const before = 'github 和 github', after = `先检查${before}`
  const ignored = rebaseIgnored(before, after, [suggestions(index, before)[1]])
  assert.deepEqual(visibleMatches(suggestions(index, after), ignored).map(m => m.start), [3])
  assert.deepEqual(rebaseIgnored(after, after.slice(0, -1), ignored), [])
})
