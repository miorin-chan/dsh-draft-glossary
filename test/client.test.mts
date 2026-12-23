import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'

/** Capture the module registration the browser module loader would receive. */
let registration
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      registration = entry
    },
  },
}
await import('../client.js')

assert.equal(registration.id, '@miorin/dsh-draft-glossary')
const load = createRequire(import.meta.url)
const plugin = registration.factory((name: string) => name === '@deepseek-ai/dsh-client-ui-primitives' ? {} : load(name))

/** A minimal host: recorded effects and a locale service with a real dispose. */
function fakeContext() {
  const effects = []
  const registered = new Map()
  const slots = new Set<string>()
  const slotComponents = new Map<string, (props: Record<string, unknown>) => unknown>()
  const factories = new Map()
  const ctx = {
    slots: {
      inject(name, register) {
        slots.add(name)
        register()
        effects.push({ dispose: () => { slots.delete(name); slotComponents.delete(name) } })
      },
      register({ name }, component) {
        assert.ok(slots.has(name))
        if (component) slotComponents.set(name, component)
      },
      registerFactory(definition, component) {
        factories.set(definition.name, { definition, component })
        effects.push({ dispose: () => factories.delete(definition.name) })
      },
    },
    effect(install, label) {
      const dispose = install()
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace, labels) {
        registered.set(namespace, labels)
        return () => {
          registered.delete(namespace)
        }
      },
    },
  }
  return { ctx, effects, registered, slots, slotComponents, factories }
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual(plugin.inject, ['locale', 'slots'])
})

test('registers its labels and releases them on unload', () => {
  const { ctx, effects, registered, slots, factories } = fakeContext()
  plugin.apply(ctx)

  assert.deepEqual([...slots], ['conversation.input.right', 'plugins.bundle.config'])
  const { definition, component } = factories.get('dsh-draft-glossary.review')
  assert.deepEqual(definition, { name: 'dsh-draft-glossary.review', scope: 'root', inline: true, locale: 'dsh-draft-glossary' })
  const key = (contextId: string, workspaceId: string | null, text: string) => component({ contextId, workspaceId, text }).key
  assert.equal(key('note', null, 'a'), key('note', null, 'b'))
  assert.notEqual(key('note', null, 'a'), key('other', null, 'a'))
  assert.notEqual(key('note', null, 'a'), key('note', 'workspace', 'a'))
  assert.ok(registered.has('dsh-draft-glossary'), 'locale labels are registered under the plugin id')
  assert.equal(Object.keys(registered.get('dsh-draft-glossary')).length, 8, 'every locale has labels')

  for (const effect of effects) effect.dispose()
  assert.equal(slots.size, 0)
  assert.equal(factories.size, 0)
  assert.equal(registered.has('dsh-draft-glossary'), false, 'disposing removes the locale namespace')
})

/** Minimal synchronous React hook runner to exercise Composer and TextReview from client.js. */
function createMiniReact() {
  const Fragment = Symbol('Fragment')
  let nextId = 0
  interface Effect { deps?: unknown[], fn: () => unknown, cleanup?: () => void, pending?: boolean }
  interface Instance {
    fn: (props: Record<string, unknown>) => unknown
    key: unknown
    id: string
    schedule: () => void
    states: unknown[]
    refs: { current: unknown }[]
    memos: { deps?: unknown[], value: unknown }[]
    layoutEffects: Effect[]
    effects: Effect[]
    children: Instance[]
    anchorRefs: { current: unknown }[]
    tags: string[]
  }
  let current: Instance | null = null
  let sIdx = 0, rIdx = 0, mIdx = 0, lIdx = 0, eIdx = 0
  const changed = (a?: unknown[], b?: unknown[]) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]))
  const recordEffect = (list: Effect[], idx: number, fn: () => unknown, deps?: unknown[]) => {
    const prev = list[idx]
    if (!prev) list[idx] = { deps, fn, pending: true }
    else if (changed(prev.deps, deps)) { prev.cleanup?.(); prev.cleanup = undefined; prev.deps = deps; prev.fn = fn; prev.pending = true }
  }
  const ReactStub = {
    Fragment,
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      return { type, key: props?.key ?? null, props: { ...props, children: children.length <= 1 ? children[0] : children } }
    },
    useId: () => current!.id,
    useState<T>(init?: T | (() => T)) {
      const inst = current!, idx = sIdx++
      if (!(idx in inst.states)) inst.states[idx] = typeof init === 'function' ? (init as () => T)() : init
      return [inst.states[idx] as T, (next: T | ((prev: T) => T)) => {
        const value = typeof next === 'function' ? (next as (prev: T) => T)(inst.states[idx] as T) : next
        if (!Object.is(inst.states[idx], value)) { inst.states[idx] = value; inst.schedule() }
      }] as const
    },
    useRef<T>(init?: T) {
      const inst = current!, idx = rIdx++
      return (inst.refs[idx] ??= { current: init }) as { current: T }
    },
    useMemo<T>(factory: () => T, deps?: unknown[]) {
      const inst = current!, idx = mIdx++
      if (!(idx in inst.memos) || changed(inst.memos[idx].deps, deps)) inst.memos[idx] = { deps, value: factory() }
      return inst.memos[idx].value as T
    },
    useLayoutEffect: (fn: () => unknown, deps?: unknown[]) => recordEffect(current!.layoutEffects, lIdx++, fn, deps),
    useEffect: (fn: () => unknown, deps?: unknown[]) => recordEffect(current!.effects, eIdx++, fn, deps),
  }
  const jsx = (type: unknown, props: Record<string, unknown>, key?: unknown) =>
    ({ type, key: key ?? props?.key ?? null, props: props ?? {} })

  function mountRoot(renderElement: () => unknown, anchorNode?: unknown) {
    let root: Instance | null = null, mounted = true, queued = false
    const schedule = () => {
      if (!mounted || queued) return
      queued = true
      queueMicrotask(() => { queued = false; rerender() })
    }
    const make = (fn: Instance['fn'], key: unknown): Instance => ({
      fn, key, id: `:r${++nextId}:`, schedule,
      states: [], refs: [], memos: [], layoutEffects: [], effects: [], children: [], anchorRefs: [], tags: [],
    })
    const unmount = (inst: Instance) => {
      for (const child of inst.children) unmount(child)
      for (const eff of [...inst.layoutEffects, ...inst.effects]) { eff.cleanup?.(); eff.cleanup = undefined }
      for (const ref of inst.anchorRefs) ref.current = null
    }
    const flush = (inst: Instance) => {
      for (const child of inst.children) flush(child)
      for (const eff of [...inst.layoutEffects, ...inst.effects]) {
        if (eff.pending) { eff.pending = false; const drop = eff.fn(); eff.cleanup = typeof drop === 'function' ? drop as () => void : undefined }
      }
    }
    const walk = (node: unknown, prev: Instance[], next: Instance[], owner: Instance) => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { for (const child of node) walk(child, prev, next, owner); return }
      const el = node as { type: unknown, key: unknown, props?: Record<string, unknown> }
      if (el.type === Fragment) { walk(el.props?.children, prev, next, owner); return }
      if (typeof el.type === 'string') {
        owner.tags.push(el.props?.hidden ? `${el.type}[hidden]` : el.type)
        if (el.type === 'span' && el.props?.hidden && el.props.ref && typeof el.props.ref === 'object') {
          const ref = el.props.ref as { current: unknown }
          ref.current = anchorNode ?? null
          owner.anchorRefs.push(ref)
        }
        walk(el.props?.children, prev, next, owner)
        return
      }
      if (typeof el.type === 'function') {
        const idx = prev.findIndex(c => c.fn === el.type && Object.is(c.key, el.key))
        const child = idx >= 0 ? prev.splice(idx, 1)[0] : make(el.type as Instance['fn'], el.key)
        next.push(child)
        render(child, el.props ?? {})
      }
    }
    const render = (inst: Instance, props: Record<string, unknown>) => {
      const saved = [current, sIdx, rIdx, mIdx, lIdx, eIdx] as const
      current = inst; sIdx = rIdx = mIdx = lIdx = eIdx = 0
      const prev = [...inst.children]
      inst.children = []; inst.anchorRefs = []; inst.tags = []
      const output = inst.fn(props)
      ;[current, sIdx, rIdx, mIdx, lIdx, eIdx] = saved
      walk(output, prev, inst.children, inst)
      for (const stale of prev) unmount(stale)
    }
    function rerender() {
      if (!mounted) return
      const el = renderElement() as { type: Instance['fn'], key: unknown, props: Record<string, unknown> }
      if (!root || root.fn !== el.type || !Object.is(root.key, el.key)) {
        if (root) unmount(root)
        root = make(el.type, el.key)
      }
      render(root, el.props ?? {})
      flush(root)
    }
    rerender()
    return {
      tags: () => {
        const out: string[] = []
        const collect = (inst: Instance | null) => { if (!inst) return; out.push(...inst.tags); for (const c of inst.children) collect(c) }
        collect(root)
        return out
      },
      unmount() { if (mounted) { mounted = false; if (root) { unmount(root); root = null } } },
    }
  }
  return { ReactStub, jsxRuntime: { Fragment, jsx, jsxs: jsx }, mountRoot }
}

class FakeText {
  data: string
  ownerDocument: unknown
  constructor(data: string, ownerDocument: unknown) { this.data = data; this.ownerDocument = ownerDocument }
}

class FakeHTMLElement extends EventTarget {
  tagName = 'DIV'
  isContentEditable = false
  childNodes: unknown[] = []
  previousSibling: unknown = null
  #queries = new Map<string, unknown>()
  #ancestors = new Map<string, unknown>()
  setClosest(selector: string, target: unknown) { this.#ancestors.set(selector, target); return this }
  setQuery(selector: string, target: unknown) { this.#queries.set(selector, target); return this }
  closest(selector: string) { return this.#ancestors.get(selector) ?? null }
  querySelector(selector: string) { return this.#queries.get(selector) ?? null }
  hasAttribute() { return false }
  matches() { return false }
}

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

class FakeStyleElement {
  dataset: Record<string, string> = {}
  parent: FakeHead | null = null
  sheet: FakeCSSStyleSheet | null = null
  writes = 0
  #text = ''
  get textContent() { return this.#text }
  set textContent(value: string) { this.writes++; this.#text = value }
  remove() {
    if (!this.parent) return
    const idx = this.parent.children.indexOf(this)
    if (idx >= 0) this.parent.children.splice(idx, 1)
    this.parent = null
    this.sheet = null
  }
}

class FakeHead {
  children: FakeStyleElement[] = []
  appends = 0
  appendChild(node: FakeStyleElement) {
    this.appends++
    node.parent = this
    node.sheet = new FakeCSSStyleSheet()
    this.children.push(node)
    return node
  }
}

class FakeHighlight extends Set<unknown> {}

function setupDomEnv(rules: { from: string, to: string, source: 'global' | 'workspace' | 'base' }[] = []) {
  const mini = createMiniReact()
  const head = new FakeHead()
  const highlights = new Map<string, FakeHighlight>()
  const timers = new Map<number, () => void>()
  let timerId = 0

  const fakeWindow = Object.assign(new EventTarget(), {
    __ModuleLoader__: globalThis.window.__ModuleLoader__,
    setTimeout(fn: () => void) { const id = ++timerId; timers.set(id, fn); return id },
    clearTimeout(id: number) { timers.delete(id) },
  })
  const fakeDocument = {
    baseURI: 'http://localhost/',
    head,
    createElement(tag: string) {
      assert.equal(tag, 'style')
      return new FakeStyleElement()
    },
    createRange() {
      let startNode: FakeText, startOffset = 0, endOffset = 0
      return {
        setStart(node: FakeText, offset: number) { startNode = node; startOffset = offset },
        setEnd(_node: FakeText, offset: number) { endOffset = offset },
        toString() { return startNode.data.slice(startOffset, endOffset) },
      }
    },
  }
  const primitives = {
    Button: (p: Record<string, unknown>) => p.children ?? null,
    Checkbox: () => null,
    Modal: () => null,
    Toast: () => null,
    Tooltip: (p: Record<string, unknown>) => p.children ?? null,
  }
  const domPlugin = registration.factory((name: string) => {
    if (name === 'react') return mini.ReactStub
    if (name === 'react/jsx-runtime') return mini.jsxRuntime
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    return load(name)
  })
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    Text: globalThis.Text,
    HTMLElement: globalThis.HTMLElement,
    Highlight: globalThis.Highlight,
    CSS: globalThis.CSS,
    fetch: globalThis.fetch,
    BroadcastChannel: globalThis.BroadcastChannel,
  }
  Object.assign(globalThis, {
    window: fakeWindow,
    document: fakeDocument,
    Text: FakeText,
    HTMLElement: FakeHTMLElement,
    Highlight: FakeHighlight,
    CSS: { highlights },
    BroadcastChannel: undefined,
    fetch: async () => new Response(JSON.stringify({ workspaceId: null, version: 'v1', rules, baseEnabled: true }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }),
  })
  const ctxBundle = fakeContext()
  domPlugin.apply(ctxBundle.ctx)

  function makeComposer(sessionId: string, draft: string) {
    const editor = new FakeHTMLElement()
    editor.isContentEditable = true
    if (draft) {
      const paragraph = new FakeHTMLElement()
      paragraph.childNodes = [new FakeText(draft, fakeDocument)]
      editor.childNodes = [paragraph]
    }
    const card = new FakeHTMLElement().setQuery('[data-composer-input]', editor)
    const anchor = new FakeHTMLElement().setClosest('[data-composer-card]', card)
    const composerSlot = ctxBundle.slotComponents.get('conversation.input.right')!
    const root = mini.mountRoot(() => composerSlot({
      sessionId,
      useInput: (sel: (s: unknown) => unknown) => sel({ draft, draftRev: 1, phase: 'plain', occurrences: [] }),
      useWorkspaces: () => null,
      inputActions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }), insertText: () => true },
      t: (k: string) => k,
    }), anchor)
    return { root, editor, anchor }
  }

  function makeTextReview(contextId: string, text: string) {
    const factory = ctxBundle.factories.get('dsh-draft-glossary.review').component
    return mini.mountRoot(() => factory({
      contextId, workspaceId: null, text, read: () => text, replace: () => true, t: (k: string) => k,
    }))
  }

  async function flush() {
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => setImmediate(resolve))
      for (const [id, fn] of [...timers]) { timers.delete(id); fn() }
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  function restore() {
    for (const effect of ctxBundle.effects) effect.dispose()
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k]
      else (globalThis as Record<string, unknown>)[k] = v
    }
  }

  return { head, highlights, ctxBundle, makeComposer, makeTextReview, flush, restore }
}

test('mounts one static head stylesheet reused across session remounts with an inert anchor and cleans up on dispose', t => {
  const env = setupDomEnv()
  t.after(env.restore)

  assert.equal(env.head.children.length, 1)
  const styleNode = env.head.children[0]
  assert.equal(styleNode.dataset.plugin, 'dsh-draft-glossary')
  assert.match(styleNode.textContent, /\.dg-trigger\{/u)
  assert.match(styleNode.textContent, /\.dg-review\[role=dialog\]\{/u)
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
  assert.equal(env.head.children[0], styleNode)
  assert.equal(env.head.appends, 1)
  assert.equal(styleNode.writes, 1)
  assert.equal(styleNode.sheet!.insertCount, 0)

  // Disposing the plugin removes the head stylesheet; subsequent component unmount does not throw.
  for (const effect of env.ctxBundle.effects) effect.dispose()
  assert.equal(env.head.children.length, 0)
  assert.equal(styleNode.sheet, null)
  s3.root.unmount()
  assert.equal(env.head.children.length, 0)
})

test('isolates per-editor highlights and ::highlight rules across Composer and TextReview without leaking rules', async t => {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'global' }])
  t.after(env.restore)

  const styleNode = env.head.children[0]
  const sheet = styleNode.sheet!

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
  assert.match(sheet.cssRules[0].cssText, new RegExp(`^::highlight\\(${name1}\\)`, 'u'))
  assert.match(sheet.cssRules[1].cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  // Unmounting TextReview leaves both Composers' highlights and CSS rules intact.
  textReview.unmount()
  assert.equal(env.highlights.size, 2)
  assert.equal(sheet.cssRules.length, 2)

  // Unmounting Composer 1 removes only Composer 1's highlight and CSS rule; Composer 2 stays intact.
  c1.root.unmount()
  assert.equal(env.highlights.has(name1), false)
  assert.equal(env.highlights.has(name2), true)
  assert.equal(sheet.cssRules.length, 1)
  assert.match(sheet.cssRules[0].cssText, new RegExp(`^::highlight\\(${name2}\\)`, 'u'))

  // Unmounting Composer 2 cleans up the remaining highlight and rule without leaking any rules.
  c2.root.unmount()
  assert.equal(env.highlights.size, 0)
  assert.equal(sheet.cssRules.length, 0)
  assert.equal(env.head.children.length, 1)
})

test('tolerates unsupported ::highlight insertRule errors and cleans up cleanly on dispose', async t => {
  const env = setupDomEnv([{ from: 'github', to: 'GitHub', source: 'global' }])
  t.after(env.restore)
  const styleNode = env.head.children[0]
  styleNode.sheet!.throwOnInsert = true

  const c1 = env.makeComposer('s1', 'check github')
  await env.flush()
  assert.equal(env.highlights.size, 1)
  assert.equal(styleNode.sheet!.cssRules.length, 0)

  // Disposing while a Composer is active removes the head stylesheet cleanly.
  for (const effect of env.ctxBundle.effects) effect.dispose()
  assert.equal(env.head.children.length, 0)
  c1.root.unmount()
  assert.equal(env.highlights.size, 0)
})
