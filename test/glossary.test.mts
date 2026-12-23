import assert from 'node:assert/strict'
import test from 'node:test'
import { exampleKey } from '@miorin/text-morphisms/glossary'
import { validateExamples, validateExcludedExamples, validateTerms, TERM_LENGTH, TERM_LIMIT, TERM_WORDS } from '../lib/glossary.js'

const standard = (from: string) => ({ from, to: from })

test('literal technical names, aliases and masks survive validation without modifying caller data', () => {
  const rules = [
    ...['C++', 'C#', '.NET', 'Node.js', 'Socket.IO', 'MS-DOS', '1Password', '3DTiles', '302.AI', 'Wi-Fi',
      'DeepSeek Harness', 'Qwen3-ASR', '千问3', '绘画', 'Git', 'npm', 'SSH', 'Python 3.12'].map(standard),
    { from: 'notepad ++', to: 'Notepad++' }, { from: 'nextjs', to: 'Next.js' }, { from: 'VSCode', to: 'VS Code' },
    { from: '绘画作品', to: null }, { from: '  Deep   Seek  ', to: ' DeepSeek\u3000' },
  ]
  const copy = structuredClone(rules)
  const validated = validateTerms(rules)
  assert.deepEqual(rules, copy)
  assert.deepEqual(validated, [...rules.slice(0, -1), { from: 'Deep   Seek', to: 'DeepSeek' }])
  assert.deepEqual(validateTerms([]), [])
})

test('invalid input, nonliteral expressions, controls and command fragments fail on either side', () => {
  for (const rules of [null, 'GitHub', {}, [null], [123], [{}], [{ from: 'GitHub' }], new Array(1)]) {
    assert.throws(() => validateTerms(rules), { code: 'invalid' })
  }
  for (const bad of [undefined, false, 1, {}, /test/, '', '  ', '1234', '\u3000', '\tFoo', 'Foo\n', 'ab\rxy',
    'Foo\0', 'Foo\u2028Bar', 'Foo\u202e', 'X\u200bY', 'X\uFEFF', 'Foo.*', '(foo)', 'foo?', '[abc]', '$1',
    'a|b', 'a=b', '<b>', '/goal', '../src/file', '@org/package', 'https://example.test', 'x && y', 'a; b',
    'git push', 'npm install', 'node server.js', 'python3 something.py', 'sUdO\u3000rm', 'rm -rf', 'curl example.test',
    'a'.repeat(TERM_LENGTH + 1),
    'foo '.repeat(TERM_WORDS + 1)]) {
    for (const rule of [{ from: bad, to: null }, { from: 'Alias', to: bad }]) {
      assert.throws(() => validateTerms([rule]), { code: 'invalid' }, String(bad))
    }
  }
})

test('limits apply per personal layer and accept the maximum length, word count and row count', () => {
  const max = [standard('a'.repeat(TERM_LENGTH)), standard('foo '.repeat(TERM_WORDS).trim())]
  assert.deepEqual(validateTerms(max), max)
  assert.ok(TERM_LIMIT >= 500)
  const rules = Array.from({ length: TERM_LIMIT }, (_, index) => standard('Product' + index))
  assert.deepEqual(validateTerms(rules), rules)
  assert.throws(() => validateTerms([...rules, standard('Excess')]), { code: 'limit' })
})

test('duplicates and alias cycles use normalized keys, case changes and chains remain valid', () => {
  for (const to of [null, 'Studio', 'VS Code']) {
    assert.throws(() => validateTerms([standard('VS Code'), { from: 'vs   CODE', to }]), { code: 'duplicate' })
  }
  const chain = [{ from: 'One', to: 'TWO' }, { from: 'Two', to: 'Three Words' }]
  assert.throws(() => validateTerms([...chain, { from: 'three\u3000words', to: 'one' }]), { code: 'cycle' })
  const rules = [...chain, { from: 'three words', to: 'Three Words' }, standard('绘画')]
  assert.deepEqual(validateTerms(rules), rules)
})

test('example validation preserves sentence spelling, order and dynamic shape, with separate canonical exclusion keys', () => {
  const text = 'Cafe\u0301   API。'
  const items = [{ text: `  ${text}  `, pinned: true }, { text: 'Café api。' }, { text: 'Café API！' }]
  const before = structuredClone(items)
  assert.deepEqual(validateExamples(items), [{ text, pinned: true }, ...items.slice(1)])
  assert.deepEqual(items, before)
  assert.throws(() => validateExamples([...items, { text: 'Café API。' }]), { code: 'duplicate' })
  for (const bad of [null, new Array(1), [true], [{ text, pinned: undefined }], [{ text, score: 0 }]]) {
    assert.throws(() => validateExamples(bad), { code: 'invalid' })
  }
  const max = Array.from({ length: 500 }, (_, i) => ({ text: '🙂'.repeat(93) + String(i).padStart(3, '0') }))
  assert.deepEqual(validateExamples(max), max)
  const keys = max.map(item => item.text)
  assert.deepEqual(validateExcludedExamples(keys), keys)
  assert.throws(() => validateExcludedExamples([...keys, 'one more']), { code: 'exampleLimit' })
  const expanded = exampleKey('\u0958'.repeat(96))
  assert.ok(expanded.length > 96)
  assert.deepEqual(validateExcludedExamples([expanded]), [expanded])
  for (const bad of [null, new Array(1), [true], [text], [' Café API。'], ['Café  API。']]) {
    assert.throws(() => validateExcludedExamples(bad), { code: 'invalid' })
  }
})
