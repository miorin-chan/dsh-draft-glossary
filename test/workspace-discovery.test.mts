import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { openGlossary } from '../lib/glossary-host.js'
import type { WorkspaceDiscoveryView } from '../lib/glossary.js'
import { normalizeWorkspacePath, parseWorkspacePlan } from '../lib/workspace-plans.js'

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writePlan(root: string, plan: unknown) {
  const dir = join(root, '.dsh', 'glossary-extract')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'plan.json')
  writeFileSync(file, JSON.stringify(plan, null, 2), 'utf8')
  return file
}

function makeHostFixture(t: TestContext, workspaces: { id: string; title: string; path: string }[]) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const spaces = workspaces.map(ws => ({
    ...ws,
    defaultEnvironmentId: `env-${ws.id}`,
    sessionIds: [`session-${ws.id}`],
  }))
  ctx.provide('workspaceRegistry', {
    list: () => spaces,
    get: (id: string) => spaces.find(ws => ws.id === id),
    environments: {
      mainDirectory(envId: string) {
        const found = spaces.find(ws => ws.defaultEnvironmentId === envId)
        if (!found) throw new Error(`unknown env: ${envId}`)
        return found.path
      },
    },
  })
  ctx.provide('sessionPersistence', { stat: async () => undefined })
  return ctx
}

test('normalizeWorkspacePath strips plan suffixes and parseWorkspacePlan preserves allowCollision targets and pins', () => {
  const dir = '/tmp/example-project'
  assert.equal(normalizeWorkspacePath(`${dir}/.dsh/glossary-extract/plan.json`), dir)
  assert.equal(normalizeWorkspacePath(`${dir}/.dsh/glossary-extract`), dir)
  assert.equal(normalizeWorkspacePath(`${dir}/.dsh`), dir)
  assert.throws(() => normalizeWorkspacePath('/'), { code: 'invalid' })
  assert.throws(() => normalizeWorkspacePath('   '), { code: 'invalid' })

  const parsed = parseWorkspacePlan({
    rules: [
      { from: 'DSH', to: 'DSH' },
      { from: 'Atlas', to: 'Atlas', allowCollision: true },
      { from: '边记', to: '边记部', evidence: 'user' },
    ],
    selected: ['DSH', 'Atlas'],
    examples: [
      { text: '固定句。', pinned: true },
      { text: '动态句。' },
      { text: '动态句。' },
    ],
  })
  assert.deepEqual(parsed.rules, [
    { from: 'DSH', to: 'DSH' },
    { from: '边记', to: '边记部' },
  ])
  assert.deepEqual(parsed.selected, ['DSH', 'Atlas'])
  assert.deepEqual(parsed.examples, [
    { text: '固定句。', pinned: true },
    { text: '动态句。' },
  ])

  // Unlinked selected word, short Han alias without evidence, and non-true pinned are rejected.
  assert.throws(() => parseWorkspacePlan({ rules: [], selected: ['Missing'] }), { code: 'invalid' })
  assert.throws(() => parseWorkspacePlan({
    rules: [{ from: '编辑部', to: '边记部' }],
  }), { code: 'invalid' })
  assert.throws(() => parseWorkspacePlan({
    rules: [],
    examples: [{ text: '坏固定。', pinned: false }],
  }), { code: 'invalid' })
  assert.throws(() => parseWorkspacePlan({
    rules: [{ from: 'Atlas', to: 'Atlas', allowCollision: true }, { from: 'Atlas', to: 'Other' }],
    selected: ['Atlas'],
  }), { code: 'invalid' })
})

test('dictation requires an explicit user correction and keeps authorization out of review rules', () => {
  const correction = { from: '绘画', to: '会话', evidence: 'user', dictation: true }
  const parsed = parseWorkspacePlan({ rules: [
    correction,
    { from: '发板', to: '发版', evidence: 'user' },
    { from: '绘画课', to: null, dictation: false },
  ] })
  assert.deepEqual([...parsed.dictationKeys], ['绘画'])
  assert.deepEqual(parsed.rules, [
    { from: '绘画', to: '会话' }, { from: '发板', to: '发版' }, { from: '绘画课', to: null },
  ])
  for (const invalid of [
    { dictation: null },
    { dictation: 'true' },
    { evidence: 'candidate' },
    { from: 'alias', evidence: undefined },
    { to: null },
    { to: ' 绘画 ' },
    { to: '绘画', allowCollision: true },
  ]) {
    assert.throws(() => parseWorkspacePlan({ rules: [{ ...correction, ...invalid }] }), { code: 'invalid' })
  }
})

test('listWorkspaces ranks ready registered workspaces first and validatePath rejects missing plans', async t => {
  const dirEmpty = tempDir(t, 'ws-empty-')
  const dirReady = tempDir(t, 'ws-ready-')
  const dirExternal = tempDir(t, 'ws-ext-')
  const dirNoPlan = tempDir(t, 'ws-noplan-')
  const dirMissing = join(dirEmpty, 'gone')

  writePlan(dirReady, {
    rules: [
      { from: 'FVTT', to: 'FVTT' },
      { from: 'Truesight', to: 'Truesight', allowCollision: true },
    ],
    selected: ['FVTT', 'Truesight'],
    examples: [{ text: '在真实视觉里核对确定性对应。', pinned: true }],
  })
  writePlan(dirExternal, {
    rules: [{ from: 'DSH', to: 'DSH' }],
    examples: [{ text: '打开边记部查看当前会话草稿。' }],
  })

  const ctx = makeHostFixture(t, [
    { id: 'empty', title: 'Empty WS', path: dirEmpty },
    { id: 'ready', title: 'Ready WS', path: dirReady },
  ])
  const store = openGlossary(ctx, {
    baseEnabled: true,
    paths: [dirMissing, `${dirExternal}/.dsh/glossary-extract/plan.json`, 'invalid\npath'],
  })
  t.after(() => store.close())

  const view = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
  assert.equal(view.base.count, 845)
  assert.deepEqual(view.added.map(item => [item.path, item.ready, item.ruleCount, item.exampleCount]), [
    [dirMissing, false, 0, 0],
    [dirExternal, true, 1, 1],
  ])
  assert.deepEqual(view.recommended.map(item => [item.title, item.ready, item.ruleCount, item.exampleCount]), [
    ['Ready WS', true, 1, 1],
    ['Empty WS', false, 0, 0],
  ])

  assert.deepEqual(await store.run({ action: 'validatePath', path: `${dirReady}/.dsh` }), { path: dirReady })
  await assert.rejects(store.run({ action: 'validatePath', path: dirNoPlan }), { code: 'missingPlan' })
  await assert.rejects(store.run({ action: 'validatePath', path: '/' }), { code: 'invalid' })
})
