import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  assertEightLocaleParity,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'

const CLIENT_BUNDLE_URL = new URL('../client.js', import.meta.url)
const bundle = loadClientBundle(CLIENT_BUNDLE_URL, {
  expectedId: '@miorin/dsh-draft-glossary',
})
const plugin = bundle.plugin

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual(plugin.inject, ['locale', 'slots', 'configForms'])
})

test('registers its labels, config subscription, and releases them on unload', () => {
  const ctx = createTestContext()
  plugin.apply(ctx)

  assert.equal(ctx.slots.has('conversation.input.right'), true)
  assert.equal(ctx.slots.has('plugins.bundle.config'), true)
  assert.equal(ctx.slots.size, 2)
  const { options, component } = ctx.slots.factory('dsh-draft-glossary.review')!
  assert.deepEqual(options, { name: 'dsh-draft-glossary.review', scope: 'root', inline: true, locale: 'dsh-draft-glossary' })
  const key = (contextId: string, workspaceId: string | null, text: string) => component({ contextId, workspaceId, text }).key
  assert.equal(key('note', null, 'a'), key('note', null, 'b'))
  assert.notEqual(key('note', null, 'a'), key('other', null, 'a'))
  assert.notEqual(key('note', null, 'a'), key('note', 'workspace', 'a'))
  assert.ok(ctx.locale.hasNamespace('dsh-draft-glossary'), 'locale labels are registered under the plugin id')
  assertEightLocaleParity(ctx.locale.getNamespace('dsh-draft-glossary'))

  ctx.disposeSync()
  assert.equal(ctx.slots.size, 0)
  assert.equal(ctx.slots.factorySize, 0)
  assert.equal(ctx.locale.hasNamespace('dsh-draft-glossary'), false, 'disposing removes the locale namespace')
  ctx.assertClean()
})

class FakeCSSStyleSheet {
  cssRules: { cssText: string }[] = []
  insertCount = 0
  throwOnInsert = false
  insertRule(rule: string, index = this.cssRules.length) {
    this.insertCount++
    if (this.throwOnInsert) throw new SyntaxError('Unsupported selector')
    this.cssRules.splice(index, 0, { cssText: rule })
    return index
  }
  deleteRule(index: number) { this.cssRules.splice(index, 1) }
}

class FakeHighlight extends Set<unknown> {}

interface TrackedStyleElement extends HTMLStyleElement {
  writes: number
  fakeSheet: FakeCSSStyleSheet
}

function swapGlobal(name: string, value: unknown): () => void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  return () => {
    if (previous !== undefined) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  }
}

function tagsOf(container: Element): string[] {
  return [...container.querySelectorAll('*')].map(el => (
    el.tagName.toLowerCase() + ((el as HTMLElement).hidden ? '[hidden]' : '')
  ))
}

function setupDomEnv(rules: { from: string, to: string, source: 'global' | 'workspace' | 'base' }[] = []) {
  const dom = installDomEnvironment({ fromUrl: import.meta.url })
  const highlights = new Map<string, FakeHighlight>()
  const timers = new Map<number, () => void>()
  let timerId = 0
  let headAppends = 0
  const createdStyles: TrackedStyleElement[] = []

  const origCreateElement = dom.document.createElement.bind(dom.document)
  const origAppendChild = dom.document.head.appendChild.bind(dom.document.head)
  const origTextContentDesc = Object.getOwnPropertyDescriptor(dom.window.Node.prototype, 'textContent')!

  const wrapStyle = (el: HTMLStyleElement): TrackedStyleElement => {
    const tracked = el as TrackedStyleElement
    tracked.writes = 0
    tracked.fakeSheet = new FakeCSSStyleSheet()
    Object.defineProperty(tracked, 'textContent', {
      get: () => origTextContentDesc.get!.call(tracked),
      set: (value: string | null) => {
        tracked.writes += 1
        origTextContentDesc.set!.call(tracked, value)
      },
      configurable: true,
    })
    Object.defineProperty(tracked, 'sheet', {
      get: () => (tracked.isConnected ? tracked.fakeSheet : null),
      configurable: true,
    })
    createdStyles.push(tracked)
    return tracked
  }

  dom.document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const el = origCreateElement(tag, options)
    return tag.toLowerCase() === 'style' ? wrapStyle(el as HTMLStyleElement) : el
  }) as typeof dom.document.createElement

  dom.document.head.appendChild = (<T extends Node>(node: T): T => {
    headAppends += 1
    return origAppendChild(node)
  }) as typeof dom.document.head.appendChild

  Object.defineProperty(dom.window.CSS, 'highlights', {
    value: highlights,
    configurable: true,
    writable: true,
  })

  const restoreGlobals = [
    swapGlobal('Text', dom.window.Text),
    swapGlobal('Highlight', FakeHighlight),
    swapGlobal('CSS', dom.window.CSS),
    swapGlobal('BroadcastChannel', undefined),
    swapGlobal('fetch', async () => new Response(JSON.stringify({ workspaceId: null, version: 'v1', rules, baseEnabled: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })),
  ]
  const origWinSetTimeout = dom.window.setTimeout
  const origWinClearTimeout = dom.window.clearTimeout
  Object.defineProperty(dom.window, 'setTimeout', {
    value: (fn: () => void) => {
      const id = ++timerId
      timers.set(id, fn)
      return id
    },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(dom.window, 'clearTimeout', {
    value: (id: number) => { timers.delete(id) },
    configurable: true,
    writable: true,
  })

  const ctx = createTestContext()
  const roots = bundle.createRootManager()
  plugin.apply(ctx)
  const h = bundle.react.createElement

  const head = {
    get children() { return [...dom.document.head.querySelectorAll('style[data-plugin="dsh-draft-glossary"]')] as TrackedStyleElement[] },
    get appends() { return headAppends },
  }

  function makeComposer(sessionId: string, draft: string) {
    const ComposerComponent = ctx.slots.require('conversation.input.right').component
    const state = { draft, draftRev: 1, phase: 'plain' as const, occurrences: [] as [] }
    let slotMount: HTMLDivElement | null = null
    let editorEl: HTMLDivElement | null = null
    const initEditor = (node: HTMLDivElement | null) => {
      if (!node || node === editorEl) return
      editorEl = node
      Object.defineProperty(node, 'isContentEditable', { value: true, configurable: true })
      node.replaceChildren()
      if (draft) {
        const p = dom.document.createElement('p')
        p.appendChild(dom.document.createTextNode(draft))
        node.appendChild(p)
      }
    }

    function Host() {
      return h(
        'div',
        { 'data-composer-card': '' },
        h('div', { 'data-composer-input': '', ref: initEditor }),
        h('div', { 'data-slot-mount': '', ref: (node: HTMLDivElement | null) => { slotMount = node } }, h(ComposerComponent, {
          sessionId,
          useInput: (sel: (s: unknown) => unknown) => sel(state),
          useWorkspaces: () => null,
          inputActions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }), insertText: () => true },
          t: (k: string) => k,
        })),
      )
    }

    // The conversation scroll port also contains the sticky composer.
    const mounted = roots.mount(h('div', { 'data-conversation-scroll': '' }, h(Host)))
    return {
      root: {
        tags: () => (slotMount ? tagsOf(slotMount) : []),
        unmount: () => { mounted.unmount() },
      },
      get editor() { return editorEl },
    }
  }

  function makeTextReview(contextId: string, text: string) {
    const factory = ctx.slots.factory('dsh-draft-glossary.review')!.component
    const replacements: [string, string][] = []
    const events: boolean[] = []
    const field = dom.document.createElement('textarea')
    field.value = text
    const form = dom.document.createElement('form')
    form.append(field)
    dom.document.body.append(form)
    const renderReview = () => factory({
      contextId, workspaceId: null, text, read: () => field.value, t: (k: string) => k,
      editor: () => field, onReviewChange: (open: boolean) => events.push(open),
      replace(expected: string, next: string) { replacements.push([expected, next]); return true },
    })
    const mounted = roots.mount(renderReview())
    return {
      replacements, field, events,
      rerender: () => mounted.rerender(renderReview()),
      trigger: () => mounted.container.querySelector<HTMLButtonElement>('.dg-trigger')!,
      tags: () => tagsOf(mounted.container),
      unmount: () => { mounted.unmount() },
    }
  }

  async function flush() {
    for (let i = 0; i < 4; i++) {
      await roots.act(async () => {
        await new Promise(resolve => setImmediate(resolve))
      })
      await roots.act(async () => {
        for (const [id, fn] of [...timers]) { timers.delete(id); fn() }
        await new Promise(resolve => setImmediate(resolve))
      })
    }
  }

  function restore() {
    roots.unmountAll()
    ctx.disposeSync()
    ctx.assertClean()
    Object.defineProperty(dom.window, 'setTimeout', { value: origWinSetTimeout, configurable: true, writable: true })
    Object.defineProperty(dom.window, 'clearTimeout', { value: origWinClearTimeout, configurable: true, writable: true })
    for (const fn of restoreGlobals.reverse()) fn()
    dom.restore()
  }

  return { head, highlights, ctx, makeComposer, makeTextReview, act: roots.act, flush, restore }
}

async function setupHover(t: TestContext) {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'base' }])
  t.after(env.restore)
  t.after(swapGlobal('AbortController', window.AbortController))
  t.after(swapGlobal('AbortSignal', window.AbortSignal))
  t.after(swapGlobal('innerWidth', window.innerWidth))
  // jsdom provides neither popovers nor layout for the highlighted range.
  HTMLElement.prototype.showPopover = function () { this.dataset.open = '' }
  HTMLElement.prototype.hidePopover = function () { delete this.dataset.open }
  const { editor } = env.makeComposer('s1', '检查 github 上的项目')
  await env.flush()
  assert.ok(editor)
  const [range] = env.highlights.values().next().value ?? []
  assert.ok(range instanceof window.Range)
  Object.assign(range, { getClientRects: () => [new window.DOMRect(10, 30, 60, 20)] })
  const move = () => editor.dispatchEvent(Object.assign(new MouseEvent('pointermove', {
    clientX: 40, clientY: 40,
  }), { pointerType: 'mouse' }))
  const panel = () => document.querySelector('.dg-hover[data-open]')
  const chat = editor.closest('[data-conversation-scroll]')!
  return { editor, chat, move, panel, act: env.act, flush: env.flush }
}

test('chat scroll leaves a pending hover on its original timer', async t => {
  const { chat, move, panel, flush } = await setupHover(t)
  const timer = t.mock.method(window, 'setTimeout')
  move()
  assert.ok(!panel())
  chat.dispatchEvent(new Event('scroll'))
  assert.equal(timer.mock.callCount(), 1)
  await flush()
  assert.match(panel()?.textContent ?? '', /github → GitHub/u)
})

test('chat scroll preserves the open suggestion and its actions', async t => {
  const { chat, move, panel, flush, act } = await setupHover(t)
  move()
  await flush()
  const original = panel()
  assert.ok(original)
  act(() => { chat.dispatchEvent(new Event('scroll')) })
  assert.ok(panel() === original)
  const actions = original.querySelectorAll('button')
  assert.equal(actions.length, 2)
  // The popover also lives under the composer card, outside the editor.
  act(() => { original.dispatchEvent(new Event('scroll')) })
  assert.ok(panel() === original)
  act(() => { actions[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  assert.ok(!panel())
})

test('editor scroll, edits and exit cancel pending and visible suggestions', async t => {
  const { editor, move, panel, flush, act } = await setupHover(t)
  for (const [target, event] of [
    [editor, new Event('scroll')], [editor.parentElement!, new Event('scroll')],
    [editor.firstElementChild!, new Event('scroll')], [document, new Event('scroll', { bubbles: true })],
    [window, new Event('scroll')], [window, new Event('resize')],
    [editor, new Event('input')], [editor, new KeyboardEvent('keydown', { key: 'Escape' })],
    [editor, new Event('pointerdown')], [editor, new Event('pointerleave')],
  ] as const) {
    move()
    act(() => { target.dispatchEvent(event) })
    await flush()
    assert.ok(!panel(), `${event.type} should cancel the pending suggestion`)
    move()
    await flush()
    assert.ok(panel())
    act(() => { target.dispatchEvent(event) })
    await flush()
    assert.ok(!panel(), `${event.type} should close the suggestion`)
  }
})

test('mounts one static head stylesheet reused across session remounts with an inert anchor and cleans up on dispose', t => {
  const env = setupDomEnv()
  t.after(env.restore)

  assert.equal(env.head.children.length, 1)
  const styleNode = env.head.children[0]!
  assert.equal(styleNode.dataset.plugin, 'dsh-draft-glossary')
  assert.match(styleNode.textContent ?? '', /\.dg-trigger\{/u)
  assert.match(styleNode.textContent ?? '', /\.dg-review\{/u)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)

  const s1 = env.makeComposer('s1', '')
  assert.ok(s1.root.tags().includes('span[hidden]'))
  assert.ok(!s1.root.tags().includes('style'))
  s1.root.unmount()

  const s2 = env.makeComposer('s2', '')
  s2.root.unmount()
  const s3 = env.makeComposer('s3', '')

  assert.equal(env.head.children.length, 1)
  assert.ok(env.head.children[0] === styleNode)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)
  assert.equal(styleNode.fakeSheet.insertCount, 0)

  env.ctx.disposeSync()
  assert.equal(env.head.children.length, 0)
  assert.ok(!styleNode.sheet)
  s3.root.unmount()
  assert.equal(env.head.children.length, 0)
})

test('the plain-text slot previews masked references and submits only the chosen occurrences to its editor', async t => {
  const env = setupDomEnv([
    { from: 'github', to: 'GitHub', source: 'base' },
    { from: '米奥林', to: 'Miorin', source: 'global' },
  ])
  t.after(env.restore)
  const draft = '🙂 github \ufffc\ufffc 米奥林\ngithub'
  const view = env.makeTextReview('note-1', draft)
  await env.flush()
  const click = (el: HTMLButtonElement) => env.act(() => { el.click() })
  click(document.querySelector<HTMLButtonElement>('.dg-trigger')!)
  await env.flush()
  const terms = document.querySelector('.dg-review .tm-terms-text')
  assert.ok(terms, 'the plain-text editor must use the shared inline preview')
  assert.ok(view.field.parentElement?.contains(terms))
  assert.ok(!document.querySelector('[role=dialog]'))
  assert.deepEqual(view.events, [true])
  assert.equal(terms.textContent, '🙂 github→GitHub … 米奥林→Miorin\ngithub→GitHub')
  const options = terms.querySelectorAll<HTMLButtonElement>('button[data-term-start]')
  click(options[0]!)
  click(options[1]!)
  assert.deepEqual(view.replacements, [])
  click([...document.querySelectorAll<HTMLButtonElement>('.dg-review button')].find(b => b.textContent === 'apply · 2')!)
  await env.flush()
  assert.deepEqual(view.replacements, [[draft, '🙂 github \ufffc\ufffc Miorin\nGitHub']])
  assert.deepEqual(view.events, [true, false])
  assert.ok(!document.querySelector('[data-term-review]'))
})

test('review stays at its own input and closes without changing its neighbours or writing stale terms', async t => {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'base' }])
  t.after(env.restore)
  const note = env.makeTextReview('note-2', 'github')
  const other = env.makeTextReview('note-3', 'github')
  await env.flush()
  const open = () => env.act(() => { note.trigger().click() })
  open()
  const here = () => note.field.parentElement?.querySelector<HTMLElement>('[data-term-review]')
  assert.ok(here())
  const term = here()!.querySelector<HTMLButtonElement>('[data-term-start]')!
  term.focus()
  note.rerender()
  assert.deepEqual(note.events, [true])
  assert.ok(document.activeElement === term)
  assert.ok(!other.field.parentElement?.querySelector('[data-term-review]'))
  assert.deepEqual(other.events, [])
  const key = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  env.act(() => { here()!.dispatchEvent(key) })
  assert.ok(key.defaultPrevented)
  assert.ok(!here())
  assert.ok(document.activeElement === note.trigger())
  assert.equal(note.field.value, 'github')
  open()
  const apply = [...here()!.querySelectorAll('button')].find(b => b.textContent === 'apply · 1')!
  env.act(() => { apply.click(); note.field.value = 'new' })
  await env.flush()
  assert.deepEqual(note.replacements, [])
  note.unmount()
  assert.deepEqual(note.events, [true, false, true, false])
  assert.ok(!here())
  assert.equal(other.field.value, 'github')
  assert.deepEqual(other.events, [])
})

test('isolates per-editor highlights and ::highlight rules across Composer and TextReview without leaking rules', async t => {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'global' }])
  t.after(env.restore)

  const styleNode = env.head.children[0]!
  const sheet = styleNode.fakeSheet

  const c1 = env.makeComposer('s1', 'check github now')
  const c2 = env.makeComposer('s2', 'fix github typo')
  const textReview = env.makeTextReview('note-1', 'check github')
  await env.flush()

  assert.equal(env.head.children.length, 1)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)

  assert.ok(!c1.root.tags().includes('style'))
  assert.ok(!c2.root.tags().includes('style'))
  assert.ok(!textReview.tags().includes('style'))
  assert.ok(!textReview.tags().includes('span[hidden]'))
  assert.ok(textReview.tags().includes('button'))

  assert.equal(env.highlights.size, 2)
  const [name1, name2] = [...env.highlights.keys()]
  assert.notEqual(name1, name2)
  assert.match(name1, /^draft-glossary-/u)
  assert.match(name2, /^draft-glossary-/u)
  assert.equal(sheet.cssRules.length, 2)
  assert.match(sheet.cssRules[0]!.cssText, new RegExp(`^::highlight\\(${name1}\\)`, 'u'))
  assert.match(sheet.cssRules[1]!.cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  textReview.unmount()
  assert.equal(env.highlights.size, 2)
  assert.equal(sheet.cssRules.length, 2)

  c1.root.unmount()
  assert.equal(env.highlights.has(name1), false)
  assert.equal(env.highlights.has(name2), true)
  assert.equal(sheet.cssRules.length, 1)
  assert.match(sheet.cssRules[0]!.cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  c2.root.unmount()
  assert.equal(env.highlights.size, 0)
  assert.equal(sheet.cssRules.length, 0)
  assert.equal(env.head.children.length, 1)
})

test('tolerates unsupported ::highlight insertRule errors and cleans up cleanly on dispose', async t => {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'global' }])
  t.after(env.restore)
  const styleNode = env.head.children[0]!
  styleNode.fakeSheet.throwOnInsert = true

  const c1 = env.makeComposer('s1', 'check github')
  await env.flush()
  assert.equal(env.highlights.size, 1)
  assert.equal(styleNode.fakeSheet.cssRules.length, 0)

  env.ctx.disposeSync()
  assert.equal(env.head.children.length, 0)
  c1.root.unmount()
  assert.equal(env.highlights.size, 0)
})
