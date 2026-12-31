import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../index.js'
import { openGlossary } from '../lib/glossary-host.js'
import type { DirectoryInfo, ScopePreview, Sharing, WorkspaceDiscoveryView } from '../lib/sharing.js'
import { normalizeWorkspacePath, parseWorkspacePlan } from '../lib/workspace-plans.js'

function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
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

function makeHostFixture(t: TestContext, workspaces: { id: string; title: string; path: string; extra?: string[] }[]) {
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
      get(envId: string) {
        const found = spaces.find(ws => ws.defaultEnvironmentId === envId)
        return found && { resources: [found.path, ...found.extra ?? []].map(path => ({ kind: 'dir', path })) }
      },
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

test('discovery retains all workspace identities but reads only enabled or explicitly inspected plans', async t => {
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
  assert.deepEqual(view.directories.map(item => [item.path, item.status, item.ruleCount, item.exampleCount]), [
    [dirMissing, 'missing', 0, 0],
    [dirExternal, 'ready', 1, 1],
    ['invalid\npath', 'invalid', 0, 0],
  ])
  assert.deepEqual(view.workspaces.map(ws => [ws.id, ws.paths]), [['empty', [dirEmpty]], ['ready', [dirReady]]])
  const info = await store.run({ action: 'inspectDirectory', path: `${dirReady}/.dsh` }) as DirectoryInfo
  assert.equal(info.path, dirReady)
  assert.equal(info.selectedCount, 2)
  assert.equal(info.pinnedCount, 1)
  const status = async (path: string) => (await store.run({ action: 'inspectDirectory', path }) as DirectoryInfo).status
  assert.equal(await status(dirNoPlan), 'missing')
  writePlan(dirNoPlan, { rules: [{}] })
  assert.equal(await status(dirNoPlan), 'invalid')
  await assert.rejects(store.run({ action: 'prepareSharing', sharing: { ...view.sharing, external: [dirNoPlan] } }), { code: 'invalid' })
  writePlan(dirNoPlan, { rules: [] })
  assert.equal(await status(dirNoPlan), 'ready')
  await assert.rejects(store.run({ action: 'inspectDirectory', path: '/' }), { code: 'invalid' })
})

test('scope follows IDs across shared and reordered roots, filters before merging, and rechecks stale drafts', async t => {
  const project = tempDir(t, 'project-')
  const secondary = tempDir(t, 'secondary-')
  const external = tempDir(t, 'external-')
  const unbound = tempDir(t, 'old-')
  writePlan(project, { rules: [
    { from: 'Alias', to: 'Local' }, { from: 'Local', to: 'Local' },
  ], selected: ['Local'] })
  writePlan(secondary, { rules: [
    { from: '绘画', to: '会话', evidence: 'user', dictation: true },
    { from: 'Sideby', to: 'Sideby' }, { from: 'Muted', to: null },
  ], selected: ['Sideby'], examples: [{ text: '检查工作区术语表。', pinned: true }] })
  writePlan(external, { rules: [{ from: 'Muted', to: 'Visible' }, { from: 'Alias', to: 'Global' }] })
  writePlan(unbound, { rules: [{ from: 'Old', to: 'Obsolete' }] })
  const extra = [secondary]
  const ctx = makeHostFixture(t, [
    { id: 'a', title: 'Project', path: project, extra },
    { id: 'b', title: 'Project', path: project },
  ])
  const sharing: Sharing = { version: 1, pending: [], isolated: [], external: [external], grants: [
    { workspaceId: 'a', path: project, scope: 'local' },
    { workspaceId: 'a', path: secondary, scope: 'shared' },
  ] }
  const store = openGlossary(ctx, { baseEnabled: false, paths: [unbound], sharing })
  t.after(() => store.close())
  const scope = (workspaceId: string | null) => store.run({ action: 'previewScope', workspaceId }) as Promise<ScopePreview>
  const glossary = (id: string) => store.resolve({ sessionId: `session-${id}`, acronyms: false, references: true, examples: true, dictation: true }, t.signal)
  const local = await glossary('a')
  assert.deepEqual(local.references!.vocabulary.map(v => v.text), ['Local', 'Sideby'])
  assert.deepEqual(local.examples!.pinned, ['检查工作区术语表。'])
  assert.equal(local.dictation!('绘画').length, 1)
  assert.deepEqual(local.references!.match('Alias Muted Old').map(rule => rule.to), ['Local'])
  const other = await glossary('b')
  assert.deepEqual(other.references!.match('Alias Muted Old').map(rule => rule.to), ['Global', 'Visible'])
  assert.deepEqual(other.dictation!('绘画'), [])
  assert.deepEqual(other.references!.vocabulary, [])
  assert.deepEqual(other.examples!.pinned, [])
  assert.deepEqual(other.examples!.search('检查工作区术语表。'), ['检查工作区术语表。'])
  assert.deepEqual((await scope(null)).sources.map(source => source.path), [secondary, external])
  const original = await store.run({ action: 'resolve', sessionId: 'session-b' }) as {version: string}
  sharing.isolated.push('b', 'a')
  await assert.rejects(store.run({ action: 'check', workspaceId: 'b', sessionId: 'session-b', version: original.version }), { code: 'changed' })
  assert.deepEqual((await scope('b')).sources, [])
  assert.deepEqual((await scope('a')).sources.map(s => s.path), [project, secondary])
  assert.deepEqual((await scope(null)).sources.map(s => s.path), [secondary, external])
  sharing.grants.push({ workspaceId: 'b', path: project, scope: 'shared' })
  assert.equal((await scope('b')).sources.length, 1)
  assert.equal((await scope('a')).sources.length, 2)
  extra.splice(0, 1)
  assert.deepEqual((await scope(null)).sources.map(s => s.path), [project, external])
  await assert.rejects(store.run({ action: 'prepareSharing', sharing }), { code: 'changed' })
  for (const workspaceId of [undefined, 0, 'unknown']) {
    await assert.rejects(store.run({ action: 'previewScope', workspaceId }), { code: workspaceId === 'unknown' ? 'changed' : 'invalid' })
  }
})

const correction = (from: string, to: string) => ({ from, to, evidence: 'user', dictation: true })
const ordinary = { sessionId: '', acronyms: false, references: false, dictation: true } as const
const speech = { ...ordinary, desktop: true } as const

test('desktop consent follows confirmed sources and exceptions across updates without changing workspace grants', async t => {
  const project = tempDir(t, 'desktop-project-')
  const local = tempDir(t, 'desktop-local-')
  const external = tempDir(t, 'desktop-external-')
  const pending = tempDir(t, 'desktop-legacy-')
  writePlan(project, {
    rules: [correction('米奥林', 'Miorin'), correction('Paint   Class', 'Session'), { from: 'Manual', to: 'Review' }],
    selected: ['Miorin'], examples: [{ text: '米奥林的桌面输入。', pinned: true }],
  })
  writePlan(local, { rules: [correction('本区', '本地')] })
  writePlan(pending, { rules: [correction('旧项', '待核对')] })
  writePlan(external, { rules: [correction('五亿全书', '5e全书'), correction('paint class', 'Session')] })
  const ctx = makeHostFixture(t, [
    { id: 'a', title: 'A', path: project, extra: [local] },
    { id: 'b', title: 'B', path: project },
  ])
  const sharing: Sharing = { version: 1, isolated: ['a'], external: [], pending: [pending], grants: [
    { workspaceId: 'a', path: project, scope: 'shared' },
    { workspaceId: 'a', path: local, scope: 'local' },
  ] }
  const store = openGlossary(ctx, { baseEnabled: false, sharing })
  t.after(() => store.close())
  const view = () => store.run({ action: 'listWorkspaces' }) as Promise<WorkspaceDiscoveryView>
  const preview = () => store.run({ action: 'previewScope', workspaceId: null }) as Promise<ScopePreview>
  const text = '米奥林，五亿全书，PAINT class，本区，旧项，Manual'
  const hits = async () => (await store.resolve(speech, t.signal)).dictation!(text).map(match => match.to)
  const initial = await view()
  assert.deepEqual(initial.desktopTerms, [
    { from: '米奥林', to: 'Miorin', key: '米奥林' },
    { from: 'Paint   Class', to: 'Session', key: 'paint class' },
  ])
  assert.equal((await preview()).dictationCount, 0)
  assert.deepEqual(await hits(), [])
  const desktop = { enabled: true, exceptions: ['paint class'] }
  const proposed = await store.run({ action: 'prepareSharing', sharing: { ...sharing, desktop } }) as WorkspaceDiscoveryView
  assert.deepEqual(proposed.sharing.desktop, desktop)
  assert.deepEqual(proposed.desktopTerms, initial.desktopTerms)
  assert.deepEqual(await hits(), [])
  sharing.desktop = desktop
  assert.deepEqual(await hits(), ['Miorin'])
  sharing.external.push(external)
  const active = await store.resolve({ ...speech, references: true, examples: true }, t.signal)
  assert.deepEqual(active.dictation!(text), [
    { start: 0, end: 3, from: '米奥林', to: 'Miorin' },
    { start: 4, end: 8, from: '五亿全书', to: '5e全书' },
  ])
  assert.deepEqual(active.references!.vocabulary, [])
  assert.deepEqual(active.examples!.pinned, [])
  assert.deepEqual(active.references!.match(text).map(rule => rule.to), ['Miorin', '5e全书', 'Session', '待核对', 'Review'])
  assert.deepEqual((await view()).desktopTerms.map(term => term.key), ['米奥林', 'paint class', '五亿全书'])
  assert.equal((await preview()).dictationCount, 2)
  const other = await store.resolve({ ...ordinary, sessionId: 'session-b' }, t.signal)
  assert.deepEqual(other.dictation!(text), [])
  const owner = await store.resolve({ ...ordinary, sessionId: 'session-a' }, t.signal)
  assert.deepEqual(owner.dictation!(text).map(match => match.to), ['Miorin', 'Session', '本地'])
  desktop.enabled = false
  assert.equal((await preview()).dictationCount, 0)
  assert.deepEqual(await hits(), [])
  assert.deepEqual((await view()).sharing.desktop?.exceptions, ['paint class'])
  desktop.enabled = true
  writePlan(external, { rules: [correction('米奥林', 'Other'), correction('五亿全书', 'Book')] })
  assert.deepEqual(await hits(), ['Book'])
  assert.deepEqual((await preview()).conflicts, [{ from: '米奥林', paths: [project, external] }])
  assert.equal((await preview()).dictationCount, 1)
  assert.deepEqual((await view()).desktopTerms.map(term => term.key), ['paint class', '五亿全书'])
  sharing.grants[0].scope = 'local'
  assert.deepEqual(await hits(), ['Other', 'Book'])
  assert.deepEqual((await view()).sharing.desktop?.exceptions, ['paint class'])
  sharing.external = []
  assert.deepEqual(await hits(), [])
  sharing.grants[0].scope = 'shared'
  assert.deepEqual(await hits(), ['Miorin'])
  desktop.exceptions = []
  assert.deepEqual(await hits(), ['Miorin', 'Session'])
})

test('only explicit sessionless desktop dictation can use the desktop grant', async t => {
  const project = tempDir(t, 'identity-')
  writePlan(project, { rules: [correction('绘画', '会话')] })
  const ctx = makeHostFixture(t, [{ id: 'a', title: 'A', path: project }])
  const store = openGlossary(ctx, { baseEnabled: false, sharing: {
    version: 1, grants: [], isolated: [], external: [project], pending: [], desktop: { enabled: true, exceptions: [] },
  } })
  t.after(() => store.close())
  assert.deepEqual((await store.resolve(ordinary, t.signal)).dictation!('绘画'), [])
  assert.deepEqual((await store.resolve(speech, t.signal)).dictation!('绘画'), [{ start: 0, end: 2, from: '绘画', to: '会话' }])
  for (const invalid of [
    { sessionId: 'unregistered' }, { sessionId: 'session-a' }, { workspaceId: 'a' }, { workspaceId: null },
    { dictation: false }, { dictation: undefined }, { desktop: 'true' },
  ]) {
    await assert.rejects(store.resolve({ ...speech, ...invalid }, t.signal), { code: 'invalid' })
  }
})

test('legacy aliases migrate together and never silently authorize a workspace sharing the same path', async t => {
  const dir = tempDir(t, 'owner-')
  const alias = join(tempDir(t, 'link-'), 'glossary')
  symlinkSync(dir, alias, 'junction')
  writePlan(dir, { rules: [{ from: 'DSH', to: 'DSH' }], selected: ['DSH'] })
  const ctx = makeHostFixture(t, [
    { id: 'one', title: 'One', path: dir }, { id: 'two', title: 'Two', path: dir },
  ])
  const paths = [alias]
  let saved: Sharing | undefined
  const store = openGlossary(ctx, { paths, sharing: { get: () => saved } })
  t.after(() => store.close())
  const view = () => store.run({ action: 'listWorkspaces' }) as Promise<WorkspaceDiscoveryView>
  const preview = (workspaceId: string | null) => store.run({ action: 'previewScope', workspaceId }) as Promise<ScopePreview>
  const prepare = (sharing: unknown) => store.run({ action: 'prepareSharing', sharing }) as Promise<WorkspaceDiscoveryView>
  assert.equal((await preview('one')).selectedCount, 0)
  paths.push(dir)
  const legacy = await view()
  assert.equal(legacy.workspaces.length, 2)
  assert.deepEqual(legacy.directories[0].aliases, [alias, dir])
  assert.equal((await preview('two')).selectedCount, 1)
  const grant = { workspaceId: 'one', path: dir, scope: 'shared' } as const
  const next: Sharing = { ...legacy.sharing, grants: [grant], pending: [] }
  await assert.rejects(prepare({ ...next, pending: [alias] }), { code: 'duplicate' })
  await assert.rejects(prepare({ ...next, pending: ['/another'] }), { code: 'invalid' })
  await assert.rejects(prepare({ ...next, grants: [grant, grant] }), { code: 'duplicate' })
  await assert.rejects(prepare({ ...next, grants: [{ ...grant, scope: 'other' }] }), { code: 'invalid' })
  await assert.rejects(prepare({ ...next, isolated: ['unknown'] }), { code: 'changed' })
  await assert.rejects(prepare({ ...next, external: [join(dir, 'unavailable')] }), { code: 'missingPlan' })
  const proposed = await prepare(next)
  assert.deepEqual((await view()).sharing, legacy.sharing)
  saved = proposed.sharing
  assert.equal((await preview('one')).selectedCount, 1)
  assert.equal((await preview('two')).selectedCount, 0)
  assert.equal((await preview(null)).sources.length, 1)
  saved = { ...next, grants: [grant, { ...grant, workspaceId: 'two' }] }
  assert.equal((await preview(null)).sources.length, 1)
  assert.equal((await preview('two')).selectedCount, 1)
  saved = { ...next, grants: saved.grants.slice(1) }
  assert.equal((await preview(null)).sources.length, 1)
  assert.equal((await preview('one')).selectedCount, 0)
  saved = { ...next, grants: [] }
  assert.deepEqual((await view()).directories, [])
  assert.deepEqual((await preview(null)).sources, [])
})

test('a saved folder pauses when offline or redirected and resumes only at its original location', async t => {
  const root = tempDir(t, 'redirect-')
  const path = join(root, 'saved')
  const offline = join(root, 'offline')
  const other = join(root, 'other')
  writePlan(path, { rules: [{ from: 'Original', to: 'Original' }] })
  writePlan(other, { rules: [{ from: 'Redirect', to: 'Redirect' }] })
  const ctx = makeHostFixture(t, [{ id: 'a', title: 'A', path }])
  const sharing: Sharing = { version: 1, pending: [], isolated: [], external: [],
    grants: [{ workspaceId: 'a', path, scope: 'shared' }] }
  const store = openGlossary(ctx, { baseEnabled: false, sharing })
  t.after(() => store.close())
  const state = async () => (await store.run({ action: 'previewScope', workspaceId: null }) as ScopePreview).sources[0].status
  assert.equal(await state(), 'ready')
  renameSync(path, offline)
  assert.equal(await state(), 'missing')
  symlinkSync(other, path, 'junction')
  assert.equal(await state(), 'changed')
  const global = await store.resolve({ sessionId: '', acronyms: false, references: true }, t.signal)
  assert.deepEqual(global.references!.match('Original Redirect'), [])
  unlinkSync(path)
  renameSync(offline, path)
  assert.equal(await state(), 'ready')
})

test('the shipped schema distinguishes unmigrated paths from empty and invalid versioned settings', async t => {
  const dir = tempDir(t, 'inherited-')
  writePlan(dir, { rules: [{ from: 'Older', to: 'Legacy' }] })
  const ctx = makeHostFixture(t, [])
  const paths = [dir]
  const inspect = async (options: unknown) => {
    const store = openGlossary(ctx, Config(options))
    try {
      const snapshot = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
      return snapshot.sharing.pending
    } finally { await store.close() }
  }
  const empty: Sharing = { version: 1, grants: [], isolated: [], external: [], pending: [] }
  assert.deepEqual(await inspect({ paths }), paths)
  assert.deepEqual(await inspect({ paths, sharing: empty }), [])
  await assert.rejects(inspect({ paths, sharing: { ...empty, isolated: ['bad id'] } }), { code: 'invalid' })
  assert.throws(() => Config({ paths, sharing: { ...empty, version: 2 } }), /sharing/)
  const desktop = { enabled: false, exceptions: ['paint class', '绘画'] }
  const config = Config({ paths, sharing: { ...empty, desktop } })
  const store = openGlossary(ctx, config)
  t.after(() => store.close())
  const result = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
  assert.deepEqual(result.sharing, { ...empty, desktop })
  await assert.rejects(inspect({ paths, sharing: { ...empty, desktop: null } }), { code: 'invalid' })
  for (const bad of [{}, { enabled: true }, { enabled: 1, exceptions: [] }, { enabled: true, exceptions: [false] }]) {
    assert.throws(() => Config({ paths, sharing: { ...empty, desktop: bad } }), /sharing/)
  }
  for (const exceptions of [['Paint Class'], ['paint   class'], [''], ['a\nb'], ['bad!']]) {
    await assert.rejects(inspect({ paths, sharing: { ...empty, desktop: { enabled: true, exceptions } } }), { code: 'invalid' })
  }
  await assert.rejects(store.run({ action: 'prepareSharing', sharing: {
    ...empty, desktop: { enabled: true, exceptions: ['绘画', '绘画'] },
  } }), { code: 'duplicate' })
})
