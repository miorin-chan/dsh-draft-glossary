import assert from 'node:assert/strict'
import { test } from 'node:test'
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

/** A test context wrapping test-kit's Cordis stand-in with a local registerFactory shim. */
function fakeContext() {
  const ctx = createTestContext()
  const factories = new Map<string, { definition: Record<string, unknown>, component: (props: Record<string, unknown>) => any }>()
  ctx.slots.registerFactory = (definition: Record<string, unknown>, component: (props: Record<string, unknown>) => any) => {
    const name = definition.name as string
    return ctx.effect(() => {
      factories.set(name, { definition, component })
      return () => { factories.delete(name) }
    })
  }
  return { ctx, factories }
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual(plugin.inject, ['locale', 'slots'])
})

test('registers its labels and releases them on unload', () => {
  const { ctx, factories } = fakeContext()
  plugin.apply(ctx)

  assert.equal(ctx.slots.has('conversation.input.right'), true)
  assert.equal(ctx.slots.has('plugins.bundle.config'), true)
  assert.equal(ctx.slots.size, 2)
  const { definition, component } = factories.get('dsh-draft-glossary.review')!
  assert.deepEqual(definition, { name: 'dsh-draft-glossary.review', scope: 'root', inline: true, locale: 'dsh-draft-glossary' })
  const key = (contextId: string, workspaceId: string | null, text: string) => component({ contextId, workspaceId, text }).key
  assert.equal(key('note', null, 'a'), key('note', null, 'b'))
  assert.notEqual(key('note', null, 'a'), key('other', null, 'a'))
  assert.notEqual(key('note', null, 'a'), key('note', 'workspace', 'a'))
  assert.ok(ctx.locale.hasNamespace('dsh-draft-glossary'), 'locale labels are registered under the plugin id')
  assertEightLocaleParity(ctx.locale.getNamespace('dsh-draft-glossary'))

  ctx.disposeSync()
  assert.equal(ctx.slots.size, 0)
  assert.equal(factories.size, 0)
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

  const ctxBundle = fakeContext()
  const roots = bundle.createRootManager()
  plugin.apply(ctxBundle.ctx)
  const h = bundle.react.createElement

  const head = {
    get children() { return [...dom.document.head.querySelectorAll('style[data-plugin="dsh-draft-glossary"]')] as TrackedStyleElement[] },
    get appends() { return headAppends },
  }

  function makeComposer(sessionId: string, draft: string) {
    const ComposerComponent = ctxBundle.ctx.slots.require('conversation.input.right').component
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

    const mounted = roots.mount(h(Host))
    return {
      root: {
        tags: () => (slotMount ? tagsOf(slotMount) : []),
        unmount: () => { mounted.unmount() },
      },
      get editor() { return editorEl },
    }
  }

  function makeTextReview(contextId: string, text: string) {
    const factory = ctxBundle.factories.get('dsh-draft-glossary.review')!.component
    const mounted = roots.mount(factory({
      contextId, workspaceId: null, text, read: () => text, replace: () => true, t: (k: string) => k,
    }))
    return {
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
    ctxBundle.ctx.disposeSync()
    ctxBundle.ctx.assertClean()
    Object.defineProperty(dom.window, 'setTimeout', { value: origWinSetTimeout, configurable: true, writable: true })
    Object.defineProperty(dom.window, 'clearTimeout', { value: origWinClearTimeout, configurable: true, writable: true })
    for (const fn of restoreGlobals.reverse()) fn()
    dom.restore()
  }

  return { head, highlights, ctxBundle, makeComposer, makeTextReview, flush, restore }
}

test('mounts one static head stylesheet reused across session remounts with an inert anchor and cleans up on dispose', t => {
  const env = setupDomEnv()
  t.after(env.restore)

  assert.equal(env.head.children.length, 1)
  const styleNode = env.head.children[0]!
  assert.equal(styleNode.dataset.plugin, 'dsh-draft-glossary')
  assert.match(styleNode.textContent ?? '', /\.dg-trigger\{/u)
  assert.match(styleNode.textContent ?? '', /\.dg-review\[role=dialog\]\{/u)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)

  // Session switches with empty drafts render only an inert <span> anchor, never <style>, and do not touch CSSOM.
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

  // Disposing the plugin removes the head stylesheet; subsequent component unmount does not throw.
  env.ctxBundle.ctx.disposeSync()
  assert.equal(env.head.children.length, 0)
  assert.ok(!styleNode.sheet)
  s3.root.unmount()
  assert.equal(env.head.children.length, 0)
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

  // Static stylesheet stays a single head element and never rewrites textContent.
  assert.equal(env.head.children.length, 1)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)

  // Neither Composer nor TextReview renders a <style>; TextReview renders no hidden anchor either.
  assert.ok(!c1.root.tags().includes('style'))
  assert.ok(!c2.root.tags().includes('style'))
  assert.ok(!textReview.tags().includes('style'))
  assert.ok(!textReview.tags().includes('span[hidden]'))
  assert.ok(textReview.tags().includes('button'))

  // Both native editors own distinct CSS.highlights keys and distinct ::highlight(...) CSSOM rules.
  assert.equal(env.highlights.size, 2)
  const [name1, name2] = [...env.highlights.keys()]
  assert.notEqual(name1, name2)
  assert.match(name1, /^draft-glossary-/u)
  assert.match(name2, /^draft-glossary-/u)
  assert.equal(sheet.cssRules.length, 2)
  assert.match(sheet.cssRules[0]!.cssText, new RegExp(`^::highlight\\(${name1}\\)`, 'u'))
  assert.match(sheet.cssRules[1]!.cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  // Unmounting TextReview leaves both Composers' highlights and CSS rules intact.
  textReview.unmount()
  assert.equal(env.highlights.size, 2)
  assert.equal(sheet.cssRules.length, 2)

  // Unmounting Composer 1 removes only Composer 1's highlight and CSS rule; Composer 2 stays intact.
  c1.root.unmount()
  assert.equal(env.highlights.has(name1), false)
  assert.equal(env.highlights.has(name2), true)
  assert.equal(sheet.cssRules.length, 1)
  assert.match(sheet.cssRules[0]!.cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  // Unmounting Composer 2 cleans up the remaining highlight and rule without leaking any rules.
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

  // Disposing while a Composer is active removes the head stylesheet cleanly.
  env.ctxBundle.ctx.disposeSync()
  assert.equal(env.head.children.length, 0)
  c1.root.unmount()
  assert.equal(env.highlights.size, 0)
})
