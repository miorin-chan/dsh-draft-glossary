import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeTerms } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex } from '../lib/acronyms.js'
import { atom, suggestions } from '../lib/review.js'

const index = compileDraftIndex(mergeTerms([{ from: 'github', to: 'GitHub' }], [{ from: '猫屋', to: 'Cat House' }], []), true)

test('an editor atom splits both local steps and offsets their patches in the original text', () => {
  const text = `🙂A P${atom}I 和 github${atom}查 A P I。`
  const matches = suggestions(index, text)
  assert.deepEqual(matches.map(m => [text.slice(m.start, m.end), m.to, m.muteKey]), [
    ['github', 'GitHub', 'github'], ['A P I', 'API', 'a p i'],
  ])
})

test('protectedRanges skip read-only text references without shifting later matches', () => {
  const text = 'github docs/github.md github'
  const matches = suggestions(index, text, [{ start: 7, end: 21 }])
  assert.deepEqual(matches.map(m => [m.start, m.end, m.to]), [
    [0, 6, 'GitHub'],
    [22, 28, 'GitHub'],
  ])
})
