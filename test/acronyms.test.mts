import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileTerms, mergeTerms, personalReferences, type Rule } from '@miorin/text-morphisms/glossary'
import { compileDraftIndex } from '../lib/acronyms.js'

const standard = (from: string): Rule => ({ from, to: from })
const term = (from: string, to: string | null): Rule => ({ from, to })

test('compileDraftIndex merges base, curated, projected Wanxiang, and user spaced acronyms with preselect: true', () => {
  const base: Rule[] = [standard('GitHub'), standard('API'), standard('IP地址'), standard('AI模型'), standard('IT行业')]
  const global: Rule[] = [standard('MCP'), standard('vLLM')]
  const workspace: Rule[] = [standard('DSH'), standard('LOG')]
  const effective = mergeTerms(base, global, workspace)
  const index = compileDraftIndex(effective, true)

  const draft = '检查 D S H 的 A P I、M C P、I o T、I P V 6、I P、A I 和 L O G，以及 github。'
  const matches = index(draft)
  assert.deepEqual(
    matches.map(m => [m.from, m.to, m.source, m.preselect, m.muteKey]),
    [
      ['D S H', 'DSH', 'workspace', true, 'd s h'],
      ['A P I', 'API', 'base', true, 'a p i'],
      ['M C P', 'MCP', 'global', true, 'm c p'],
      ['I o T', 'IoT', 'base', true, 'i o t'],
      ['I P V 6', 'IPv6', 'base', true, 'i p v 6'],
      ['I P', 'IP', 'base', true, 'i p'],
      ['A I', 'AI', 'base', true, 'a i'],
      ['L O G', 'LOG', 'workspace', true, 'l o g'],
      ['github', 'GitHub', 'base', true, 'github'],
    ],
  )

  // Excluded projected prefixes like IT never leak from base, and non-acronym names like GitHub never derive spaced forms.
  assert.deepEqual(index('检查 I T 和 G i t H u b'), [])

  // Spaced acronyms stay strictly local and never enter personalReferences for LLM prompts.
  const refs = personalReferences(compileTerms(effective), [])
  assert.deepEqual(refs.match('检查 D S H 和 M C P 和 A P I'), [])
  assert.deepEqual(refs.match('检查 dsh 和 mcp'), [
    { from: 'dsh', to: 'DSH', source: 'workspace' },
    { from: 'mcp', to: 'MCP', source: 'global' },
  ])
})

test('explicit glossary rules take precedence over spaced acronyms and baseEnabled=false keeps only user acronyms', () => {
  const effective = mergeTerms(
    [standard('IP地址')],
    [term('D S H', 'DSH-dev')],
    [standard('ACP')],
  )
  const withBase = compileDraftIndex(effective, true)
  assert.deepEqual(
    withBase('D S H 和 I P 地址和 A C P').map(m => [m.from, m.to, m.preselect]),
    [
      ['D S H', 'DSH-dev', false],
      ['I P', 'IP', true],
      ['A C P', 'ACP', true],
    ],
  )

  const withoutBase = compileDraftIndex(mergeTerms([], [standard('DSH')], [standard('ACP')]), false)
  assert.deepEqual(withoutBase('A P I 和 D S H 和 A C P').map(m => [m.from, m.to]), [
    ['D S H', 'DSH'],
    ['A C P', 'ACP'],
  ])
})

test('muting spaced form leaves unspaced casing intact and retains protective Trie masks for iOS/vLLM', () => {
  const effective = mergeTerms(
    [standard('API'), standard('iOS')],
    [standard('DSH')],
    [term('a p i', null), term('i o s', null), term('d s h', null)],
  )
  const index = compileDraftIndex(effective, true)

  // Muted spaced forms do not match, and i O S never degrades into i OS.
  assert.deepEqual(index('检查 A P I、i O S、D S H'), [])
  // Unspaced casing rules stay intact!
  assert.deepEqual(index('检查 api、ios、dsh').map(m => [m.from, m.to]), [
    ['api', 'API'],
    ['ios', 'iOS'],
    ['dsh', 'DSH'],
  ])

  // Muting the canonical term itself also disables spaced merging with a protective mask.
  const mutedCanonical = compileDraftIndex(mergeTerms([standard('iOS')], [], [term('ios', null)]), true)
  assert.deepEqual(mutedCanonical('检查 i O S 和 ios'), [])
})

test('both steps see only the original text, and explicit matches reserve only their own occurrence', () => {
  const phrase = 'A P I 设置'
  const text = `打开 ${phrase}，查看 A P I。`
  const index = compileDraftIndex(mergeTerms([standard('IP地址')], [], [term(phrase, '接口设置')]), true)
  assert.deepEqual(index(text).map(m => [m.start, m.end, m.to, m.preselect, m.muteKey]), [
    [3, 11, '接口设置', false, 'a p i 设置'], [15, 20, 'API', true, 'a p i'],
  ])
  assert.deepEqual(index('ip 地址').map(m => m.muteKey), ['ip地址'])
  assert.deepEqual(index('打开 A P I。').map(m => m.to), ['API'])
  const alias = compileDraftIndex(mergeTerms([], [], [term('接口', 'A P I')]), true)
  assert.deepEqual(alias('接口').map(m => [m.from, m.to, m.preselect]), [['接口', 'A P I', false]])
})

test('unchanged, muted, target and cyclic phrases protect without generating visible patches', () => {
  const phrase = 'A P I 设置'
  for (const rule of [standard(phrase), term(phrase, null), term('接口', phrase), term(phrase, '接口')]) {
    const global = rule.to === '接口' ? [term('接口', phrase)] : []
    const scan = compileDraftIndex(mergeTerms([], global, [rule]), true)
    assert.deepEqual(scan(`打开 ${phrase}，查看 A P I。`).map(m => [m.start, m.to]), [[15, 'API']])
  }
  assert.deepEqual(compileDraftIndex(mergeTerms([], [], [standard('A P I')]), true)('查看 A P I。'), [])
  const cycle = compileDraftIndex(mergeTerms([], [term('AAA', 'BBB')], [term('BBB', 'AAA')]), false)
  assert.deepEqual(cycle('A A A 和 B B B。'), [])
})
