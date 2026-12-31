import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import {
  createDomRootManager, createTestConfigForm, createTestPrimitives, installDomEnvironment,
} from '@miorin/dsh-plugin-test-kit'
import React from 'react'
import { readGlossaryResponse } from '../lib/glossary-client.js'
import { glossaryRoute, openGlossary } from '../lib/glossary-host.js'
import type { GlossaryConfig } from '../lib/glossary.js'
import { glossaryLabels, glossaryText } from '../lib/glossary-labels.js'
import type { Sharing, WorkspaceInfo } from '../lib/sharing.js'
import { createWorkspacePanel, type GlossaryUi } from '../lib/workspace-panel.js'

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
    assert.equal(t('glossCount', { count: 845 }), labels.glossCount.replace('{count}', '845'))
    assert.match(t('desktopCount', { count: 0 }), /0/, locale)
    assert.match(t('desktopCount', { count: 12 }), /12/, locale)
    assert.notEqual(labels.desktopShareOn, labels.desktopShareOff, locale)
    assert.equal(t('wsCounts', { rules: 3, examples: 2 }), labels.wsCounts.replace('{rules}', '3').replace('{examples}', '2'))
    assert.equal(t('wsLimit', { limit: 64 }), labels.wsLimit.replace('{limit}', '64'))
  }
  assert.equal(glossaryText('zh-Hans-CN')('glossBase'), '基础词库')
  assert.equal(glossaryText('PT_br')('glossTitle'), glossaryLabels.pt.glossTitle)
  assert.equal(glossaryText('unknown')('glossTitle'), 'Draft glossary')
})

test('readGlossaryResponse accepts resolve/check payloads and preserves error codes', async () => {
  const version = { workspaceId: null, version: 'v1' }
  const rules = [{ from: 'ai模型', to: 'AI模型', source: 'base', mixed: true }]
  const resolved = { ...version, rules, baseEnabled: false }
  assert.deepEqual(await readGlossaryResponse('check', Response.json(version)), version)
  assert.deepEqual(await readGlossaryResponse('resolve', Response.json(resolved)), resolved)
  await assert.rejects(readGlossaryResponse('resolve', Response.json({ ...version, rules })), /unavailable/)
  await assert.rejects(readGlossaryResponse('check', Response.json({ version: 'v1' })), /unavailable/)
  await assert.rejects(readGlossaryResponse('resolve', new Response(null, { status: 403 })), { code: 'denied' })
  await assert.rejects(readGlossaryResponse('check', Response.json({ error: 'changed' }, { status: 409 })), { code: 'changed' })
  await assert.rejects(readGlossaryResponse('resolve', new Response(null, { status: 503 })), { code: 'unavailable' })
})

const labels = glossaryLabels.zh

function sharing(overrides: Partial<Sharing> = {}): Sharing {
  return { version: 1, grants: [], isolated: [], external: [], pending: [], ...overrides }
}

async function mountPanel(
  t: TestContext, workspaces: WorkspaceInfo[], initial: GlossaryConfig = { baseEnabled: true, paths: [] },
) {
  const config = createTestConfigForm(initial, { revision: 7 })
  const value = () => config.getSnapshot().value!
  const form: typeof config = {
    ...config,
    subscribe(listener) {
      assert.equal(this, form)
      return config.subscribe(listener)
    },
    getSnapshot() {
      assert.equal(this, form)
      return config.getSnapshot()
    },
    mutate(ops, revision) {
      assert.equal(this, form)
      return config.mutate(ops, revision)
    },
  }

  const ctx = new Context()
  const spaces = workspaces.map(ws => ({ ...ws, sessionIds: [], defaultEnvironmentId: `env-${ws.id}` }))
  const paths = (id: string) => spaces.find(ws => ws.defaultEnvironmentId === id)!.paths
  ctx.provide('workspaceRegistry', {
    list: () => spaces,
    get: (id: string) => spaces.find(ws => ws.id === id),
    environments: {
      get: (id: string) => ({ resources: paths(id).map(path => ({ kind: 'dir', path })) }),
      mainDirectory: (id: string) => paths(id)[0],
    },
  })
  ctx.provide('sessionPersistence', { stat: async () => undefined })
  const store = openGlossary(ctx, {
    get baseEnabled() { return value().baseEnabled },
    get paths() { return value().paths },
    get sharing() { return value().sharing },
  })
  const route = glossaryRoute(store)
  const transport = t.mock.method(globalThis, 'fetch', (url: URL | RequestInfo, init?: RequestInit) =>
    route.fetch(new Request(url, init)))
  const requests = () => transport.mock.calls.map(call => JSON.parse(String(call.arguments[1]?.body)))

  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const roots = createDomRootManager({ fromUrl: import.meta.url })
  t.after(async () => {
    await roots.unmountAllAsync()
    dom.restore()
    await store.close()
    await ctx.fiber.dispose()
  })
  const Panel = createWorkspacePanel(createTestPrimitives(React) as GlossaryUi)
  const mount = () => roots.mountAsync(React.createElement(Panel, { t: glossaryText('zh'), form }))
  await mount()

  function element<T extends Element = HTMLElement>(selector: string): T {
    const node = document.querySelector<T>(selector)
    assert.ok(node, `Missing ${selector}`)
    return node
  }
  const row = (path: string) => element(`[data-path=${JSON.stringify(path)}]`)
  function button(label: string, within: ParentNode = document) {
    const matches = [...within.querySelectorAll('button')].filter(node =>
      node.getAttribute('role') === 'switch' ? node.getAttribute('aria-label') === label : node.textContent?.trim() === label)
    assert.equal(matches.length, 1, `Expected one button named ${label}`)
    return matches[0]
  }
  async function click(label: string, within?: ParentNode) {
    const target = button(label, within)
    assert.ok(!target.disabled, `Disabled button ${label}`)
    await React.act(async () => { target.click() })
  }
  const manage = (id: string) => click(labels.manage, element(`[data-workspace-id="${id}"]`))
  const desktop = () => element('[data-desktop-dictation]')
  const term = (key: string) => element<HTMLButtonElement>(`[data-term-key=${JSON.stringify(key)}] [role=switch]`)
  async function toggleTerm(key: string) {
    const node = term(key)
    assert.ok(!node.disabled)
    await React.act(async () => { node.click() })
  }
  async function type(label: string, text: string) {
    const input = element<HTMLInputElement>(`input[aria-label="${label}"]`)
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  async function reopen() {
    await roots.unmountAllAsync()
    assert.equal(config.listenerCount, 0)
    await mount()
  }
  return { button, click, config, desktop, element, manage, reopen, requests, row, store, term, toggleTerm, type, value }
}

function correction(from: string, to: string) {
  return { from, to, evidence: 'user', dictation: true }
}

const desktopCount = (count: number) => glossaryText('zh')('desktopCount', { count })

test('desktop review shows only confirmed sources, saves one consent and applies normalized exceptions', async t => {
  const shared = tempDir(t, 'shared-')
  const local = tempDir(t, 'local-')
  const standalone = tempDir(t, 'standalone-')
  const pending = tempDir(t, 'pending-')
  writePlan(shared, { rules: [correction('DEV   Talk', 'DevTalk'), { from: 'SideBy', to: 'Sideby' }] })
  writePlan(local, { rules: [correction('本区词', '本地词')] })
  writePlan(standalone, { rules: [correction('绘画', '会话')] })
  writePlan(pending, { rules: [correction('旧词', '新词')] })
  const initial = sharing({
    grants: [{ workspaceId: 'a', path: shared, scope: 'shared' }, { workspaceId: 'a', path: local, scope: 'local' }],
    pending: [pending], external: [standalone], isolated: ['a'],
  })
  const { button, click, config, desktop, element, term, toggleTerm, value } = await mountPanel(t, [
    { id: 'a', title: 'Alpha', paths: [shared, local] },
  ], { baseEnabled: false, sharing: initial })
  assert.ok(desktop().textContent?.includes(labels.off))
  await click(labels.inspectSources)
  const preview = () => button(labels.closePreview).closest('.knobs-item')!.textContent!
  assert.ok(preview().includes(desktopCount(0)))
  await click(labels.desktopEnable)
  const dialog = element('[role=dialog]')
  for (const part of [labels.desktopHint, labels.desktopImpact, labels.desktopSources, 'Alpha', shared, labels.external, standalone,
    labels.desktopTerms, 'DEV   Talk → DevTalk', '绘画 → 会话', desktopCount(2)]) {
    assert.ok(dialog.textContent?.includes(part), part)
  }
  for (const hidden of [local, pending, '本区词', '旧词', 'Sideby']) assert.ok(!dialog.textContent?.includes(hidden), hidden)
  await toggleTerm('dev talk')
  assert.ok(dialog.textContent?.includes(desktopCount(1)))
  await click(labels.cancel, dialog)
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.ok(document.activeElement === button(labels.desktopEnable))
  assert.equal(config.writes.length, 0)
  await click(labels.desktopEnable)
  assert.equal(term('dev talk').getAttribute('aria-checked'), 'false')
  await toggleTerm('dev talk')
  await click(labels.desktopConfirm)
  assert.equal(config.writes.length, 1)
  const enabled = { ...initial, desktop: { enabled: true, exceptions: ['dev talk'] } }
  assert.deepEqual(value(), { baseEnabled: false, sharing: enabled, paths: [] })
  assert.ok(desktop().textContent?.includes(labels.desktopEnabled))
  assert.ok(preview().includes(desktopCount(1)))
  await click(labels.manage, desktop())
  await toggleTerm('dev talk')
  await click(labels.confirmChange)
  assert.deepEqual(value().sharing?.desktop, { enabled: true, exceptions: [] })
  assert.ok(preview().includes(desktopCount(2)))
})

test('disabling keeps exceptions until explicitly removed, even if the original source has gone', async t => {
  const pending = tempDir(t, 'old-')
  writePlan(pending, { rules: [correction('旧词', '新词')] })
  const initial = sharing({ pending: [pending], desktop: { enabled: true, exceptions: ['绘画'] } })
  const { click, desktop, element, reopen, row, term, toggleTerm, value } = await mountPanel(t, [], { sharing: initial })
  await click(labels.disable, desktop())
  assert.deepEqual(value().sharing, { ...initial, desktop: { enabled: false, exceptions: ['绘画'] } })
  await reopen()
  await click(labels.desktopEnable)
  const dialog = element('[role=dialog]')
  for (const part of [labels.desktopNoSources, labels.desktopEmpty, labels.desktopInactive]) {
    assert.ok(dialog.textContent?.includes(part), part)
  }
  assert.equal(term('绘画').getAttribute('aria-checked'), 'true')
  await toggleTerm('绘画')
  assert.equal(term('绘画').getAttribute('aria-checked'), 'false')
  await click(labels.desktopConfirm)
  assert.deepEqual(value().sharing?.desktop, { enabled: true, exceptions: [] })
  await click(labels.review)
  await click(labels.keepExternal, row(pending))
  await click(labels.previewChanges)
  assert.ok(document.body.textContent?.includes(labels.desktopShareOn))
  await click(labels.confirmList)
  assert.deepEqual(value().sharing, sharing({ external: [pending], desktop: { enabled: true, exceptions: [] } }))
  assert.ok(desktop().textContent?.includes(desktopCount(1)))
})

test('desktop confirmation rechecks changed terms and preserves the draft alongside concurrent edits', async t => {
  const path = tempDir(t, 'updated-')
  writePlan(path, { rules: [correction('绘画', '会话')] })
  const initial = sharing({ external: [path] })
  const { click, config, element, term, toggleTerm, value } = await mountPanel(t, [], { sharing: initial })
  await click(labels.desktopEnable)
  await toggleTerm('绘画')
  writePlan(path, { rules: [correction('绘画', '新会话')] })
  await click(labels.desktopConfirm)
  assert.ok(element('[role=alert]').textContent?.includes(labels.conflict))
  assert.equal(config.writes.length, 0)
  await click(labels.reviewAgain)
  assert.ok(element('[role=dialog]').textContent?.includes('绘画 → 新会话'))
  assert.equal(term('绘画').getAttribute('aria-checked'), 'true')
  const revoked = sharing({ desktop: { enabled: false, exceptions: ['保留'] } })
  await React.act(async () => { config.publish({ value: { sharing: revoked }, revision: 8 }) })
  assert.ok(element('[role=alert]').textContent?.includes(path))
  await click(labels.reviewAgain)
  assert.ok(!element('[role=dialog]').textContent?.includes(path))
  await click(labels.desktopConfirm)
  assert.equal(config.writes.length, 1)
  assert.equal(config.writes[0].expectedRevision, 8)
  assert.deepEqual(value().sharing, sharing({ desktop: { enabled: true, exceptions: ['保留', '绘画'] } }))
})

test('desktop review can retry a failed reload after a concurrent opt-out without silently re-enabling', async t => {
  const path = tempDir(t, 'desktop-reload-')
  writePlan(path, { rules: [correction('绘画', '会话')] })
  const initial = sharing({ external: [path], desktop: { enabled: true, exceptions: ['绘画'] } })
  const { click, config, desktop, element, store, term, toggleTerm, value } = await mountPanel(t, [], { sharing: initial })
  await click(labels.manage, desktop())
  await toggleTerm('绘画')
  const run = store.run.bind(store)
  t.mock.method(store, 'run', async (input: { action: string }, signal?: AbortSignal) => {
    if (input.action === 'listWorkspaces') throw Object.assign(new Error('unavailable'), { code: 'unavailable' })
    return run(input, signal)
  }, { times: 1 })
  const optedOut = { ...initial, desktop: { enabled: false, exceptions: ['绘画'] } }
  await React.act(async () => { config.publish({ value: { sharing: optedOut }, revision: 8 }) })
  const dialog = element('[role=dialog]')
  assert.ok(dialog.textContent?.includes(labels.glossUnavailable))
  await click(labels.glossReload, dialog)
  await click(labels.reviewAgain, dialog)
  assert.equal(term('绘画').getAttribute('aria-checked'), 'false')
  assert.ok(dialog.textContent?.includes(labels.desktopConfirm))
  const close = element<HTMLButtonElement>(`[role=dialog] button[aria-label="${labels.cancel}"]`)
  await React.act(async () => { close.click() })
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.equal(config.writes.length, 0)
  assert.deepEqual(value().sharing, optedOut)
})

test('long desktop lists search both spellings without narrowing the consent or losing hidden edits', async t => {
  const path = tempDir(t, 'terms-')
  writePlan(path, { rules: Array.from({ length: 60 }, (_, i) => correction(`Input${i}`, `Output${i}`)) })
  const { click, desktop, element, toggleTerm, type, value } = await mountPanel(t, [], { sharing: sharing({ external: [path] }) })
  await click(labels.desktopEnable)
  const rows = () => document.querySelectorAll('[data-term-key]').length
  assert.ok(rows() < 60)
  await click(labels.desktopMore)
  assert.equal(rows(), 60)
  await type(labels.desktopSearch, 'OUTPUT54')
  assert.equal(rows(), 1)
  await toggleTerm('input54')
  await type(labels.desktopSearch, 'input24')
  assert.equal(rows(), 1)
  assert.ok(element('[role=dialog]').textContent?.includes(desktopCount(59)))
  await click(labels.desktopConfirm)
  assert.deepEqual(value().sharing?.desktop, { enabled: true, exceptions: ['input54'] })

  // A shorter replacement list has no search box. An old filter must not hide its new entries.
  await click(labels.manage, desktop())
  await type(labels.desktopSearch, 'input24')
  writePlan(path, { rules: [correction('Fresh', 'Result')] })
  await click(labels.confirmChange)
  await click(labels.reviewAgain)
  assert.ok(!document.querySelector(`input[aria-label="${labels.desktopSearch}"]`))
  assert.ok(element('[role=dialog]').textContent?.includes('Fresh → Result'))
})

test('unusable desktop candidates prevent review instead of silently widening consent', async t => {
  const { click, config, element, store } = await mountPanel(t, [])
  const run = store.run.bind(store)
  const term = { from: 'Source', to: 'Target', key: 'source' }
  let desktopTerms: unknown
  t.mock.method(store, 'run', async (input: { action: string }, signal?: AbortSignal) => {
    const result = await run(input, signal)
    return input.action === 'prepareSharing' ? { ...result, desktopTerms } : result
  })
  for (desktopTerms of [undefined, [term, term], [{ ...term, key: 'wrong' }], [{ ...term, to: '' }]]) {
    await click(labels.desktopEnable)
    assert.ok(!document.querySelector('[role=dialog]'))
    assert.ok(element('[role=alert]').textContent?.includes(labels.glossUnavailable))
  }
  assert.equal(config.writes.length, 0)
})

test('workspace grants inspect only the chosen folder and require separate confirmation to share', async t => {
  const main = tempDir(t, 'project-')
  const extra = tempDir(t, 'extra-')
  writePlan(extra, {
    rules: [{ from: '绘画', to: '会话', evidence: 'user', dictation: true }],
    examples: [{ text: '打开当前会话。', pinned: true }],
  })
  const { button, click, config, element, manage, requests, row, value } = await mountPanel(t, [
    { id: 'project', title: 'Project', paths: [main, extra] },
  ])
  await manage('project')
  assert.ok(row(main).textContent?.includes(labels.primary))
  assert.ok(row(extra).textContent?.includes(labels.additional))
  assert.ok(requests().every(request => request.action === 'listWorkspaces'))

  await click(labels.local, row(extra))
  assert.deepEqual(requests().filter(request => request.action === 'inspectDirectory').map(request => request.path), [extra])
  assert.match(document.body.textContent!, /1 条规则 · 1 条例句/)
  assert.match(document.body.textContent!, /1 条已授权听写纠错/)
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.equal(config.writes.length, 0)
  await click(labels.confirmChange)
  const grant = { workspaceId: 'project', path: extra, scope: 'local' } as const
  assert.deepEqual(value().sharing, sharing({ grants: [grant] }))

  await click(labels.shared, row(extra))
  const dialog = element('[role=dialog]')
  for (const detail of ['Project', extra, labels.shareImpact, labels.shareLimits, labels.desktopShareOff]) {
    assert.ok(dialog.textContent?.includes(detail), detail)
  }
  await click(labels.cancel, dialog)
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.ok(document.activeElement === button(labels.shared, row(extra)))
  assert.equal(config.writes.length, 1)
  assert.deepEqual(value().sharing?.grants, [grant])

  await click(labels.shared, row(extra))
  await click(labels.confirmShare)
  const shared = { ...grant, scope: 'shared' } as const
  assert.deepEqual(value().sharing, sharing({ grants: [shared] }))
  assert.equal(button(labels.receive).getAttribute('aria-checked'), 'true')
  await click(labels.receive)
  assert.equal(button(labels.receive).getAttribute('aria-checked'), 'false')
  assert.deepEqual(value().sharing, sharing({ grants: [shared], isolated: ['project'] }))
  await click(labels.withdraw, row(extra))
  await click(labels.confirmChange)
  assert.deepEqual(value().sharing, sharing({ grants: [grant], isolated: ['project'] }))
})

test('a second local folder shows overflow before saving and a changed preview requires another review', async t => {
  const main = tempDir(t, 'first-')
  const extra = tempDir(t, 'second-')
  const selected = Array.from({ length: 8 }, (_, index) => `Tool${index}`)
  writePlan(main, {
    rules: selected.map(word => ({ from: word, to: word })), selected,
    examples: [{ text: '第一句。', pinned: true }, { text: '第二句。', pinned: true }],
  })
  const rules = [{ from: 'ExtraTool', to: 'ExtraTool' }]
  writePlan(extra, { rules, selected: ['ExtraTool'], examples: [{ text: '超出固定句预算。', pinned: true }] })
  const initial = sharing({ grants: [{ workspaceId: 'owner', path: main, scope: 'local' }] })
  const { click, config, element, manage, row, value } = await mountPanel(t, [
    { id: 'owner', title: 'Project', paths: [main, extra] },
  ], { paths: [], sharing: initial })
  await manage('owner')
  await click(labels.local, row(extra))
  for (const detail of [labels.overSelected, 'ExtraTool', labels.overPinned, '超出固定句预算。']) {
    assert.ok(row(extra).textContent?.includes(detail), detail)
  }
  // Only a rule changes. Counts, masks and both overflow lists are identical.
  writePlan(extra, { rules: [{ from: 'ChangedTool', to: 'ExtraTool' }], selected: ['ExtraTool'],
    examples: [{ text: '超出固定句预算。', pinned: true }] })
  await click(labels.confirmChange)
  assert.ok(element('[role=alert]').textContent?.includes(labels.conflict))
  assert.equal(config.writes.length, 0)
  assert.deepEqual(value().sharing, initial)
})

test('manual folders report missing plans and duplicates, and sharing requires confirmation', async t => {
  const empty = tempDir(t, 'empty-')
  const external = tempDir(t, 'standalone-')
  writePlan(external, { rules: [{ from: 'FVTT', to: 'FVTT' }] })
  const { button, click, config, element, type, value } = await mountPanel(t, [])
  assert.equal(button(labels.glossBase).getAttribute('aria-checked'), 'true')
  await click(labels.glossBase)
  assert.equal(value().baseEnabled, false)
  assert.equal(value().sharing, undefined)

  await type(labels.external, empty)
  await click(labels.addDirectory)
  assert.match(element('[role=alert]').textContent!, /plan\.json/)
  await type(labels.external, external)
  await click(labels.addDirectory)
  assert.ok(element('[role=dialog]').textContent?.includes(external))
  assert.equal(config.writes.length, 1)
  config.setRejectWrites(true)
  await click(labels.confirmShare)
  assert.ok(element('[role=alert]').textContent?.includes(labels.saveFailed))
  assert.deepEqual(value(), { baseEnabled: false, paths: [] })
  config.setRejectWrites(false)
  await click(labels.confirmShare)
  assert.deepEqual(value(), { baseEnabled: false, paths: [], sharing: sharing({ external: [external] }) })

  await type(labels.external, external)
  await click(labels.addDirectory)
  assert.ok(element('[role=alert]').textContent?.includes(labels.wsDuplicate))
  assert.equal(config.writes.length, 3)
  await click(labels.stopSharing)
  await click(labels.confirmChange)
  assert.deepEqual(value().sharing, sharing())
})

test('opting out before migration commits both fields once and survives cancellation, partial review and reopening', async t => {
  const project = tempDir(t, 'legacy-')
  const missing = join(project, 'missing')
  writePlan(project, { rules: [{ from: 'Sideby', to: 'Sideby' }] })
  const { click, config, manage, reopen, row, value } = await mountPanel(t, [
    { id: 'owner', title: 'Project', paths: [project] },
    { id: 'reader', title: 'Reader', paths: [tempDir(t, 'reader-')] },
  ], { baseEnabled: false, paths: [project, missing] })
  assert.match(document.body.textContent!, /1 个仍在使用 · 1 个已暂停/)
  await manage('owner')
  assert.ok(row(project).textContent?.includes(labels.legacyActive))
  assert.ok(row(project).querySelector('[aria-pressed]') === null)
  await click(labels.review, row(project))
  assert.ok(row(missing).textContent?.includes(labels.legacyPaused))
  await click(labels.bindShared, row(project))
  await click(labels.previewChanges)
  assert.ok(document.body.textContent?.includes(labels.sharingList))
  assert.ok(document.body.textContent?.includes(project))
  await click(labels.cancel)
  await click(labels.cancel)
  assert.equal(config.writes.length, 0)
  await reopen()

  await manage('reader')
  await click(labels.inspectLocal)
  assert.ok(document.body.textContent?.includes(project))
  await click(labels.receive)
  assert.ok(document.body.textContent?.includes(labels.previewHint))
  assert.ok(!document.body.textContent?.includes(project))
  await click(labels.closePreview)
  const pending = sharing({ isolated: ['reader'], pending: [project, missing] })
  assert.deepEqual(config.writes, [{
    kind: 'mutate', expectedRevision: 7, ops: [
      { op: 'set', path: ['sharing'], value: pending },
      { op: 'set', path: ['paths'], value: [] },
    ],
  }])
  assert.deepEqual(value(), { baseEnabled: false, paths: [], sharing: pending })
  await click(labels.done)
  await click(labels.review)
  await click(labels.bindLocal, row(project))
  await click(labels.previewChanges)
  assert.match(document.body.textContent!, /还有 1 个旧目录待处理/)
  assert.equal(config.writes.length, 1)
  await click(labels.confirmList)
  const grants = [{ workspaceId: 'owner', path: project, scope: 'local' }] as const
  assert.deepEqual(value().sharing, { ...pending, grants, pending: [missing] })

  await reopen()
  await click(labels.review)
  assert.ok(!document.querySelector(`[data-path=${JSON.stringify(project)}]`))
  await click(labels.disable, row(missing))
  await click(labels.previewChanges)
  await click(labels.confirmList)
  await reopen()
  assert.ok(!document.body.textContent?.includes(labels.review))
  assert.deepEqual(value(), { baseEnabled: false, paths: [], sharing: { ...pending, grants, pending: [] } })
  assert.equal(config.writes.length, 3)
})

test('adding a pending alias opens one migration row and leaves ambiguous ownership to the user', async t => {
  const root = tempDir(t, 'aliases-')
  const project = join(root, 'project')
  const alias = join(root, 'link')
  writePlan(project, { rules: [{ from: 'BlockedTool', to: null }] })
  symlinkSync(project, alias, 'junction')
  const { button, click, config, element, row, type, value } = await mountPanel(t, [
    { id: 'first', title: 'Project', paths: [project] },
    { id: 'second', title: 'Project', paths: [root, project] },
  ], { paths: [project, alias] })
  await type(labels.external, alias)
  await click(labels.addDirectory)
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.equal(document.querySelectorAll('[data-path]').length, 1)
  assert.ok(row(project).textContent?.includes(alias))
  assert.ok(button(labels.previewChanges).disabled)
  const second = element('[data-workspace-id="second"]')
  assert.ok(second.textContent?.includes(labels.gain))
  await click(labels.bindShared, second)
  await click(labels.previewChanges)
  for (const detail of [labels.loss, 'Project · first', labels.unmasked, 'BlockedTool', labels.sharingList, 'Project · second']) {
    assert.ok(document.body.textContent?.includes(detail), detail)
  }
  assert.equal(config.writes.length, 0)
  await click(labels.confirmList)
  assert.deepEqual(value().sharing, sharing({ grants: [{ workspaceId: 'second', path: project, scope: 'shared' }] }))
  assert.deepEqual(value().paths, [])
})

test('a concurrent revocation during migration validation survives rechecking the retained draft', async t => {
  const project = tempDir(t, 'pending-')
  const other = tempDir(t, 'revoked-')
  for (const path of [project, other]) writePlan(path, { rules: [{ from: 'FVTT', to: 'FVTT' }] })
  const current = sharing({ pending: [project], external: [other] })
  const { click, config, element, row, store, value } = await mountPanel(t, [
    { id: 'owner', title: 'Project', paths: [project] },
  ], { paths: [], sharing: current })
  await click(labels.review)
  await click(labels.bindShared, row(project))

  // Publish the other window's write between the Host reading the draft and the UI receiving its preview.
  const revoked = { paths: [], sharing: { ...current, external: [] } }
  const run = store.run.bind(store)
  t.mock.method(store, 'run', async (input: { action: string }, signal?: AbortSignal) => {
    const result = await run(input, signal)
    if (input.action === 'prepareSharing' && config.getSnapshot().revision === 7) {
      config.publish({ value: revoked, revision: 8 })
    }
    return result
  })
  await click(labels.previewChanges)
  assert.ok(element('[role=alert]').textContent?.includes(labels.conflict))
  assert.ok(element('[role=alert]').textContent?.includes(other))
  assert.deepEqual(value(), revoked)
  assert.equal(config.writes.length, 0)
  await click(labels.previewChanges)
  await click(labels.confirmList)
  assert.equal(config.writes.at(-1)?.expectedRevision, 8)
  assert.deepEqual(value().sharing, sharing({ grants: [{ workspaceId: 'owner', path: project, scope: 'shared' }] }))
})

test('read-only previews switch from conflicting global sources to an isolated workspace', async t => {
  const left = tempDir(t, 'first-')
  const right = tempDir(t, 'second-')
  writePlan(left, { rules: [{ from: 'SharedConflict', to: 'First' }] })
  writePlan(right, { rules: [{ from: 'SharedConflict', to: 'Second' }] })
  const { button, click, config, element, requests } = await mountPanel(t, [
    { id: 'reader', title: 'Reader', paths: [tempDir(t, 'reader-')] },
  ], { sharing: sharing({ isolated: ['reader'], external: [left, right] }) })
  await React.act(async () => { config.setWritable(false) })
  assert.ok(button(labels.glossBase).disabled)
  await click(labels.inspectSources)
  assert.ok(document.body.textContent?.includes(labels.conflicts))
  assert.match(document.body.textContent!, /SharedConflict/)
  await click(labels.desktop)
  await click('Reader', element('[role=menu]'))
  assert.ok(document.body.textContent?.includes(labels.previewHint))
  assert.ok(!document.body.textContent?.includes('SharedConflict'))
  assert.deepEqual(requests().filter(request => request.action === 'previewScope').map(request => request.workspaceId),
    [null, 'reader'])
  assert.equal(config.writes.length, 0)
})

test('withdrawing just one grant shows the other provider and keeps its ordinary suggestions', async t => {
  const path = tempDir(t, 'co-owned-')
  writePlan(path, { rules: [{ from: 'FVTT', to: 'FVTT' }] })
  const first = { workspaceId: 'a', path, scope: 'shared' } as const
  const second = { ...first, workspaceId: 'b' }
  const { click, manage, row, value } = await mountPanel(t, [
    { id: 'a', title: 'Alpha', paths: [path] }, { id: 'b', title: 'Beta', paths: [path] },
  ], { sharing: sharing({ grants: [first, second] }) })
  await manage('a')
  await click(labels.withdraw, row(path))
  assert.ok(row(path).textContent?.includes(labels.remaining))
  assert.ok(row(path).textContent?.includes('Beta'))
  await click(labels.confirmChange)
  await click(labels.off, row(path))
  await click(labels.confirmChange)
  assert.deepEqual(value().sharing?.grants, [second])
  assert.ok(row(path).textContent?.includes(labels.stillReceived))
  await click(labels.receive)
  assert.ok(!row(path).textContent?.includes(labels.stillReceived))
})

test('a disabled legacy file is still checked for changes to the masks shown for review', async t => {
  const path = tempDir(t, 'remove-mask-')
  writePlan(path, { rules: [{ from: 'OldMask', to: null }] })
  const { click, config, element, row, value } = await mountPanel(t, [], { paths: [path] })
  await click(labels.review)
  await click(labels.disable, row(path))
  await click(labels.previewChanges)
  assert.ok(document.body.textContent?.includes('OldMask'))
  writePlan(path, { rules: [{ from: 'AnotherMask', to: null }] })
  await click(labels.confirmList)
  assert.ok(element('[role=alert]').textContent?.includes(labels.conflict))
  assert.equal(config.writes.length, 0)
  await click(labels.previewChanges)
  assert.ok(document.body.textContent?.includes('AnotherMask'))
  await click(labels.confirmList)
  assert.deepEqual(value().sharing, sharing())
})
