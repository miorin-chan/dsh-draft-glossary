import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createTestConfigForm, installDomEnvironment } from '@miorin/dsh-plugin-test-kit'
import React from 'react'
import { readGlossaryResponse } from '../lib/glossary-client.js'
import type { GlossaryConfig } from '../lib/glossary.js'
import { glossaryLabels, glossaryText } from '../lib/glossary-labels.js'
import { createWorkspacePanel, type GlossaryUi } from '../lib/workspace-panel.js'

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

test('WorkspacePanel toggles baseEnabled, adds recommended and manual paths via ConfigForm, and removes missing paths', async t => {
  const dirReady = tempDir(t, 'settings-ready-')
  const dirEmpty = tempDir(t, 'settings-empty-')
  const dirExt = tempDir(t, 'settings-ext-')
  const dirNoPlan = tempDir(t, 'settings-noplan-')
  const dirMissing = join(dirEmpty, 'removed-dir')
  writePlan(dirReady, { rules: [{ from: 'DSH', to: 'DSH' }], examples: [{ text: '打开边记部面板。' }] })
  writePlan(dirExt, { rules: [{ from: 'FVTT', to: 'FVTT' }], examples: [] })

  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  t.after(() => dom.restore())
  const { createRoot } = await import('react-dom/client')
  const { act } = React
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  t.after(() => { (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct })

  const rawForm = createTestConfigForm<GlossaryConfig>({
    baseEnabled: true,
    paths: [dirMissing],
  })
  const form: typeof rawForm = {
    ...rawForm,
    subscribe(listener) {
      assert.equal(this, form)
      return rawForm.subscribe(listener)
    },
    getSnapshot() {
      assert.equal(this, form)
      return rawForm.getSnapshot()
    },
    mutate(ops, rev) {
      assert.equal(this, form)
      return rawForm.mutate(ops, rev)
    },
  }

  const origDoc = globalThis.document
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.document })
  Object.defineProperty(dom.document, 'baseURI', { configurable: true, value: 'https://local/' })
  t.after(() => Object.defineProperty(globalThis, 'document', { configurable: true, value: origDoc }))

  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'))
    if (body.action === 'validatePath') {
      if (body.path === dirNoPlan) return Response.json({ error: 'missingPlan' }, { status: 400 })
      return Response.json({ path: body.path })
    }
    const paths = form.getSnapshot().value?.paths ?? []
    const added = paths.map(path => ({
      title: path === dirMissing ? 'removed-dir' : path.split('/').at(-1)!,
      path,
      ready: path === dirReady || path === dirExt,
      ruleCount: path === dirReady || path === dirExt ? 1 : 0,
      exampleCount: path === dirReady ? 1 : 0,
    }))
    const recommended = [
      { title: 'Ready WS', path: dirReady, ready: true, ruleCount: 1, exampleCount: 1 },
      { title: 'Empty WS', path: dirEmpty, ready: false, ruleCount: 0, exampleCount: 0 },
    ].filter(item => !paths.includes(item.path))
    return Response.json({
      base: {
        name: 'CasePolice 2.2.1 · LobeHub 6.21.0',
        url: '', aiUrl: '', speechUrl: '', mixedUrl: '',
        speechCount: 72, mixedCount: 101, count: 845, updatedAt: '2026-01-01T00:00:00Z',
      },
      added,
      recommended,
    })
  }) as typeof fetch

  const ui: GlossaryUi = {
    Button: ({ children, disabled, onClick, className }) =>
      React.createElement('button', { type: 'button', disabled, onClick, className }, children),
    Input: ({ value, onChange, onKeyDown, disabled, placeholder, className, 'aria-label': ariaLabel }) =>
      React.createElement('input', { value, onChange, onKeyDown, disabled, placeholder, className, 'aria-label': ariaLabel }),
    Switch: ({ checked, disabled, onChange, label }) =>
      React.createElement('button', {
        type: 'button', role: 'switch', 'aria-checked': String(checked), 'aria-label': label, disabled,
        onClick: () => onChange(!checked),
      }),
    Tag: ({ children }) => React.createElement('span', { className: 'tag' }, children),
  }

  const Panel = createWorkspacePanel(ui)
  const container = dom.document.createElement('div')
  dom.document.body.appendChild(container)
  const root = createRoot(container)

  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
    }
  }

  try {
    await act(async () => { root.render(React.createElement(Panel, { t: glossaryText('zh'), form })) })
    await flush()

    // Base glossary switch toggles baseEnabled in ConfigForm.
    const baseSwitch = container.querySelector('[role="switch"]') as HTMLButtonElement
    assert.equal(baseSwitch.getAttribute('aria-checked'), 'true')
    await act(async () => { baseSwitch.click() })
    await flush()
    assert.equal(form.getSnapshot().value?.baseEnabled, false)

    // Missing path is shown and removable.
    assert.ok(container.textContent?.includes('未找到词典'))
    const removeBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent === '移除')!
    await act(async () => { removeBtn.click() })
    await flush()
    assert.deepEqual(form.getSnapshot().value?.paths, [])

    // Recommended workspace without plan is disabled; ready workspace joins cleanly.
    const recRegion = container.querySelector('[aria-label="推荐工作区"]')!
    const recButtons = [...recRegion.querySelectorAll('button')]
    assert.equal(recButtons[0].disabled, false)
    assert.equal(recButtons[1].disabled, true)
    await act(async () => { recButtons[0].click() })
    await flush()
    assert.deepEqual(form.getSnapshot().value?.paths, [dirReady])

    // Manual path without plan.json reports wsMissingPlan without mutating ConfigForm.
    const input = container.querySelector('input') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    const setInput = async (val: string) => {
      await act(async () => {
        setter.call(input, val)
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
    }
    const addBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent === '加入')!
    await setInput(dirNoPlan)
    await act(async () => { addBtn.click() })
    await flush()
    assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('plan.json'))
    assert.deepEqual(form.getSnapshot().value?.paths, [dirReady])

    // Duplicate path reports wsDuplicate.
    await setInput(dirReady)
    await act(async () => { addBtn.click() })
    await flush()
    assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('已在列表中'))

    // Valid external path joins ConfigForm.
    await setInput(dirExt)
    await act(async () => { addBtn.click() })
    await flush()
    assert.deepEqual(form.getSnapshot().value?.paths, [dirReady, dirExt])
  } finally {
    await act(async () => { root.unmount() })
  }
})
