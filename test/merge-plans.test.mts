import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exampleReferences } from '@miorin/text-morphisms/glossary'
import { mergePlans } from '../lib/merge-plans.js'
import { parseWorkspacePlan } from '../lib/workspace-plans.js'

function source(path: string, scope: 'workspace' | 'global', raw: unknown, legacy = false) {
  return { path, scope, legacy, plan: parseWorkspacePlan(raw) }
}

const rule = (from: string, to: string | null) => ({ from, to })
const correction = (from: string, to: string) => ({ from, to, evidence: 'user', dictation: true })
const pin = (text: string) => ({ text, pinned: true })

test('global plans drop local privileges and only legacy plans keep global masks', () => {
  const base = [rule('git', 'Git')]
  const raw = {
    rules: [rule('git', null), correction('Hub', 'GitHub')],
    selected: ['GitHub'], examples: [pin('检查版本管理设置。')],
  }
  for (const legacy of [false, true]) {
    const global = mergePlans(base, [source('/repo', 'global', raw, legacy)])
    assert.deepEqual(global.rules, [
      legacy ? { from: 'git', to: null, source: 'global' } : { from: 'git', to: 'Git', source: 'base' },
      { from: 'Hub', to: 'GitHub', source: 'global' },
    ])
    assert.deepEqual(global.conflicts, [])
    assert.deepEqual(global.selected, [])
    assert.equal(global.dictationKeys.size, 0)
    assert.deepEqual(global.workspaceExamples, [])
    assert.deepEqual(global.globalExamples, [{ text: '检查版本管理设置。' }])
  }
})

test('matching workspace masks preserve mixed-word protection without reporting a conflict', () => {
  const mask = rule('ip地址', null)
  const merged = mergePlans([rule('IP地址', 'IP地址')], [
    source('/old', 'workspace', { rules: [mask] }, true),
    source('/shared', 'global', { rules: [rule('IP地址', 'Address')] }),
    source('/new', 'workspace', { rules: [mask] }),
  ])
  assert.deepEqual(merged.rules, [{ from: 'ip地址', to: null, source: 'workspace', mixed: true }])
  assert.deepEqual(merged.conflicts, [])
})

test('only conflicts in the winning layer reserve a spelling and report every contributing directory', () => {
  const merged = mergePlans([rule('Tool', 'Base')], [
    source('/g1', 'global', { rules: [rule('Tool', 'Shared'), rule('Name', 'Foo'), rule('VS Code', 'First')] }),
    source('/z', 'workspace', { rules: [rule('Tool', 'Alpha'), rule('Name', 'Local'), rule('Same', 'Same')] }),
    source('/g2', 'global', { rules: [rule('Name', 'Bar'), rule('vs   code', 'Second')] }),
    source('/a', 'workspace', { rules: [rule('Tool', 'Beta'), rule('Same', 'Same')] }),
    source('/g3', 'global', { rules: [rule('VS Code', null)] }),
    source('/b', 'workspace', { rules: [rule('Tool', 'Alpha')] }),
  ])
  assert.deepEqual(merged.rules, [
    { from: 'Tool', to: null, source: 'workspace' },
    { from: 'Name', to: 'Local', source: 'workspace' },
    { from: 'vs   code', to: null, source: 'global' },
    { from: 'Same', to: 'Same', source: 'workspace' },
  ])
  assert.deepEqual(merged.conflicts, [
    { from: 'Tool', paths: ['/z', '/a', '/b'] },
    { from: 'vs   code', paths: ['/g1', '/g2'] },
  ])
})

test('dictation follows surviving workspace corrections and excludes masks, conflicts and cross-layer cycles', () => {
  const merged = mergePlans([], [
    source('/one', 'workspace', {
      rules: [
        correction('Keep Me', 'Keep'), correction('Deny', 'Denied'), correction('Split', 'Left'),
        correction('Start', 'End'), rule('Manual', 'Local'),
      ],
      selected: ['End'],
    }),
    source('/two', 'workspace', { rules: [
      rule('keep   me', 'Keep'), rule('Deny', null), correction('Split', 'Right'), correction('Extra', 'Added'),
    ] }),
    source('/shared', 'global', { rules: [correction('End', 'Start'), correction('Manual', 'Local')] }),
  ])
  assert.deepEqual(merged.dictationKeys, new Set(['keep me', 'extra']))
  assert.deepEqual(merged.selected, [])
  assert.deepEqual(merged.conflicts, [
    { from: 'Deny', paths: ['/one', '/two'] },
    { from: 'Split', paths: ['/one', '/two'] },
  ])
})

test('pending declarations can still mask or conflict with desktop corrections but never grant one', () => {
  const sources = [
    source('/shared', 'global', { rules: [
      correction('Keep', 'Allowed'), correction('Hide', 'Hidden'), correction('Split', 'First'),
      correction('Start', 'End'), rule('Manual', 'View'),
    ] }),
    source('/pending', 'global', { rules: [
      rule('Hide', null), rule('Split', 'Second'), rule('End', 'Start'), correction('Manual', 'View'),
    ] }, true),
  ]
  for (const order of [sources, sources.toReversed()]) {
    assert.deepEqual(mergePlans([], order, 'desktop').dictationKeys, new Set(['keep']))
  }
})

test('the eight vocabulary slots use grant order and normalized keys including allowCollision targets', () => {
  const vocabulary = (path: string, selected: string[]) => source(path, 'workspace', {
    rules: selected.map(word => ({ ...rule(word, word), allowCollision: true })), selected,
  })
  const first = vocabulary('/z', ['Atlas', 'VS Code', 'One', 'Two', 'Three', 'Four'])
  const second = vocabulary('/a', ['atlas', 'vs   code', 'Five', 'Six', 'Seven', 'Eight'])
  const merged = mergePlans([], [first, second])
  assert.deepEqual(merged.selected, [...first.plan.selected, 'Five', 'Six'])
  assert.deepEqual(merged.overflow.selected, ['Seven', 'Eight'])
  assert.deepEqual(mergePlans([], [second, first]).overflow.selected, ['Three', 'Four'])
})

test('workspace examples win normalized duplicates and excess pins stay searchable without changing cached plans', () => {
  const sources = [
    source('/shared', 'global', { rules: [], examples: [pin('Café 示例。'), pin('全局共享样例。')] }),
    source('/z', 'workspace', { rules: [], examples: [pin('Cafe\u0301   示例。'), { text: '本区动态例句。' }] }),
    source('/a', 'workspace', { rules: [], examples: [pin('Café 示例。'), pin('第二条固定句。')] }),
    source('/b', 'workspace', { rules: [], examples: [pin('超额后继续检索。'), { text: '本区动态例句。' }] }),
    source('/legacy', 'global', { rules: [], examples: [pin('超额后继续检索。'), { text: '全局共享样例。' }] }, true),
  ]
  const before = structuredClone(sources)
  const merged = mergePlans([], sources)
  assert.deepEqual(merged.workspaceExamples, [
    pin('Cafe\u0301   示例。'), { text: '本区动态例句。' }, pin('第二条固定句。'), { text: '超额后继续检索。' },
  ])
  assert.deepEqual(merged.globalExamples, [{ text: '全局共享样例。' }])
  assert.deepEqual(merged.overflow.pinned, ['超额后继续检索。'])
  const view = exampleReferences(merged.globalExamples, merged.workspaceExamples, [])
  assert.deepEqual(view.search('超额后继续检索。'), ['超额后继续检索。'])
  assert.deepEqual(sources, before)
})
