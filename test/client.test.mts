import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  assertEightLocaleParity,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
  type ReactLike,
} from '@miorin/dsh-plugin-test-kit'
import type { VoiceGlossaryService } from '@miorin/dsh-voice-dictation'

const CLIENT_BUNDLE_URL = new URL('../client.js', import.meta.url)
const primitives = '@deepseek-ai/dsh-client-ui-primitives'

function loadBundle(ui?: Record<string, unknown>, react?: ReactLike) {
  return loadClientBundle(CLIENT_BUNDLE_URL, {
    expectedId: '@miorin/dsh-draft-glossary',
    react,
    modules: {
      'react-dom': { createPortal: (child: unknown) => child },
      ...(ui ? { [primitives]: ui } : {}),
    },
  })
}

function withFlatSlotEntries(ctx: ReturnType<typeof createTestContext>) {
  const cache = new WeakMap<object, Record<string, unknown>>()
  const flatten = (entry: { options: Record<string, unknown>; component: unknown }) => {
    let wrapped = cache.get(entry)
    if (!wrapped) {
      wrapped = { ...entry.options, options: entry.options, component: entry.component }
      cache.set(entry, wrapped)
    }
    return wrapped
  }
  const origEntries = ctx.slots.entries.bind(ctx.slots)
  const origEntriesOfSlot = ctx.slots.entriesOfSlot.bind(ctx.slots)
  ctx.slots.entries = (slotName => origEntries(slotName).map(flatten)) as typeof ctx.slots.entries
  ctx.slots.entriesOfSlot = (slotName => origEntriesOfSlot(slotName).map(flatten)) as typeof ctx.slots.entriesOfSlot
  return ctx
}

function makeUi(react: ReactLike) {
  const h = react.createElement
  const icon = () => null
  const renderButton = ({ size: _s, style, ...props }: Record<string, unknown>, ref?: unknown) =>
    h('button', { ...props, style, ...(ref ? { ref } : {}) })
  const forward = (react as unknown as { forwardRef?: (fn: typeof renderButton) => unknown }).forwardRef
  const Button = typeof forward === 'function'
    ? forward(renderButton)
    : { $$typeof: Symbol.for('react.forward_ref'), render: renderButton }
  return {
    Button,
    Tooltip: ({ label, children }: { label: string; children: unknown }) => h('span', { 'data-tooltip': label }, children),
    StateDot: () => h('i', { 'data-dot': '' }),
    Toast: ({ text }: { text: string }) => h('div', { role: 'alert' }, text),
    IconCheckOutlineRegular: icon,
    IconRefreshOutlineRegular: icon,
    IconSparkleRegular: icon,
  }
}

test('declares the services it injects and provides miorinDraftGlossary cleanly', () => {
  const bundle = loadBundle()
  assert.deepEqual(bundle.plugin.inject, ['locale', 'slots', 'configForms'])
  const ctx = withFlatSlotEntries(createTestContext())
  let provided: VoiceGlossaryService | undefined
  const rawProvide = ctx.provide.bind(ctx)
  ctx.provide = ((name: string, value: unknown) => {
    if (name === 'miorinDraftGlossary') provided = value as VoiceGlossaryService
    return rawProvide(name, value)
  }) as typeof ctx.provide
  bundle.plugin.apply(ctx)

  assert.equal(ctx.slots.has('plugins.bundle.config'), true)
  assert.equal(ctx.slots.factorySize, 0)
  assert.ok(provided && typeof provided.match === 'function' && typeof provided.subscribe === 'function')
  assert.ok(ctx.locale.hasNamespace('dsh-draft-glossary'))
  assertEightLocaleParity(ctx.locale.getNamespace('dsh-draft-glossary'))

  ctx.disposeSync()
  assert.equal(ctx.slots.size, 0)
  assert.equal(ctx.locale.hasNamespace('dsh-draft-glossary'), false)
  ctx.assertClean()
})

test('standalone activity slot wraps voice-input, falls back when absent, and yields to miorinNativeRefinement', () => {
  const ctx = withFlatSlotEntries(createTestContext())
  const bundle = loadBundle(makeUi({ createElement: () => null } as unknown as ReactLike))
  bundle.plugin.apply(ctx)

  const slot = 'conversation.input.activity'
  const entries = () => ctx.slots.entries(slot)
  assert.equal(entries().length, 1, 'mounts standalone when voice-input is absent')
  assert.equal(entries()[0].options.priority, 10)

  const removeNative = ctx.slots.register({ name: slot, locale: 'voice-input' }, function Native() {})
  assert.equal(entries().filter(e => e.options.priority === -1).length, 1, 'wraps late voice-input')

  ctx.setService('miorinNativeRefinement', true)
  assert.equal(entries().filter(e => e.options.priority === -1).length, 0, 'yields when dictation-refine owns native slot')
  assert.equal(entries().filter(e => e.options.priority === 10).length, 0)

  ctx.removeService('miorinNativeRefinement')
  assert.equal(entries().filter(e => e.options.priority === -1).length, 1, 'reclaims wrapper after dictation-refine unloads')

  removeNative()
  assert.equal(entries().length, 1)
  assert.equal(entries()[0].options.priority, 10)

  ctx.disposeSync()
  assert.equal(entries().length, 0)
  ctx.assertClean()
})

function swapGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (previous !== undefined) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
}

test('standalone composer glossary applies preselected terms immediately, keeps aliases optional, and restores on undo', async (t: TestContext) => {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const timers = new Map<number, () => void>()
  let timerId = 0
  const origSetTimeout = dom.window.setTimeout
  const origClearTimeout = dom.window.clearTimeout
  Object.defineProperty(dom.window, 'setTimeout', {
    value: (fn: () => void) => { const id = ++timerId; timers.set(id, fn); return id },
    configurable: true, writable: true,
  })
  Object.defineProperty(dom.window, 'clearTimeout', {
    value: (id: number) => { timers.delete(id) },
    configurable: true, writable: true,
  })
  const restoreFetch = swapGlobal('fetch', async () => new Response(JSON.stringify({
    workspaceId: null,
    version: 'v1',
    baseEnabled: true,
    rules: [
      { from: 'github', to: 'GitHub', source: 'base' },
      { from: '米奥林', to: 'Miorin', source: 'global' },
    ],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  const restoreBc = swapGlobal('BroadcastChannel', undefined)

  const ctx = withFlatSlotEntries(createTestContext())
  ctx.locale.setLocale('zh')
  const realBundle = loadBundle()
  const appBundle = loadBundle(makeUi(realBundle.react), realBundle.react)
  appBundle.plugin.apply(ctx)
  const roots = appBundle.createRootManager()
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    roots.unmountAll()
    ctx.disposeSync()
    Object.defineProperty(dom.window, 'setTimeout', { value: origSetTimeout, configurable: true, writable: true })
    Object.defineProperty(dom.window, 'clearTimeout', { value: origClearTimeout, configurable: true, writable: true })
    restoreBc()
    restoreFetch()
    dom.restore()
  }
  t.after(() => {
    cleanup()
    ctx.assertClean()
  })

  const slotEntry = ctx.slots.entries('conversation.input.activity')[0]!
  let draft = '检查 github 和米奥林'
  let revision = 1
  const listeners = new Set<() => void>()
  const inputActions = {
    captureInsertion: () => ({ start: 0, end: 0, draftRev: revision }),
    insertText(text: string, span: { start: number; end: number; draftRev: number }) {
      if (span.draftRev !== revision) return false
      draft = draft.slice(0, span.start) + text + draft.slice(span.end)
      revision++
      for (const fn of listeners) fn()
      return true
    },
  }
  const h = appBundle.react.createElement
  let editorEl: HTMLDivElement | null = null
  const paintEditor = (node: HTMLDivElement | null) => {
    if (!node) return
    editorEl = node
    Object.defineProperty(node, 'isContentEditable', { value: true, configurable: true })
    node.replaceChildren()
    const p = dom.document.createElement('p')
    p.appendChild(dom.document.createTextNode(draft))
    node.appendChild(p)
  }
  function Host() {
    const [, tick] = appBundle.react.useState(0)
    appBundle.react.useEffect(() => {
      const bump = () => tick(n => n + 1)
      listeners.add(bump)
      return () => { listeners.delete(bump) }
    }, [])
    return h('div', { 'data-composer-card': '' },
      h('div', { 'data-composer-input': '', ref: (node: HTMLDivElement | null) => paintEditor(node) }),
      h(slotEntry.component, {
        sessionId: 's1',
        useInput: (sel: (s: unknown) => unknown) => sel({ draft, draftRev: revision, phase: 'plain', occurrences: [] }),
        useWorkspaces: () => null,
        inputActions,
        locked: false,
        onActiveChange() {},
      }))
  }
  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      await roots.act(async () => { await new Promise(resolve => setImmediate(resolve)) })
      await roots.act(async () => {
        for (const [id, fn] of [...timers]) { timers.delete(id); fn() }
        await new Promise(resolve => setImmediate(resolve))
      })
    }
  }
  try {
    const mounted = roots.mount(h(Host))
    await flush()
    if (editorEl) paintEditor(editorEl)
    const trigger = mounted.container.querySelector<HTMLButtonElement>('[data-voice-action="glossary"]')
    assert.ok(trigger, 'proactive glossary button should appear')
    await roots.act(async () => { trigger.click() })
    await flush()
    if (editorEl) paintEditor(editorEl)
    await flush()
    assert.equal(draft, '检查 GitHub 和米奥林', 'preselect:true applies on open while alias stays untouched')
    const overlay = mounted.container.querySelector('[data-voice-review]')
    assert.ok(overlay, 'shared refinement overlay mounts in place')
    const edits = overlay.querySelectorAll<HTMLElement>('[data-voice-edit]')
    assert.equal(edits.length, 2)
    assert.equal(edits[0].getAttribute('aria-pressed'), 'true')
    assert.equal(edits[1].getAttribute('aria-pressed'), 'false')
    // Clicking the alias adopts it directly in the draft.
    await roots.act(async () => { edits[1].click() })
    await flush()
    assert.equal(draft, '检查 GitHub 和Miorin')
    // Undo reverts both edits cleanly back to the original draft.
    const undo = mounted.container.querySelector<HTMLButtonElement>('[data-voice-action="undo"]')
    assert.ok(undo, 'undo action should be shown while overlay is open')
    await roots.act(async () => { undo.click() })
    await flush()
    assert.equal(draft, '检查 github 和米奥林')
    // Re-adopt both edits, then Escape closes the overlay and keeps the displayed draft.
    const redo = mounted.container.querySelector<HTMLButtonElement>('[data-voice-action="redo"]')
    assert.ok(redo, 'redo action should be shown after reverting all edits')
    await roots.act(async () => { redo.click() })
    await flush()
    assert.equal(draft, '检查 GitHub 和Miorin')
    await roots.act(async () => {
      editorEl!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await flush()
    assert.ok(!mounted.container.querySelector('[data-voice-review]'))
    assert.equal(draft, '检查 GitHub 和Miorin')
    assert.ok(mounted.container.querySelector('[data-voice-action="compare"]'), 'adopted edits remain in compare button')
  } finally {
    cleanup()
  }
})
