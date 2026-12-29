import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { installDomEnvironment } from '@miorin/dsh-plugin-test-kit'
import React from 'react'
import { openGlossary } from '../lib/glossary-host.js'
import { glossaryText } from '../lib/glossary-labels.js'
import type { WorkspaceDiscoveryView } from '../lib/glossary.js'
import type { GlossaryUi } from '../lib/glossary-panel.js'
import { createWorkspacePanel } from '../lib/workspace-panel.js'
import { normalizeWorkspacePath } from '../lib/workspace-plans.js'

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
  let savedGlobal: Record<string, unknown> | undefined
  const table = new Map<string, unknown>()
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
  ctx.provide('storageDomain', {
    async open(spec: {
      global: { initial: Record<string, unknown>; schema: { parse: (v: unknown) => Record<string, unknown> } }
      tables: { workspaces: { valueSchema: { parse: (v: unknown) => unknown } } }
    }) {
      savedGlobal ??= spec.global.initial
      return {
        global: {
          get: () => savedGlobal,
          set: async (value: unknown) => { savedGlobal = spec.global.schema.parse(value) },
        },
        table: () => ({
          get: (id: string) => table.get(id),
          put: async (id: string, value: unknown) => { table.set(id, spec.tables.workspaces.valueSchema.parse(value)) },
        }),
        close: async () => {},
      }
    },
  })
  return {
    ctx,
    getGlobal: () => savedGlobal,
  }
}

test('storage persists only normalized paths, recommends ready workspaces first, and allows removing missing dirs', async t => {
  const dirEmpty = tempDir(t, 'ws-empty-')
  const dirReady = tempDir(t, 'ws-ready-')
  const dirExternal = tempDir(t, 'ws-ext-')
  const dirNoPlan = tempDir(t, 'ws-noplan-')

  writePlan(dirReady, {
    rules: [
      { from: 'FVTT', to: 'FVTT' },
      { from: 'Truesight', to: 'Truesight', allowCollision: true },
    ],
    selected: ['FVTT'],
    examples: [{ text: '在真实视觉里核对确定性对应。', pinned: true }],
  })
  const extPlanFile = writePlan(dirExternal, {
    rules: [{ from: 'DSH', to: 'DSH' }],
    examples: [{ text: '打开边记部查看当前会话草稿。' }],
  })

  const fixture = makeHostFixture(t, [
    { id: 'empty', title: 'Empty WS', path: dirEmpty },
    { id: 'ready', title: 'Ready WS', path: dirReady },
  ])
  const store = await openGlossary(fixture.ctx)
  t.after(() => store.close())

  const initial = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
  assert.deepEqual(initial.added, [])
  assert.deepEqual(initial.recommended.map(item => [item.title, item.ready]), [
    ['Ready WS', true],
    ['Empty WS', false],
  ])
  assert.equal(initial.recommended[0].ruleCount, 1)
  assert.equal(initial.recommended[0].exampleCount, 1)

  assert.equal(normalizeWorkspacePath(`${dirExternal}/.dsh/glossary-extract/plan.json`), dirExternal)
  assert.equal(normalizeWorkspacePath(`${dirExternal}/.dsh/glossary-extract`), dirExternal)
  assert.equal(normalizeWorkspacePath(`${dirExternal}/.dsh`), dirExternal)

  await assert.rejects(
    store.run({ action: 'saveWorkspaces', version: initial.version, paths: [dirNoPlan] }),
    { code: 'missingPlan' },
  )
  await assert.rejects(
    store.run({ action: 'saveWorkspaces', version: initial.version, paths: [dirReady, dirReady] }),
    { code: 'duplicate' },
  )

  const saved = await store.run({
    action: 'saveWorkspaces',
    version: initial.version,
    paths: [dirReady, `${dirExternal}/.dsh/glossary-extract/plan.json`],
  }) as WorkspaceDiscoveryView
  assert.deepEqual(saved.added.map(item => item.path), [dirReady, dirExternal])
  assert.deepEqual(saved.recommended.map(item => item.path), [dirEmpty])

  const persisted = fixture.getGlobal()!
  assert.deepEqual(Object.keys(persisted).sort(), ['enabled', 'examples', 'excluded', 'paths', 'rev', 'rules', 'selected'])
  assert.deepEqual(persisted.paths, [dirReady, dirExternal])
  assert.ok(!('snapshot' in persisted))
  assert.ok(!('projects' in persisted))

  // Removing a directory whose plan.json disappeared stays allowed and reports ready: false.
  rmSync(extPlanFile)
  const afterMissing = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
  assert.equal(afterMissing.added.find(item => item.path === dirExternal)?.ready, false)

  const afterRemove = await store.run({
    action: 'saveWorkspaces',
    version: afterMissing.version,
    paths: [dirReady],
  }) as WorkspaceDiscoveryView
  assert.deepEqual(afterRemove.added.map(item => item.path), [dirReady])
  assert.deepEqual(fixture.getGlobal()!.paths, [dirReady])
})

test('standalone dictation merges ready plans without unconditional vocabulary/pins, hot-reloads, and keeps sessions isolated', async t => {
  const dirA = tempDir(t, 'ws-a-')
  const dirB = tempDir(t, 'ws-b-')
  const planA = writePlan(dirA, {
    rules: [
      { from: 'FVTT', to: 'FVTT' },
      { from: 'Truesight', to: 'Truesight', allowCollision: true },
      { from: 'sharedalias', to: 'TargetA' },
      { from: 'overridden', to: 'FromPlan' },
      { from: '5e tools', to: '5etools' },
    ],
    selected: ['FVTT', 'Truesight'],
    examples: [{ text: '在真实视觉里核对确定性对应。', pinned: true }],
  })
  writePlan(dirB, {
    rules: [
      { from: 'DSH', to: 'DSH' },
      { from: 'Atlas', to: 'Atlas', allowCollision: true },
      { from: 'sharedalias', to: 'TargetB' },
    ],
    selected: ['Atlas'],
    examples: [{ text: '打开边记部查看当前会话草稿。', pinned: true }],
  })

  const fixture = makeHostFixture(t, [{ id: 'a', title: 'Workspace A', path: dirA }])
  const store = await openGlossary(fixture.ctx)
  t.after(() => store.close())

  // Set global rule & pin & selected word.
  const globalList = await store.run({ action: 'list', workspaceId: null }) as { version: string }
  const afterGlobal = await store.run({
    action: 'save',
    workspaceId: null,
    version: globalList.version,
    rules: [{ from: 'overridden', to: 'FromGlobal' }, { from: 'Maya', to: 'Maya' }],
    selected: ['Maya'],
  }) as { version: string }
  await store.run({
    action: 'saveExamples',
    workspaceId: null,
    version: afterGlobal.version,
    examples: [{ text: '全局固定例句。', pinned: true }],
    excludedExamples: [],
  })

  const wsView = await store.run({ action: 'listWorkspaces' }) as WorkspaceDiscoveryView
  await store.run({ action: 'saveWorkspaces', version: wsView.version, paths: [dirA, dirB] })

  const views = await store.resolve({ sessionId: '', acronyms: true, references: true, examples: true }, t.signal)
  assert.ok(views.acronyms)
  assert.ok(views.references)
  assert.ok(views.examples)

  // Zero-collision acronyms from both dirs merge; allowCollision terms are excluded.
  const acronymKeys = new Set(views.acronyms.entries.map(entry => entry.term))
  assert.ok(acronymKeys.has('FVTT'))
  assert.ok(acronymKeys.has('DSH'))
  assert.ok(!acronymKeys.has('Truesight'))
  assert.ok(!acronymKeys.has('Atlas'))

  // Only global.selected appears unconditionally in vocabulary; zero plan selected words leak.
  assert.deepEqual(views.references.vocabulary, [{ text: 'Maya', source: 'global' }])
  // Only global pin appears in pinned; plan pins become dynamic only.
  assert.deepEqual(views.examples.pinned, ['全局固定例句。'])

  // Global rule wins; cross-plan conflict neutralizes to null; non-conflicting alias matches.
  assert.deepEqual(views.references.match('check overridden and sharedalias and 5e tools'), [
    { from: 'overridden', to: 'FromGlobal', source: 'global' },
    { from: '5e tools', to: '5etools', source: 'global' },
  ])
  assert.deepEqual(views.references.match('truesight and atlas'), [])
  assert.deepEqual(views.examples.search('打开边记部看看当前会话草稿'), ['打开边记部查看当前会话草稿。'])
  assert.deepEqual(views.examples.search('今天天气不错'), [])

  // Management HTTP resolve (draft underlining) stays isolated from discovered paths.
  const composerResolve = await store.run({ action: 'resolve', sessionId: '', workspaceId: null }) as {
    rules: { from: string }[]
  }
  assert.ok(!composerResolve.rules.some(rule => rule.from === 'FVTT'))

  // Bound session stays completely isolated.
  const boundViews = await store.resolve({ sessionId: 'session-a', acronyms: true, references: true, examples: true }, t.signal)
  assert.ok(!boundViews.acronyms!.entries.some(entry => entry.term === 'DSH'))
  assert.deepEqual(boundViews.examples!.search('打开边记部看看当前会话草稿'), [])

  // Hot-reload on plan.json update.
  writePlan(dirA, {
    rules: [{ from: 'FVTT', to: 'FVTT' }, { from: 'BrandNewTerm', to: 'BrandNewTerm' }],
    examples: [{ text: '核对热更新后的新词条说法。' }],
  })
  const future = new Date(Date.now() + 5000)
  utimesSync(planA, future, future)
  const reloaded = await store.resolve({ sessionId: '', acronyms: true, references: true, examples: true }, t.signal)
  assert.deepEqual(reloaded.references!.match('brandnewterm'), [{ from: 'brandnewterm', to: 'BrandNewTerm', source: 'global' }])
  assert.deepEqual(reloaded.examples!.search('核对热更新后的新词条说法'), ['核对热更新后的新词条说法。'])
})

test('WorkspacePanel shows ready recommendations before muted unready ones and supports manual add/remove', async t => {
  const dom = installDomEnvironment()
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document })
  Object.defineProperty(dom.window.document, 'baseURI', { configurable: true, value: 'https://local/' })
  const { createRoot } = await import('react-dom/client')
  const { act } = React
  const host = dom.window.document.createElement('div')
  dom.window.document.body.appendChild(host)
  const root = createRoot(host)
  t.after(() => {
    act(() => { root.unmount() })
    dom.restore()
  })

  const state: WorkspaceDiscoveryView = {
    version: 'workspaces:1',
    added: [],
    recommended: [
      { title: 'Ready WS', path: '/ws/ready', ready: true, ruleCount: 2, exampleCount: 1 },
      { title: 'Empty WS', path: '/ws/empty', ready: false, ruleCount: 0, exampleCount: 0 },
    ],
  }
  const savedBatches: string[][] = []
  t.mock.method(globalThis, 'fetch', async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { action: string; paths?: string[] }
    if (body.action === 'listWorkspaces') return Response.json(state)
    assert.equal(body.action, 'saveWorkspaces')
    savedBatches.push(body.paths ?? [])
    state.version = `workspaces:${savedBatches.length + 1}`
    state.added = (body.paths ?? []).map(p => ({
      title: p === '/ws/ready' ? 'Ready WS' : 'ext',
      path: p,
      ready: true,
      ruleCount: 1,
      exampleCount: 0,
    }))
    state.recommended = [
      ...(state.added.some(item => item.path === '/ws/ready') ? [] : [{ title: 'Ready WS', path: '/ws/ready', ready: true, ruleCount: 2, exampleCount: 1 }]),
      { title: 'Empty WS', path: '/ws/empty', ready: false, ruleCount: 0, exampleCount: 0 },
    ]
    return Response.json(state)
  })

  const ui: Pick<GlossaryUi, 'Button' | 'Input' | 'Tag'> = {
    Button: ({ children, disabled, onClick, className }) =>
      React.createElement('button', { type: 'button', disabled, onClick, className }, children),
    Input: ({ value, onChange, onKeyDown, placeholder, disabled, className, ...rest }) =>
      React.createElement('input', {
        value, placeholder, disabled, className, 'aria-label': rest['aria-label'],
        onChange: (e: Event) => onChange?.({ target: { value: (e.target as HTMLInputElement).value } } as React.ChangeEvent<HTMLInputElement>),
        onKeyDown,
      }),
    Tag: ({ children, tone }) => React.createElement('span', { 'data-tone': tone }, children),
  }
  const WorkspacePanel = createWorkspacePanel(ui)
  await act(async () => { root.render(React.createElement(WorkspacePanel, { t: glossaryText('zh') })) })

  const items = [...host.querySelectorAll('[data-ready]')]
  assert.equal(items.length, 2)
  assert.equal(items[0].getAttribute('data-ready'), 'true')
  assert.equal(items[1].getAttribute('data-ready'), 'false')
  assert.equal(items[1].querySelector('button')?.disabled, true)

  const joinReady = items[0].querySelector('button')!
  await act(async () => { joinReady.click() })
  assert.deepEqual(savedBatches, [['/ws/ready']])

  const input = host.querySelector('input')!
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, '/ext/project')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  const addButtons = [...host.querySelectorAll('button')].filter(btn => btn.textContent === '加入' && !btn.disabled)
  assert.equal(addButtons.length, 1)
  await act(async () => { addButtons[0].click() })
  assert.deepEqual(savedBatches, [['/ws/ready'], ['/ws/ready', '/ext/project']])

  const removeButtons = [...host.querySelectorAll('button')].filter(btn => btn.textContent === '删除')
  assert.equal(removeButtons.length, 2)
  await act(async () => { removeButtons[0].click() })
  assert.deepEqual(savedBatches[2], ['/ext/project'])
})
