import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import {
  glossaryRoute, openGlossary, registerGlossary, type GlossaryRequest, type GlossaryViews, type ResolvedGlossary,
} from '../lib/glossary-host.js'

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

function makeFixture(
  t: TestContext,
  workspaces: { id: string; title: string; path: string; sessionIds: string[] }[],
  knownSessions: string[] = [],
) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('workspaceRegistry', {
    list: () => workspaces.map(ws => ({ ...ws, defaultEnvironmentId: `env-${ws.id}` })),
    get: (id: string) => {
      const found = workspaces.find(ws => ws.id === id)
      return found ? { ...found, defaultEnvironmentId: `env-${found.id}` } : undefined
    },
    environments: {
      mainDirectory(envId: string) {
        const found = workspaces.find(ws => `env-${ws.id}` === envId)
        if (!found) throw new Error(`unknown env: ${envId}`)
        return found.path
      },
    },
  })
  ctx.provide('sessionPersistence', {
    stat: async (id: string) => (knownSessions.includes(id) ? { id } : undefined),
  })
  return ctx
}

test('enabled paths apply globally, current workspace overrides and enables selected/pinned, un-added workspaces are ignored', async t => {
  const dirA = tempDir(t, 'host-a-')
  const dirB = tempDir(t, 'host-b-')
  const dirC = tempDir(t, 'host-c-')
  const dirUnlisted = tempDir(t, 'host-unlisted-')

  const planA = writePlan(dirA, {
    rules: [
      { from: 'DSH', to: 'DSH' },
      { from: 'Atlas', to: 'Atlas', allowCollision: true },
      { from: 'Conflict', to: 'Alpha' },
      { from: 'SharedConflict', to: 'FromA' },
      { from: 'SameTool', to: 'SameTool' },
    ],
    selected: ['DSH', 'Atlas'],
    examples: [
      { text: '工作区固定句甲。', pinned: true },
      { text: '工作区动态句甲，用于测试检索效果。' },
    ],
  })
  writePlan(dirB, {
    rules: [
      { from: 'FVTT', to: 'FVTT' },
      { from: 'Conflict', to: 'Beta' },
      { from: 'SharedConflict', to: 'FromB' },
      { from: 'SameTool', to: 'SameTool' },
    ],
    selected: ['FVTT'],
    examples: [
      { text: '来自乙的固定句。', pinned: true },
      { text: '在浏览器里检查截图对比结果。' },
    ],
  })
  writePlan(dirC, {
    rules: [
      { from: 'SharedConflict', to: 'FromC' },
      { from: 'SameTool', to: 'SameTool' },
    ],
    examples: [{ text: '来自丙的动态句。' }],
  })
  writePlan(dirUnlisted, {
    rules: [{ from: 'Secret', to: 'Secret' }],
    selected: ['Secret'],
    examples: [{ text: '不应读取的秘密固定句。', pinned: true }],
  })

  let baseEnabled = true
  let paths = [dirA, dirB, dirC]
  const ctx = makeFixture(t, [
    { id: 'a', title: 'A', path: dirA, sessionIds: ['s-a'] },
    { id: 'b', title: 'B', path: dirB, sessionIds: ['s-b'] },
    { id: 'u', title: 'Unlisted', path: dirUnlisted, sessionIds: ['s-u'] },
  ], ['s-global'])

  const store = openGlossary(ctx, {
    baseEnabled: { get: () => baseEnabled },
    paths: { get: () => paths },
  })
  t.after(() => store.close())

  // Session in enabled workspace A:
  // - Base rules included, A overrides Conflict and SharedConflict
  // - B's FVTT and SameTool apply globally, Secret from unlisted is never read
  // - A's Atlas (allowCollision) is NOT an auto-casing rule, yet IS in vocabulary
  // - A's pinned example is pinned; B's pinned example becomes dynamic only
  const viewA = await store.resolve({
    sessionId: 's-a', workspaceId: 'a', acronyms: true, references: true, examples: true,
  }, t.signal)
  assert.ok(viewA.acronyms!.entries.some(e => e.term === 'DSH'))
  assert.ok(viewA.acronyms!.entries.some(e => e.term === 'FVTT'))
  assert.ok(!viewA.acronyms!.entries.some(e => e.term === 'Secret'))
  assert.deepEqual(viewA.references!.vocabulary, [
    { text: 'DSH', source: 'workspace' },
    { text: 'Atlas', source: 'workspace' },
  ])
  assert.deepEqual(
    viewA.references!.match('atlas Conflict SharedConflict SameTool Secret'),
    [
      { from: 'Conflict', to: 'Alpha', source: 'workspace' },
      { from: 'SharedConflict', to: 'FromA', source: 'workspace' },
    ],
  )
  assert.deepEqual(viewA.examples!.pinned, ['工作区固定句甲。'])
  assert.deepEqual(viewA.examples!.search('来自乙的固定句。'), ['来自乙的固定句。'])
  assert.deepEqual(viewA.examples!.search('不应读取的秘密固定句。'), [])

  // Session in unlisted workspace U:
  // - Still receives global active rules and dynamic examples from A/B/C
  // - Conflicting rules across non-current A/B/C neutralize to null
  // - Identical SameTool survives
  // - No unconditional vocabulary or pinned examples
  const viewU = await store.resolve({
    sessionId: 's-u', workspaceId: 'u', acronyms: true, references: true, examples: true,
  }, t.signal)
  assert.deepEqual(viewU.references!.vocabulary, [])
  assert.deepEqual(viewU.examples!.pinned, [])
  assert.deepEqual(viewU.references!.match('Conflict SharedConflict sametool Secret'), [
    { from: 'sametool', to: 'SameTool', source: 'global' },
  ])
  assert.deepEqual(viewU.examples!.search('工作区固定句甲。'), ['工作区固定句甲。'])
  assert.deepEqual(viewU.examples!.search('不应读取的秘密固定句。'), [])

  // Standalone global session (sessionId: ''): identical neutral global semantics.
  const viewGlobal = await store.resolve({
    sessionId: '', acronyms: true, references: true, examples: true,
  }, t.signal)
  assert.deepEqual(viewGlobal.references!.vocabulary, [])
  assert.deepEqual(viewGlobal.examples!.pinned, [])
  assert.ok(viewGlobal.acronyms!.entries.some(e => e.term === 'DSH'))
  assert.ok(viewGlobal.acronyms!.entries.some(e => e.term === 'FVTT'))

  // Disabling baseEnabled omits base rules & public acronyms immediately.
  baseEnabled = false
  const resolvedNoBase = await store.run({ action: 'resolve', sessionId: 's-global' }) as ResolvedGlossary
  assert.equal(resolvedNoBase.baseEnabled, false)
  assert.ok(!resolvedNoBase.rules.some(rule => rule.source === 'base'))
  const noBaseView = await store.resolve({ sessionId: 's-global', acronyms: true, references: false }, t.signal)
  assert.ok(!noBaseView.acronyms!.entries.some(e => e.term === 'API'))
  baseEnabled = true

  // Modifying plan.json updates version and invalidates `check`.
  const beforeCheck = await store.run({ action: 'resolve', sessionId: 's-a' }) as ResolvedGlossary
  assert.deepEqual(
    await store.run({ action: 'check', sessionId: 's-a', workspaceId: 'a', version: beforeCheck.version }),
    { workspaceId: 'a', version: beforeCheck.version },
  )
  writePlan(dirA, {
    rules: [{ from: 'DSH', to: 'DSH' }, { from: 'HotTerm', to: 'HotTerm' }],
    selected: ['DSH', 'HotTerm'],
    examples: [{ text: '热更新后的新固定句。', pinned: true }],
  })
  const future = new Date(Date.now() + 5000)
  utimesSync(planA, future, future)
  await assert.rejects(
    store.run({ action: 'check', sessionId: 's-a', workspaceId: 'a', version: beforeCheck.version }),
    { code: 'changed' },
  )
  const afterHot = await store.resolve({ sessionId: 's-a', acronyms: false, references: true, examples: true }, t.signal)
  assert.deepEqual(afterHot.references!.vocabulary, [
    { text: 'DSH', source: 'workspace' },
    { text: 'HotTerm', source: 'workspace' },
  ])
  assert.deepEqual(afterHot.examples!.pinned, ['热更新后的新固定句。'])

  // Removing dirA from paths stops reading it immediately.
  paths = [dirB]
  const onlyB = await store.resolve({ sessionId: 's-a', acronyms: true, references: true, examples: true }, t.signal)
  assert.ok(!onlyB.acronyms!.entries.some(e => e.term === 'HotTerm'))
  assert.deepEqual(onlyB.references!.vocabulary, [])
  assert.deepEqual(onlyB.examples!.pinned, [])
})

test('dictation returns each authorized workspace hit after full glossary matching', async t => {
  const dirA = tempDir(t, 'dictation-a-')
  const dirB = tempDir(t, 'dictation-b-')
  const authorized = { evidence: 'user', dictation: true }
  writePlan(dirA, { rules: [
    { from: '绘画', to: '会话', ...authorized },
    { from: '绘画课', to: null },
    { from: '发板', to: '发版', evidence: 'user' },
    { from: '环甲', to: '环乙', ...authorized },
    { from: 'IP地址', to: '地址', ...authorized },
  ] })
  writePlan(dirB, { rules: [
    { from: '发板', to: '发版', ...authorized },
    { from: '绘画软件', to: '画图软件' },
    { from: '环乙', to: '环甲', ...authorized },
  ] })
  const ctx = makeFixture(t, [
    { id: 'a', title: 'A', path: dirA, sessionIds: ['s-a'] },
    { id: 'b', title: 'B', path: dirB, sessionIds: ['s-b'] },
  ])
  let paths = [dirA, dirB]
  const store = openGlossary(ctx, { paths: { get: () => paths } })
  t.after(() => store.close())
  const req = { sessionId: 's-a', acronyms: false, references: false }
  assert.deepEqual(await store.resolve(req, t.signal), {})
  const views = await store.resolve({ ...req, dictation: true }, t.signal)
  assert.deepEqual(Object.keys(views), ['dictation'])
  assert.deepEqual(views.dictation!('🎨绘画、绘画。绘画课，绘画软件，发板，环甲，IP 地址，`绘画`，github'), [
    { start: 2, end: 4, from: '绘画', to: '会话' },
    { start: 5, end: 7, from: '绘画', to: '会话' },
  ])
  const other = await store.resolve({ ...req, sessionId: 's-b', dictation: true, references: true }, t.signal)
  assert.deepEqual(other.dictation!('绘画、发板'), [{ start: 3, end: 5, from: '发板', to: '发版' }])
  assert.deepEqual(other.references!.match('绘画'), [{ from: '绘画', to: '会话', source: 'global' }])
  const global = await store.resolve({ ...req, sessionId: '', dictation: true }, t.signal)
  assert.deepEqual(global.dictation!('绘画、发板'), [])
  paths = [dirB]
  const removed = await store.resolve({ ...req, dictation: true }, t.signal)
  assert.deepEqual(removed.dictation!('绘画、发板'), [])
})

test('session membership checks reject unknown sessions and mismatched workspaces, and route handles HTTP codes', async t => {
  const dirA = tempDir(t, 'route-a-')
  writePlan(dirA, { rules: [{ from: 'DSH', to: 'DSH' }], examples: [] })
  const ctx = makeFixture(t, [
    { id: 'a', title: 'A', path: dirA, sessionIds: ['s-a'] },
  ], ['s-global'])
  const store = openGlossary(ctx, { baseEnabled: true, paths: [dirA] })
  t.after(() => store.close())

  await assert.rejects(store.resolve({ sessionId: 'unknown', acronyms: true, references: false }, t.signal), { code: 'unavailable' })
  await assert.rejects(store.resolve({ sessionId: 's-a', workspaceId: 'other', acronyms: true, references: false }, t.signal), { code: 'changed' })
  await assert.rejects(store.resolve({ sessionId: '', workspaceId: 'missing', acronyms: true, references: false }, t.signal), { code: 'changed' })

  const route = glossaryRoute(store)
  const post = (body: string, contentType = 'application/json') => route.fetch(new Request('http://local/api/draft-glossary', {
    method: 'POST', headers: { 'Content-Type': contentType }, body,
  }))
  assert.equal((await post('{}', 'text/plain')).status, 415)
  assert.equal((await post('{')).status, 400)
  assert.equal((await post(JSON.stringify({ action: 'save' }))).status, 400)
  assert.equal((await post(JSON.stringify({ action: 'inspectDirectory', path: dirA }))).status, 200)
  assert.equal((await post(JSON.stringify({ action: 'inspectDirectory', path: null }))).status, 400)
  assert.equal((await post(JSON.stringify({ action: 'check', sessionId: 's-a', workspaceId: 'a', version: 'stale' }))).status, 409)
})

test('registerGlossary exposes miorin/glossary/resolve only while active and disables auto settings form', async t => {
  const dirA = tempDir(t, 'reg-a-')
  writePlan(dirA, { rules: [
    { from: 'DSH', to: 'DSH' },
    { from: '发板', to: '发版', evidence: 'user', dictation: true },
  ] })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  let autoConfigured: unknown
  ctx.provide('settings', {
    describe: () => [],
    configure(opts: unknown) {
      autoConfigured = opts
      return () => {}
    },
  })
  const mounted = ctx.plugin({ apply: registerGlossary }, { baseEnabled: true, paths: [dirA] })
  await mounted
  assert.deepEqual(autoConfigured, { auto: false })

  const req: GlossaryRequest = { sessionId: 's-a', acronyms: true, references: false, dictation: true }
  await assert.rejects(ctx.serial('miorin/glossary/resolve', req, t.signal), { code: 'unavailable' })

  ctx.provide('workspaceRegistry', {
    list: () => [{ id: 'a', title: 'A', defaultEnvironmentId: 'env-a', sessionIds: ['s-a'] }],
    get: (id: string) => (id === 'a' ? { id: 'a', title: 'A', defaultEnvironmentId: 'env-a', sessionIds: ['s-a'] } : undefined),
    environments: { mainDirectory: () => dirA },
  })
  ctx.provide('sessionPersistence', { stat: async () => undefined })
  await new Promise(resolve => setImmediate(resolve))

  const views = await ctx.serial('miorin/glossary/resolve', req, t.signal) as GlossaryViews | undefined
  assert.ok(views?.acronyms?.entries.some(e => e.term === 'DSH'))
  assert.deepEqual(views.dictation?.('发板'), [{ start: 0, end: 2, from: '发板', to: '发版' }])

  await mounted.dispose()
  assert.equal(await ctx.serial('miorin/glossary/resolve', req, t.signal), undefined)
})
