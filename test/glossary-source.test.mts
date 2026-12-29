import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bundledGlossary, prepareSource } from '../lib/glossary-source.js'
import { mixedName, reviewedAliases } from '../lib/glossary-zh.js'

const initial = bundledGlossary()

test('offline dictionaries combine released names and normalize aliases without guessing common words', () => {
  const { rules, info } = prepareSource(initial)
  assert.deepEqual([info.count, info.speechCount, info.mixedCount], [845, 72, 101])
  const terms = new Map(rules.map(({ from, to }) => [from, to]))
  assert.equal(terms.size, rules.length)
  for (const name of ['GitHub', 'TypeScript', 'MLX', 'Claude Code', 'Qwen', 'DeepSeek', 'VS Code', 'ChatGPT']) {
    assert.equal(terms.get(name.toLowerCase()), name)
  }
  assert.equal(terms.get('vscode'), 'VS Code')
  assert.equal(terms.get('c加加'), 'C++')
  assert.equal(terms.get('给特哈布'), 'GitHub')
  assert.equal(terms.get('单元侧试'), '单元测试')
  assert.equal(terms.get('mac地址'), 'MAC地址')
  assert.equal(terms.get('mac版本'), 'Mac版本')
  for (const key of ['make', 'sync', 'pi', 'ip', 'ai', 'mac', 'go', 'pass', '刀客', '一部', '爱的', 'github仓库']) {
    assert.ok(!terms.has(key), key)
  }
})

test('prepareSource rejects malformed releases and modified reviewed aliases', () => {
  const { software, ai, speech, mixed } = initial
  for (const invalid of [null, [], {}, { software }, { ai },
    { ...initial, software: { ...software, version: '../missing' } },
    { ...initial, software: { ...software, words: { ...software.words, custom: 3 } } },
    { ...initial, ai: { ...ai, titles: [...ai.titles, null] } },
    { ...initial, ai: { ...ai, titles: ai.titles.concat(new Array(1)) } },
    { ...initial, speech: { ...speech, aliases: { ...speech.aliases, 单元侧试: 'SQL' } } },
    { ...initial, mixed: { ...mixed, updatedAt: 'invalid' } }, { ...initial, mixed: null },
  ]) assert.throws(() => prepareSource(invalid), { code: 'update' })
  assert.deepEqual(initial, bundledGlossary())
})

test('reviewedAliases permits only one-character typos of long reviewed Chinese terms and mixedName restricts prefixes', () => {
  const aliases = { ...initial.speech.aliases, 单元测式: '单元测试', 一部电影: 'SQL', 新增词条: '全新词条' }
  const approved = reviewedAliases(aliases, initial.speech.aliases)
  assert.deepEqual(approved, { ...initial.speech.aliases, 单元测式: '单元测试' })
  assert.throws(() => reviewedAliases({ ...aliases, 单元侧试: 'SQL' }, initial.speech.aliases), { code: 'update' })

  assert.equal(mixedName('IP地址'), true)
  assert.equal(mixedName('AI模型'), true)
  assert.equal(mixedName('Go语言'), true)
  assert.equal(mixedName('AI垃圾'), false)
  assert.equal(mixedName('Github仓库'), false)
})
