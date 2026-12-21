import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileTerms, mergeTerms } from '../lib/glossary.js'
import { applySelection, atom, planEdits, rebaseIgnored, suggestions, visibleMatches } from '../lib/review.js'

const index = compileTerms(mergeTerms([{ from: 'github', to: 'GitHub' }], [{ from: '猫屋', to: 'Cat House' }], []))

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

test('ignore follows one occurrence through surrounding edits and expires when the word changes', () => {
  const before = 'github 和 github', after = `先检查${before}`
  const ignored = rebaseIgnored(before, after, [suggestions(index, before)[1]])
  assert.deepEqual(visibleMatches(suggestions(index, after), ignored).map(m => m.start), [3])
  assert.deepEqual(rebaseIgnored(after, after.slice(0, -1), ignored), [])
})
