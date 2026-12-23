import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EXAMPLE_LIMIT } from '@miorin/text-morphisms/glossary'
import { exampleGroups, exampleRemoval, exampleRequest, previewExamples } from '../lib/example-manager.js'
import { readGlossaryResponse } from '../lib/glossary-client.js'

const view = {
  workspaceId: 'work', version: 'v1',
  examples: [{ text: 'Local', pinned: true }, { text: 'Dynamic' }],
  globalExamples: [{ text: 'Café  menu', pinned: true }, { text: 'Other', pinned: true }, { text: 'Use Atlas' }],
  excludedExamples: ['Old text'],
}

test('search preserves pin priority and displaced global pins never enter the dynamic group', () => {
  const result = exampleGroups(view, '')
  assert.equal(result.used, 2)
  assert.deepEqual(result.pinned.map(({ text, source, rank }) => [text, source, rank]), [
    ['Local', 'workspace', 1], ['Café  menu', 'global', 2], ['Other', 'global', 3],
  ])
  assert.deepEqual(result.dynamic.map(item => item.text), ['Dynamic', 'Use Atlas'])
  assert.deepEqual(exampleGroups(view, '  CAFE\u0301 menu  ').pinned, [result.pinned[1]])
  assert.deepEqual(exampleGroups(view, 'other').pinned, [result.pinned[2]])
  assert.deepEqual(exampleGroups(view, 'old').excluded, [{ text: 'Old text', source: 'global' }])
  assert.deepEqual(exampleGroups(view, 'absent'), { used: 2, pinned: [], dynamic: [], excluded: [] })
})

test('editing and unpinning retain position, appending uses only the intended scope and version', () => {
  const global = { ...view, workspaceId: null, globalExamples: [], excludedExamples: [] }
  const renamed = exampleRequest(global, { kind: 'edit', key: 'Local', text: '  Renamed  ' })
  assert.deepEqual(renamed, { action: 'saveExamples', version: 'v1', workspaceId: null, excludedExamples: [],
    examples: [{ text: 'Renamed', pinned: true }, { text: 'Dynamic' }] })
  const next = { ...global, ...renamed, version: 'v2' }
  const [item] = exampleGroups(next, '').pinned
  const unpinned = exampleRequest(next, { kind: 'pin', item })
  assert.equal(unpinned.version, 'v2')
  assert.deepEqual(unpinned.examples, [{ text: 'Renamed' }, { text: 'Dynamic' }])
  const added = exampleRequest(view, { kind: 'edit', text: ' New example ' })
  assert.deepEqual(added, { action: 'saveExamples', workspaceId: 'work', version: 'v1', excludedExamples: ['Old text'],
    examples: [...view.examples, { text: 'New example' }] })
})

test('changing an inherited pin shadows only that example and deleting the override restores the global pin', () => {
  const item = exampleGroups(view, '').pinned[1]
  const unpinned = { ...view, ...exampleRequest(view, { kind: 'pin', item }) }
  assert.deepEqual(unpinned.examples, [...view.examples, { text: 'Café  menu' }])
  const groups = exampleGroups(unpinned, 'Café')
  assert.deepEqual(groups.dynamic, [{ text: 'Café  menu', source: 'workspace' }])
  assert.deepEqual(groups.pinned, [])
  const restored = exampleRequest(unpinned, { kind: 'remove', key: 'Café menu', text: item.text })
  assert.deepEqual(exampleGroups({ ...view, ...restored }, '').pinned[1], item)
  const pinned = exampleRequest(view, { kind: 'pin', item: exampleGroups(view, 'Atlas').dynamic[0] })
  assert.deepEqual(pinned.examples.at(-1), { text: 'Use Atlas', pinned: true })
})

test('removing an override previews the inherited state unless the global key is excluded', () => {
  const item = exampleGroups(view, 'Café').pinned[0]
  const local = { ...view, ...exampleRequest(view, { kind: 'pin', item }) }
  const key = 'Café menu'
  assert.deepEqual(exampleRemoval(local, key), { label: 'glossRestore', restored: { text: 'Café  menu', pinned: true } })
  assert.deepEqual(exampleRemoval({ ...local, excludedExamples: [key] }, key), { label: 'remove' })
  const pinned = { ...view, ...exampleRequest(view, { kind: 'pin', item: exampleGroups(view, 'Atlas').dynamic[0] }) }
  assert.deepEqual(exampleRemoval(pinned, 'Use Atlas'), { label: 'glossRestore', restored: { text: 'Use Atlas' } })
  assert.deepEqual(exampleRemoval(view, 'Local'), { label: 'remove' })
  assert.deepEqual(exampleRemoval({ ...view, workspaceId: null, examples: view.globalExamples, globalExamples: [] }, key), { label: 'remove' })
})

test('exclusion survives local overrides and old keys can be restored individually', () => {
  const key = 'Café menu'
  const excluded = { ...view, ...exampleRequest(view, { kind: 'exclude', key }) }
  assert.deepEqual(excluded.excludedExamples, ['Old text', key])
  assert.equal(exampleGroups(excluded, 'café').excluded[0].text, 'Café  menu')
  assert.deepEqual(exampleGroups(excluded, 'café').pinned, [])
  const local = { ...excluded, ...exampleRequest(excluded, { kind: 'edit', text: key }) }
  assert.equal(exampleGroups(local, 'café').dynamic[0].source, 'workspace')
  const removed = { ...local, ...exampleRequest(local, { kind: 'remove', text: key, key }) }
  assert.deepEqual(exampleGroups(removed, 'café').pinned, [])
  const restored = { ...removed, ...exampleRequest(removed, { kind: 'restore', key }) }
  assert.deepEqual(restored.excludedExamples, ['Old text'])
  assert.equal(exampleGroups(restored, 'café').pinned[0].source, 'global')
  assert.deepEqual(exampleRequest(restored, { kind: 'restore', key: 'Old text' }).excludedExamples, [])
})

test('paste previews whole lines, keeps pin states and adds only selected new keys in input order', () => {
  const edit = { kind: 'paste', text: 'Local\r\nCafe\u0301 menu\n Fresh \nFresh\n\n\tBad\n<|im_end|>\nSkip  this\nlocal\n',
    skipped: new Set(['Skip this']) }
  const original = structuredClone(view)
  const preview = previewExamples(view, edit)
  assert.deepEqual(preview.fresh, ['Fresh', 'Skip  this', 'local'])
  assert.deepEqual(preview.existing, ['Local', 'Cafe\u0301 menu', 'Fresh'])
  assert.deepEqual(preview.invalid, ['', '\tBad', '<|im_end|>'])
  assert.deepEqual(preview.selected, [{ text: 'Fresh' }, { text: 'local' }])
  const saved = exampleRequest(view, edit)
  assert.deepEqual(saved.examples, [...view.examples, ...preview.selected])
  assert.deepEqual(previewExamples({ ...view, ...saved }, edit).selected, [])
  assert.deepEqual(view, original)
})

test('invalid edits, duplicate renames and excess pins or imports leave the loaded catalog intact', () => {
  const original = structuredClone(view)
  assert.throws(() => exampleRequest(view, { kind: 'edit', text: 'Bad\nline' }), { code: 'invalid' })
  assert.throws(() => exampleRequest(view, { kind: 'edit', key: 'Local', text: 'Dynamic' }), { code: 'duplicate' })
  const full = { ...view, examples: [...view.examples, { text: 'Second', pinned: true }] }
  assert.throws(() => exampleRequest(full, { kind: 'pin', item: exampleGroups(full, 'Atlas').dynamic[0] }), { code: 'pinnedLimit' })
  const many = { ...view, examples: Array.from({ length: EXAMPLE_LIMIT - 1 }, (_, i) => ({ text: String(i) })) }
  const paste = { kind: 'paste', text: 'First\nSecond', skipped: new Set() }
  assert.throws(() => exampleRequest(many, paste), { code: 'exampleLimit' })
  assert.equal(exampleRequest(many, { ...paste, skipped: new Set(['First']) }).examples.length, EXAMPLE_LIMIT)
  assert.equal(many.examples.length, EXAMPLE_LIMIT - 1)
  assert.deepEqual(view, original)
})

test('the examples panel receives distinct version, limit and validation errors', async () => {
  for (const code of ['changed', 'pinnedLimit', 'exampleLimit', 'duplicate', 'invalid']) {
    const response = Response.json({ error: code }, { status: code === 'changed' ? 409 : 400 })
    await assert.rejects(readGlossaryResponse('saveExamples', response), { code })
  }
})
