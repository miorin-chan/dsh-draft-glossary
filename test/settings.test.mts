import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mutedRule } from '@miorin/text-morphisms/glossary'
import { readGlossaryResponse } from '../lib/glossary-client.js'
import { glossaryLabels, glossaryText } from '../lib/glossary-labels.js'
import { changeGlossaryRule, editSelection, glossaryPage, glossaryRows, toggleExclusion } from '../lib/glossary-panel.js'

test('eight locales share the same settings labels and placeholders, including regional fallbacks', () => {
  const templates = (labels: Record<string, string>) => Object.fromEntries(
    Object.entries(labels).map(([key, value]) => {
      assert.ok(value.trim(), key)
      return [key, (value.match(/\{\w+\}/g) ?? []).sort()]
    }),
  )
  assert.deepEqual(Object.keys(glossaryLabels).sort(), ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
  for (const [locale, labels] of Object.entries(glossaryLabels)) {
    assert.deepEqual(templates(labels), templates(glossaryLabels.en), locale)
    const t = glossaryText(locale)
    assert.equal(t('glossCount', { count: 0 }), labels.glossCount.replace('{count}', '0'))
    assert.equal(t('glossInvalid', { words: 12, length: 80 }), labels.glossInvalid.replace('{length}', '80').replace('{words}', '12'))
  }
  assert.equal(glossaryText('zh-Hans-CN')('glossAlias'), '别名')
  assert.equal(glossaryText('PT_br')('glossTitle'), glossaryLabels.pt.glossTitle)
  assert.equal(glossaryText('unknown')('glossTitle'), 'Glossary')
})

test('the manager accepts complete catalogs and rejects malformed layers and disabled entries', async () => {
  const version = { workspaceId: null, version: 'v1' }
  const inherited = [{ from: 'ai模型', to: 'AI模型', source: 'base', mixed: true }]
  const view = {
    ...version, rules: [{ from: 'ai模型', to: null, previous: 'AI 模型' }], inherited,
    vocabulary: [], selected: [], globalSelected: [], excluded: [],
    examples: [{ text: 'Use Atlas.', pinned: true }], globalExamples: [], excludedExamples: [],
    workspaces: [{ id: 'w1', title: 'Work', path: '/work' }],
    base: { name: 'Base', enabled: true, count: 1, updatedAt: '2026-01-01T00:00:00Z' },
  }
  for (const action of ['list', 'save', 'saveExamples', 'base', 'update'] as const) {
    assert.deepEqual(await readGlossaryResponse(action, Response.json(view)), view)
  }
  const { examples, globalExamples, excludedExamples, ...terms } = view
  for (const action of ['list', 'save', 'base', 'update'] as const) {
    assert.deepEqual(await readGlossaryResponse(action, Response.json(terms)), {
      ...terms, termsOnly: true, examples: [], globalExamples: [], excludedExamples: [],
    })
  }
  await assert.rejects(readGlossaryResponse('saveExamples', Response.json(terms)), /unavailable/)
  for (const partial of [{ examples }, { globalExamples }, { excludedExamples }]) {
    await assert.rejects(readGlossaryResponse('list', Response.json({ ...terms, ...partial })), /unavailable/)
  }
  for (const invalid of [
    { rules: [{ from: 'ai模型', to: false }] }, { rules: [{ ...view.rules[0], previous: true }] },
    { rules: [{ ...view.rules[0], to: 'AI模型' }] }, { inherited: [{ ...inherited[0], source: 'unknown' }] },
    { workspaces: [{ id: 'w1' }] }, { base: { ...view.base, enabled: 'yes' } },
    { selected: ['one', 'two', 'three'] }, { selected: ['ABC', 'abc'] }, { selected: [null] },
    { excluded: ['Atlas'] }, { globalSelected: ['Atlas'] }, { vocabulary: [{ text: 'Atlas', source: 'base' }] },
    { vocabulary: [{ text: 'Atlas', source: 'global' }] }, { vocabulary: undefined },
    { examples: undefined }, { examples: [{ text: 'Hi', pinned: false }] }, { examples: [{ text: 'Hi', source: 'global' }] },
    { examples: [{ text: 'a b' }, { text: 'a  b' }] }, { excludedExamples: ['Text'] }, { globalExamples: view.examples },
  ]) {
    await assert.rejects(readGlossaryResponse('list', Response.json({ ...view, ...invalid })), /unavailable/)
  }
  const local = { ...view, workspaceId: 'w1', globalSelected: ['Atlas'], vocabulary: [{ text: 'Atlas', source: 'global' }],
    globalExamples: view.examples, excludedExamples: ['Use Atlas.'] }
  assert.deepEqual(await readGlossaryResponse('list', Response.json(local)), local)
  for (const invalid of [{ globalExamples: [{ text: 'two\nlines' }] }, { excludedExamples: ['a  b'] }, { excludedExamples: null }]) {
    await assert.rejects(readGlossaryResponse('saveExamples', Response.json({ ...local, ...invalid })), /unavailable/)
  }
  const resolved = { ...version, rules: inherited, baseEnabled: false }
  assert.deepEqual(await readGlossaryResponse('check', Response.json(version)), version)
  assert.deepEqual(await readGlossaryResponse('resolve', Response.json(resolved)), resolved)
  await assert.rejects(readGlossaryResponse('resolve', Response.json({ ...version, rules: inherited })), /unavailable/)
  await assert.rejects(readGlossaryResponse('check', Response.json({ version: 'v1' })), /unavailable/)
  await assert.rejects(readGlossaryResponse('resolve', Response.json(view)), /unavailable/)
})

test('permission, version conflict and failed updates retain distinct panel errors', async () => {
  await assert.rejects(readGlossaryResponse('list', new Response(null, { status: 403 })), { code: 'denied' })
  await assert.rejects(readGlossaryResponse('save', Response.json({ error: 'changed' }, { status: 409 })), { code: 'changed' })
  await assert.rejects(readGlossaryResponse('update', Response.json({ error: 'update' }, { status: 502 })), { code: 'update' })
  await assert.rejects(readGlossaryResponse('update', new Response(null, { status: 503 })), { code: 'unavailable' })
})

test('disabled personal spellings remain searchable and enabling differs from restoring inheritance', () => {
  const inherited = [{ from: 'git hub', to: 'GitHub', source: 'global' }] as const
  const rules = [{ from: 'Git Hub', to: 'GHE' }]
  const muted = changeGlossaryRule(rules, 'git hub', mutedRule(rules, 'git hub'))
  assert.deepEqual(muted, [{ from: 'Git Hub', to: null, previous: 'GHE' }])
  const rows = glossaryRows({ rules: muted, inherited })
  for (const query of ['git　hub', 'github', 'ghe']) {
    assert.deepEqual(glossaryPage(rows, query, 0).items, [['git hub', { own: muted[0], parent: inherited[0] }]])
  }
  const { from, previous } = muted[0]
  assert.deepEqual(changeGlossaryRule(muted, 'git hub', { from, to: previous }), rules)
  assert.deepEqual(changeGlossaryRule(muted, 'git hub', null), [])
  const mask = changeGlossaryRule([], 'git hub', mutedRule([], 'git hub'))
  assert.deepEqual(mask, [{ from: 'git hub', to: null }])
  const restored = changeGlossaryRule(mask, 'git hub', null)
  assert.deepEqual(glossaryRows({ rules: restored, inherited }).get('git hub'), { parent: inherited[0] })
})

test('personal rows precede global and base rows and flag cross-layer cycles', () => {
  const inherited = [{ from: 'ai模型', to: 'AI模型', source: 'base' }, { from: '甲', to: '乙', source: 'global' }] as const
  const rows = glossaryRows({ rules: [{ from: '乙', to: '甲' }], inherited })
  assert.deepEqual([...rows.keys()], ['乙', '甲', 'ai模型'])
  assert.ok(rows.get('甲')?.inactive && rows.get('乙')?.inactive)
  assert.deepEqual(glossaryRows({ rules: [], inherited }).get('甲'), { parent: inherited[1] })
  assert.equal(glossaryPage(rows, 'AI 模型', 0).items[0][1].parent?.to, 'AI模型')
})

test('blank aliases match the spelling while edits and deletes affect only the selected entry', () => {
  const added = changeGlossaryRule([], undefined, { from: '  ', to: ' GitHub ' })
  assert.deepEqual(added, [{ from: 'GitHub', to: 'GitHub' }])
  const both = changeGlossaryRule(added, undefined, { from: 'Git Hub', to: 'GitHub' })
  const edited = changeGlossaryRule(both, 'git hub', { from: '吉特哈布', to: 'GitHub' })
  assert.deepEqual(edited, [{ from: '吉特哈布', to: 'GitHub' }, ...added])
  assert.deepEqual(changeGlossaryRule(edited, '吉特哈布', null), added)
})

test('adding an alias to a standard spelling preserves case correction and selection until explicitly cleared', () => {
  const original = changeGlossaryRule([], undefined, { from: '', to: 'Atlas' })
  const selected = editSelection([], original, 'Atlas', true)
  const both = changeGlossaryRule(original, 'atlas', { from: '阿特拉斯', to: ' Atlas ' })
  assert.deepEqual(both, [{ from: '阿特拉斯', to: 'Atlas' }, ...original])
  assert.deepEqual(editSelection(selected, both, 'Atlas', true), ['Atlas'])
  assert.deepEqual(editSelection(selected, both, 'Atlas', false), [])
  assert.deepEqual(editSelection(selected, [{ from: 'New', to: 'New' }], 'New', false), [])
  assert.deepEqual(selected, ['Atlas'])
})

test('toggling one global exclusion never drops an earlier choice while the global list changes', () => {
  const excluded = ['Gone', 'ios']
  const next = toggleExclusion(excluded, 'Atlas')
  assert.deepEqual(next, ['Gone', 'ios', 'Atlas'])
  assert.deepEqual(toggleExclusion(next, 'iOS'), ['Gone', 'Atlas'])
  assert.deepEqual(excluded, ['Gone', 'ios'])
})

test('duplicate, cyclic and invalid edits preserve the loaded personal layer', () => {
  const rules = [{ from: 'Git Hub', to: 'GitHub' }, { from: 'VS Code', to: 'VS Code' }]
  const original = structuredClone(rules)
  assert.throws(() => changeGlossaryRule(rules, undefined, { from: '', to: 'vs CODE' }), { code: 'duplicate' })
  assert.throws(() => changeGlossaryRule(rules, 'git hub', { from: 'VS　Code', to: 'VS' }), { code: 'duplicate' })
  assert.throws(() => changeGlossaryRule(rules, undefined, { from: 'GitHub', to: 'Git Hub' }), { code: 'cycle' })
  assert.throws(() => changeGlossaryRule(rules, 'vs code', { from: 'VS', to: ' ' }), { code: 'invalid' })
  assert.throws(() => changeGlossaryRule(rules, undefined, { from: 'VS', to: 'Code', previous: 'VS' }), { code: 'invalid' })
  assert.deepEqual(rules, original)
})

test('search filters the whole catalog before clamping to the last available page', () => {
  const inherited = Array.from({ length: 101 }, (_, i) => ({ from: `Tool ${i}`, to: `Product${i}`, source: 'base' as const }))
  const rows = glossaryRows({ rules: [{ from: 'Tool 99', to: 'Custom' }], inherited })
  assert.equal(glossaryPage(rows, '', 0).items.length, 25)
  const last = glossaryPage(rows, 'TOOL', 99)
  assert.deepEqual([last.count, last.index, last.start, last.items.length], [101, 4, 100, 1])
  for (const query of ['  tool   99 ', 'product99', 'CUSTOM']) {
    const result = glossaryPage(rows, query, 4)
    assert.deepEqual([result.count, result.index, result.items[0][0]], [1, 0, 'tool 99'])
  }
  assert.deepEqual(glossaryPage(rows, 'no match', 2).items, [])
})
