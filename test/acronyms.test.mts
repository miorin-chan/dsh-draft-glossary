import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { compileDraftIndex, resolveGlossaryAcronyms } from '../lib/acronyms.js'
import { mergeTerms, personalReferences, type Rule } from '../lib/glossary.js'
import { registerGlossary } from '../lib/glossary-host.js'

const standard = (from: string): Rule => ({ from, to: from })
const term = (from: string, to: string | null): Rule => ({ from, to })

test('compileDraftIndex merges base, curated, projected Wanxiang, and user spaced acronyms with preselect: true', () => {
  const base: Rule[] = [standard('GitHub'), standard('API'), standard('IP地址'), standard('AI模型'), standard('IT行业')]
  const global: Rule[] = [standard('MCP'), standard('vLLM')]
  const workspace: Rule[] = [standard('DSH'), standard('LOG')]
  const effective = mergeTerms(base, global, workspace)
  const index = compileDraftIndex(effective, true)

  const draft = '检查 D S H 的 A P I、M C P、I o T、I P V 6、I P、A I 和 L O G，以及 github。'
  const matches = index.match(draft)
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
      ['github', 'GitHub', 'base', true, undefined],
    ],
  )

  // Excluded projected prefixes like IT never leak from base, and non-acronym names like GitHub never derive spaced forms.
  assert.deepEqual(index.match('检查 I T 和 G i t H u b'), [])

  // Spaced acronyms stay strictly local and never enter personalReferences for LLM prompts.
  const refs = personalReferences(effective, [])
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
    withBase.match('D S H 和 I P 地址和 A C P').map(m => [m.from, m.to, m.preselect]),
    [
      ['D S H', 'DSH-dev', false],
      ['I P', 'IP', true],
      ['A C P', 'ACP', true],
    ],
  )

  const withoutBase = compileDraftIndex(mergeTerms([], [standard('DSH')], [standard('ACP')]), false)
  assert.deepEqual(withoutBase.match('A P I 和 D S H 和 A C P').map(m => [m.from, m.to]), [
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
  assert.deepEqual(index.match('检查 A P I、i O S、D S H'), [])
  // Unspaced casing rules stay intact!
  assert.deepEqual(index.match('检查 api、ios、dsh').map(m => [m.from, m.to]), [
    ['api', 'API'],
    ['ios', 'iOS'],
    ['dsh', 'DSH'],
  ])

  // Muting the canonical term itself also disables spaced merging with a protective mask.
  const mutedCanonical = compileDraftIndex(mergeTerms([standard('iOS')], [], [term('ios', null)]), true)
  assert.deepEqual(mutedCanonical.match('检查 i O S 和 ios'), [])
})

test('miorin/draft-glossary/acronyms exposes frozen scoped catalogue with identical session security boundaries', async (t: TestContext) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const spaces = [{ id: 'a', title: 'A', path: '/a', sessionIds: ['sa'] }]
  let global = { rev: 'g', enabled: true, rules: [standard('MCP')] }
  const records = new Map<string, unknown>([['a', { rev: 'a', rules: [standard('DSH'), term('i o s', null)] }]])
  ctx.provide('workspaceRegistry', { list: () => spaces, get: (id: string) => spaces.find(s => s.id === id) })
  ctx.provide('sessionPersistence', { stat: async (id: string) => id === 'single' ? { header: { id } } : undefined })
  ctx.provide('storageDomain', {
    async open() {
      return {
        global: { get: () => global, async set(v: unknown) { global = v as typeof global } },
        table: () => ({ get: (k: string) => records.get(k), async put(k: string, v: unknown) { records.set(k, v) } }),
        async close() {},
      }
    },
  })

  const mounted = await ctx.plugin(registerGlossary)
  const catA = await ctx.serial('miorin/draft-glossary/acronyms', 'sa')
  assert.ok(catA)
  assert.ok(Object.isFrozen(catA) && Object.isFrozen(catA.entries) && Object.isFrozen(catA.disabled))
  assert.ok(catA.entries.some(e => e.term === 'DSH' && e.source === 'workspace'))
  assert.ok(catA.entries.some(e => e.term === 'MCP' && e.source === 'global'))
  assert.ok(catA.entries.some(e => e.term === 'API'))
  assert.ok(!catA.entries.some(e => e.term.toLowerCase() === 'ios'))
  assert.ok(catA.disabled.some(d => d.toLowerCase() === 'ios'))

  const catGlobal = await ctx.serial('miorin/draft-glossary/acronyms', 'single')
  assert.ok(catGlobal)
  assert.ok(!catGlobal.entries.some(e => e.term === 'DSH'))
  assert.ok(catGlobal.entries.some(e => e.term === 'MCP' && e.source === 'global'))

  // Standalone editor with explicit workspace vs global, and fail-closed on unknown/mismatched scopes.
  assert.deepEqual(await ctx.serial('miorin/draft-glossary/acronyms', '', undefined, 'a'), catA)
  assert.deepEqual(await ctx.serial('miorin/draft-glossary/acronyms', ''), catGlobal)
  assert.equal(await ctx.serial('miorin/draft-glossary/acronyms', 'unknown'), undefined)
  assert.equal(await ctx.serial('miorin/draft-glossary/acronyms', 'sa', undefined, 'other'), undefined)
  assert.equal(await ctx.serial('miorin/draft-glossary/acronyms', 'sa', AbortSignal.abort()), undefined)

  // Verify resolveGlossaryAcronyms directly drops cyclic acronyms cleanly.
  const cyclic = resolveGlossaryAcronyms(mergeTerms([], [term('AAA', 'BBB')], [term('BBB', 'AAA')]), false)
  assert.equal(cyclic.entries.length, 0)

  await mounted.dispose()
})
