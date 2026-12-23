import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve as absolute } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { applyPatches, spacedAcronymsMorphism } from '@miorin/text-morphisms/core'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  glossaryRoute, glossaryTool, openGlossary, registerGlossary,
  type GlossaryVersion, type GlossaryView, type ResolvedGlossary,
} from '../lib/glossary-host.js'
import { bundledGlossary } from '../lib/glossary-source.js'
import { compileTerms, type Example, type Rule } from '@miorin/text-morphisms/glossary'

type Store = Pick<Awaited<ReturnType<typeof openGlossary>>, 'run'>
type Schema = { parse(value: unknown): unknown }
interface FixtureSpec {
  name: string
  version: number
  global: { initial: unknown, schema: Schema }
  tables: { workspaces: { valueSchema: Schema } }
}

function fixture(t: TestContext, seed?: { global: unknown, workspaces: Record<string, unknown> }) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const spaces = [
    { id: 'a', title: 'Same', path: '/a', sessionIds: ['sa'] },
    { id: 'b', title: 'Same', path: '/b', sessionIds: ['sb'] },
  ]
  const records = new Map(Object.entries(seed?.workspaces ?? {}))
  let global = seed?.global
  const state = { rejectWrite: false, rejectRead: false, locked: false, opens: 0, closes: 0, writes: 0 }
  ctx.provide('workspaceRegistry', { list: () => spaces, get: (id: string) => spaces.find(s => s.id === id) })
  ctx.provide('sessionPersistence', { stat: async (id: string) => id === 'single' ? { header: { id } } : undefined })
  ctx.provide('sandboxPolicy', { resolve: ({ session }: { session: { mode: string } }) => ({ mode: session.mode }) })
  ctx.provide('storageDomain', { async open(spec: FixtureSpec) {
    assert.equal(spec.name, 'qwen3_glossary')
    assert.equal(spec.version, 1)
    assert.deepEqual(Object.keys(spec.tables), ['workspaces'])
    state.opens++
    if (state.locked) throw Error('already-open')
    const parser = spec.tables.workspaces.valueSchema
    for (const [key, value] of records) records.set(key, parser.parse(value))
    global = global === undefined ? spec.global.initial : spec.global.schema.parse(global)
    return {
      global: {
        get() {
          if (state.rejectRead) throw Error('read failed')
          return global
        },
        async set(value: unknown) {
          if (state.rejectWrite) throw Error('disk full')
          global = spec.global.schema.parse(value)
          state.writes++
        },
      },
      table(name: string) {
        assert.equal(name, 'workspaces')
        return {
          get: (key: string) => records.get(key),
          async put(key: string, value: unknown) {
            if (state.rejectWrite) throw Error('disk full')
            records.set(key, parser.parse(value))
            state.writes++
          },
        }
      },
      async close() { state.closes++ },
    }
  } })
  return { ctx, spaces, state }
}

async function view(store: Store, input: unknown): Promise<GlossaryView> {
  const result = await store.run(input)
  assert.ok('base' in result)
  return result
}

const list = (store: Store, workspaceId: string | null = null) => view(store, { action: 'list', workspaceId })
async function save(store: Store, workspaceId: string | null, rules: Rule[]) {
  return view(store, { action: 'save', workspaceId, rules, version: (await list(store, workspaceId)).version })
}
async function saveExamples(store: Store, workspaceId: string | null, examples: Example[], excludedExamples: string[] = []) {
  const { version } = await list(store, workspaceId)
  return view(store, { action: 'saveExamples', workspaceId, version, examples, excludedExamples })
}
const pin = (text: string): Example => ({ text, pinned: true })
const exampleRequest = (sessionId: string, workspaceId?: string) => ({ sessionId, workspaceId, acronyms: false, references: false, examples: true })
async function resolve(store: Store, sessionId: string): Promise<ResolvedGlossary> {
  const result = await store.run({ action: 'resolve', sessionId })
  assert.ok('rules' in result && !('base' in result))
  return result
}
function check(store: Store, sessionId: string, { workspaceId, version }: GlossaryVersion) {
  return store.run({ action: 'check', sessionId, workspaceId, version })
}
const term = (from: string, to: string | null): Rule => ({ from, to })
const standard = (text: string) => term(text, text)
const event = 'miorin/glossary/resolve'
const referenceRequest = (sessionId: string, workspaceId?: string) => ({ sessionId, workspaceId, acronyms: false, references: true })
async function references(store: Awaited<ReturnType<typeof openGlossary>>, sessionId: string) {
  const result = await store.resolve(referenceRequest(sessionId), new AbortController().signal)
  assert.ok(result.references)
  assert.equal('acronyms' in result, false)
  return result.references
}
const endpoint = 'http://localhost/api/draft-glossary'
const request = (body: unknown, type = 'application/json') => new Request(endpoint, {
  method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(body),
})
function execution(mode = 'danger-full-access', id = 'sa', signal = new AbortController().signal) {
  const session: { id: string, mode?: string } = { id, mode }
  return { agent: { session }, signal } as ToolRunContext
}

test('takes over the original v1 records and two-source snapshot without rewriting them', async t => {
  const { software, ai } = bundledGlossary()
  software.version = '9.2.0'
  software.words.legacytool = 'LegacyTool'
  const global = { rev: 'old-global', enabled: false, rules: [term('ios', 'Ios')], snapshot: { software, ai } }
  const workspace = { rev: 'old-workspace', rules: [term('ios', 'IOS'), term('github', null)] }
  const { ctx, state } = fixture(t, { global, workspaces: { a: workspace } })
  const store = await openGlossary(ctx)
  const original = await list(store)
  assert.deepEqual(original.rules, global.rules)
  assert.equal(original.base.enabled, false)
  assert.match(original.base.name, /CasePolice 9\.2\.0/)
  const a = await list(store, 'a')
  assert.deepEqual(a.rules, workspace.rules)
  for (const item of [original, a]) {
    assert.deepEqual([item.examples, item.globalExamples, item.excludedExamples], [[], [], []])
  }
  assert.deepEqual(JSON.parse(a.version), ['a', original.base.name, global.rev, workspace.rev])
  assert.equal(state.writes, 0)
  await store.run({ action: 'base', workspaceId: null, enabled: true, version: original.version })
  await store.close()
  const reopened = await openGlossary(ctx)
  const text = 'ios github legacytool ip 地址和单元侧试'
  const corrections = async (id: string) => compileTerms((await resolve(reopened, id)).rules).scan(text).matches.map(r => r.to)
  assert.deepEqual(await corrections('sa'), ['IOS', 'LegacyTool', 'IP 地址', '单元测试'])
  assert.deepEqual(await corrections('sb'), ['Ios', 'GitHub', 'LegacyTool', 'IP 地址', '单元测试'])
  await reopened.close()
})

test('standalone editors resolve and recheck an explicit workspace without inferring a session', async t => {
  const { ctx, spaces } = fixture(t)
  const store = await openGlossary(ctx)
  await save(store, null, [term('github', 'Github')])
  await save(store, 'a', [term('github', null)])
  const read = (workspaceId: unknown) => store.run({ action: 'resolve', sessionId: '', workspaceId })
  const a = await read('a')
  assert.deepEqual(a, await resolve(store, 'sa'))
  assert.deepEqual(await read(null), await resolve(store, 'single'))
  await assert.rejects(read(undefined), { code: 'invalid' })
  await assert.rejects(read('/a'), { code: 'invalid' })
  await assert.rejects(read('unknown'), { code: 'changed' })
  await check(store, '', a)
  await assert.rejects(check(store, '', { ...a, workspaceId: 'b' }), { code: 'changed' })
  await save(store, 'a', [])
  await assert.rejects(check(store, '', a), { code: 'changed' })
  spaces.shift()
  await assert.rejects(read('a'), { code: 'changed' })
  await store.close()
})

test('workspaces inherit global spellings, isolate overrides, mask and restore across reopens', async t => {
  const { ctx, spaces } = fixture(t)
  let store = await openGlossary(ctx)
  const initial = await resolve(store, 'sa')
  const global = await save(store, null, [term('ios', 'Ios'), term('Deep Seek Harness', 'DeepSeek Harness')])
  await assert.rejects(check(store, 'sa', initial), { code: 'changed' })
  await save(store, 'a', [term('ios', 'IOS'), term('github', null)])
  await save(store, 'b', [term('apple', 'Apple')])
  spaces[0].title = 'New Title'
  await store.close()
  store = await openGlossary(ctx)
  const a = await resolve(store, 'sa'), b = await resolve(store, 'sb')
  const draft = 'ios 和 github 上的 Deep Seek Harness、apple。'
  const corrected = (result: ResolvedGlossary) => compileTerms(result.rules).scan(draft).matches.map(rule => rule.to)
  assert.deepEqual(corrected(a), ['IOS', 'DeepSeek Harness'])
  assert.deepEqual(corrected(b), ['Ios', 'GitHub', 'DeepSeek Harness', 'Apple'])
  assert.deepEqual(corrected(await resolve(store, 'single')), ['Ios', 'GitHub', 'DeepSeek Harness'])
  assert.ok(!a.rules.some(rule => rule.from === 'apple'))
  await check(store, 'sa', a)
  await assert.rejects(check(store, 'sb', a), { code: 'changed' })
  await save(store, 'a', [])
  await assert.rejects(check(store, 'sa', a), { code: 'changed' })
  assert.deepEqual(corrected(await resolve(store, 'sa')), ['Ios', 'GitHub', 'DeepSeek Harness'])
  await store.run({ action: 'base', workspaceId: null, enabled: false, version: global.version })
  assert.deepEqual(corrected(await resolve(store, 'sb')), ['Ios', 'DeepSeek Harness', 'Apple'])
  await assert.rejects(check(store, 'sb', b), { code: 'changed' })
  await assert.rejects(resolve(store, 'absent'), { code: 'unavailable' })
  spaces[1].sessionIds.push('sa')
  await assert.rejects(resolve(store, 'sa'), { code: 'unavailable' })
  spaces.shift()
  await assert.rejects(list(store, 'a'), { code: 'changed' })
  await store.close()
})

test('parallel writes, pending updates, failed storage and malformed requests preserve user choices', async t => {
  const { ctx, state } = fixture(t)
  let finish!: () => void
  const store = await openGlossary(ctx, previous => new Promise(resolve => { finish = () => resolve(previous) }))
  const route = glossaryRoute(store)
  assert.equal(route.path, new URL(endpoint).pathname)
  assert.deepEqual(route.methods, ['POST'])
  const post = (body: unknown, type?: string) => route.fetch(request(body, type))
  const version = (await list(store)).version
  const command = { action: 'save', version, workspaceId: null, rules: [term('ios', 'Ios')] }
  assert.equal((await post(command, 'text/plain')).status, 415)
  const duplicate = await post({ ...command, rules: [term('foo', 'Bar'), term('Foo', null)] })
  assert.equal(duplicate.status, 400)
  assert.deepEqual(await duplicate.json(), { error: 'duplicate' })
  assert.equal((await post({ action: 'base', workspaceId: 'a', enabled: false, version })).status, 400)
  assert.equal((await post({ action: 'base', workspaceId: null, enabled: 'no', version })).status, 400)
  assert.equal((await post({ action: 'update', workspaceId: 'b', version })).status, 400)
  assert.equal((await post(null)).status, 400)
  assert.equal(state.writes, 0)
  const waiting = post({ action: 'update', version, workspaceId: null })
  const results = await Promise.all([post(command), post({ ...command, rules: [] })])
  assert.deepEqual(results.map(r => r.status), [200, 409])
  assert.equal(results[0].headers.get('cache-control'), 'no-store')
  finish()
  assert.equal((await waiting).status, 409)
  const saved = await list(store)
  state.rejectWrite = true
  assert.equal((await post({ ...command, version: saved.version, rules: [] })).status, 503)
  assert.deepEqual(await list(store), saved)
  await store.close()
})

test('installing a release keeps personal spellings, masks and the disabled setting across restarts', async t => {
  const { ctx } = fixture(t)
  const store = await openGlossary(ctx, async previous => {
    const next = structuredClone(previous)
    next.software.version = '9.3.0'
    next.software.words.futuretool = 'FutureTool'
    return next
  })
  const global = await save(store, null, [term('github', 'Github')])
  await save(store, 'a', [term('qwen', null)])
  const off = await store.run({ action: 'base', enabled: false, workspaceId: null, version: global.version })
  const before = await resolve(store, 'sa')
  const tool = glossaryTool(ctx, store)
  const result = JSON.parse(await tool.execute({ action: 'update', scope: 'global', version: off.version }, execution()))
  assert.equal(result.base.enabled, false)
  assert.match(result.base.name, /9\.3\.0/)
  await assert.rejects(check(store, 'sa', before), { code: 'changed' })
  await store.close()
  const reopened = await openGlossary(ctx)
  assert.deepEqual((await list(reopened)).base, result.base)
  assert.deepEqual((await list(reopened)).rules, global.rules)
  await reopened.run({ action: 'base', enabled: true, workspaceId: null, version: result.version })
  const effective = compileTerms((await resolve(reopened, 'sa')).rules)
  assert.deepEqual(effective.scan('github qwen futuretool').matches.map(x => x.to), ['Github', 'FutureTool'])
  await reopened.close()
})

test('workspace queries stay local and no approval service means no writes or global reads', async t => {
  const { ctx } = fixture(t)
  const store = await openGlossary(ctx)
  const tool = glossaryTool(ctx, store)
  assert.equal(tool.name, 'draft_glossary')
  const call = async (args: object, mode?: string, id?: string) =>
    JSON.parse(await tool.execute({ scope: 'workspace', ...args }, execution(mode, id)))
  await save(store, null, [term('Personal', 'Private')])
  const scoped = await call({ action: 'list', query: 'Personal' }, 'workspace-write')
  assert.deepEqual(Object.keys(scoped).sort(), ['rules', 'selected', 'version'])
  assert.deepEqual(scoped.rules, [])
  await assert.rejects(call({ action: 'list', scope: 'global' }, 'read-only'), { code: 'denied' })
  await assert.rejects(call({ action: 'list' }, undefined, 'single'), { code: 'unavailable' })
  const mixed = await call({ action: 'list', query: 'IP 地址' })
  assert.deepEqual(mixed.inherited.map((item: Rule) => item.to), ['IP地址'])
  const { version } = await call({ action: 'list' })
  const put = { action: 'put', version, from: 'Git Hub', to: 'GitHub' }
  await assert.rejects(call(put, 'workspace-write'), { code: 'denied' })
  await assert.rejects(call({ ...put, query: 1 }), { code: 'invalid' })
  assert.deepEqual((await list(store, 'a')).rules, [])
  const added = await call(put)
  assert.deepEqual(added.rules, (await list(store, 'a')).rules)
  assert.deepEqual((await list(store, 'b')).rules, [])
  await assert.rejects(call({ action: 'remove', version, from: 'Git Hub' }), { code: 'changed' })
  const muted = await call({ action: 'disable', version: added.version, from: 'GitHub' })
  assert.equal(muted.rules[1].to, null)
  assert.deepEqual((await call({ action: 'remove', version: muted.version, from: 'GitHub' })).rules, added.rules)
  await store.close()
})

test('only one approval grants the exact edit, with a fresh decision for each write and global read', async t => {
  const { ctx, state } = fixture(t)
  const requests: Array<{ toolName: string, signal: AbortSignal, displayReason: Record<string, string> }> = []
  let decision = 'allowed-once'
  ctx.provide('approval', { async request(req: typeof requests[number]) { requests.push(req); return decision } })
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  const tool = glossaryTool(ctx, store)
  const call = async (args: object) => JSON.parse(await tool.execute({ scope: 'workspace', ...args }, execution('workspace-write', 'sa', t.signal)))
  const { version } = await call({ action: 'list' })
  assert.equal(requests.length, 0)
  const added = await call({ action: 'put', version, from: '绘画', to: '会话' })
  assert.deepEqual(added.rules, [term('绘画', '会话')])
  assert.equal(requests[0].toolName, 'draft_glossary')
  assert.equal(requests[0].signal, t.signal)
  assert.match(requests[0].displayReason.zh, /当前工作区.*绘画 → 会话/)
  for (decision of ['rejected', 'cancelled', 'unavailable']) {
    await assert.rejects(call({ action: 'remove', from: '绘画', version: added.version }), { code: 'denied' })
  }
  decision = 'allowed-once'
  const global = await call({ action: 'list', scope: 'global' })
  await call({ action: 'put', scope: 'global', version: global.version, from: 'Atlas' })
  assert.equal(requests.length, 6)
  assert.match(requests[5].displayReason.zh, /个人全局.*Atlas/)
  assert.equal(state.writes, 2)
  assert.deepEqual((await list(store, 'a')).rules, added.rules)
})

test('a moved session, stale version or cancellation invalidates an outstanding approval', async t => {
  const { ctx, spaces, state } = fixture(t)
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  const tool = glossaryTool(ctx, store)
  const controller = new AbortController()
  let during = async () => { controller.abort() }
  ctx.provide('approval', { async request() { await during(); return 'allowed-once' } })
  const call = async (signal = t.signal) => tool.execute({ action: 'put', scope: 'workspace',
    version: (await list(store, 'a')).version, from: 'Atlas' }, execution('workspace-write', 'sa', signal))
  await assert.rejects(call(controller.signal), { name: 'AbortError' })
  during = async () => { await save(store, 'a', [standard('Other')]) }
  await assert.rejects(call(), { code: 'changed' })
  during = async () => { spaces[0].sessionIds = []; spaces[1].sessionIds.push('sa') }
  await assert.rejects(call(), { code: 'changed' })
  assert.equal(state.writes, 1)
  assert.deepEqual((await list(store, 'a')).rules, [standard('Other')])
  assert.deepEqual((await list(store, 'b')).rules, [])
})

test('only an absent provider yields undefined, including while services or storage are unavailable', async t => {
  const empty = new Context()
  t.after(() => empty.fiber.dispose())
  const request = referenceRequest('sa')
  assert.equal(await empty.serial(event, request, t.signal), undefined)
  const mounted = await empty.plugin(registerGlossary)
  await assert.rejects(empty.serial(event, request, t.signal), { code: 'unavailable' })
  await mounted.dispose()
  assert.equal(await empty.serial(event, request, t.signal), undefined)

  const { ctx, state } = fixture(t, { global: { rev: 'g', enabled: false, rules: [] }, workspaces: {} })
  const plugin = await ctx.plugin(registerGlossary)
  const lookup = () => ctx.serial(event, { ...request, acronyms: true, references: false }, t.signal)
  assert.equal(state.opens, 0)
  state.locked = true
  await assert.rejects(lookup(), { code: 'unavailable' })
  state.locked = false
  const result = await lookup()
  assert.ok(result?.acronyms)
  assert.deepEqual(result.acronyms.entries, [])
  assert.equal('references' in result, false)
  assert.equal(state.opens, 2)
  await plugin.dispose()
  assert.equal(await lookup(), undefined)
})

test('one scope lookup supplies matching acronym protection and references from one immutable snapshot', async t => {
  const { ctx, state } = fixture(t, {
    global: { rev: 'g', enabled: true, rules: [standard('MCP')], examples: [pin('全局例句')] },
    workspaces: { a: { rev: 'a', rules: [standard('DSH'), term('i o s', null), term('A P I 设置', '接口设置')],
      selected: ['DSH'], examples: [pin('工作区例句')] } },
  })
  const mounted = await ctx.plugin(registerGlossary)
  const membership = t.mock.method(ctx.workspaceRegistry, 'list')
  const read = (sessionId: string, workspaceId?: string) => ctx.serial(event, {
    sessionId, workspaceId, acronyms: true, references: true, examples: true,
  }, t.signal)
  const views = await read('sa')
  assert.equal(membership.mock.callCount(), 1)
  assert.equal(state.opens, 1)
  assert.ok(views?.acronyms && views.references && views.examples)
  assert.deepEqual(views.examples.pinned, ['工作区例句', '全局例句'])
  assert.deepEqual(views.references.match('工作区例句'), [])
  const { acronyms, references } = views
  assert.ok(Object.isFrozen(views) && Object.isFrozen(acronyms) && Object.isFrozen(acronyms.entries) && Object.isFrozen(acronyms.disabled))
  assert.ok(acronyms.entries.some(e => e.term === 'DSH' && e.source === 'workspace'))
  assert.ok(acronyms.entries.some(e => e.term === 'MCP' && e.source === 'global'))
  assert.ok(acronyms.entries.some(e => e.term === 'API'))
  assert.ok(!acronyms.entries.some(e => e.term.toLowerCase() === 'ios'))
  assert.ok(acronyms.disabled?.some(d => d.toLowerCase() === 'ios'))
  assert.deepEqual(references.vocabulary, [{ text: 'DSH', source: 'workspace' }])
  const merge = (text: string) => applyPatches(text, spacedAcronymsMorphism(text, {}, { resolveRef: () => acronyms }).patches)
  const text = '打开 A P I 设置，查看 A P I。'
  for (const prefix of ['', '请先在此项目中🙂']) {
    assert.equal(merge(prefix + text), prefix + '打开 A P I 设置，查看 API。')
    assert.deepEqual(references.match(prefix + text), [{ from: 'A P I 设置', to: '接口设置', source: 'workspace' }])
  }
  const global = (await read('single'))?.acronyms
  assert.ok(global && !global.entries.some(e => e.term === 'DSH'))
  assert.ok(global.entries.some(e => e.term === 'MCP' && e.source === 'global'))
  assert.deepEqual((await read('', 'a'))?.acronyms?.entries, acronyms.entries)
  assert.deepEqual((await read(''))?.acronyms?.entries, global.entries)
  await assert.rejects(read('unknown'), { code: 'unavailable' })
  await assert.rejects(read('sa', 'b'), { code: 'changed' })
  assert.equal(state.writes, 0)
  await mounted.dispose()
})

test('optional references expose a local matcher and scoped choices without importing old rules as vocabulary', async t => {
  const { ctx, state, spaces } = fixture(t, {
    global: { rev: 'g', enabled: true, rules: [term('abc', 'ABC'), term('temp', 'Temp'), term('one', 'two'), standard('Atlas')] },
    workspaces: {
      a: { rev: 'a', rules: [term('abc', 'Abc'), { ...term('temp', null), previous: 'Temp' }, term('two', 'one'), standard('Atlas')] },
      b: { rev: 'b', rules: [term('secret', 'Secret')], selected: ['Secret'] },
    },
  })
  const read = async (session: string, workspaceId?: string) => (await ctx.serial(event, referenceRequest(session, workspaceId), t.signal))?.references
  const mounted = await ctx.plugin(registerGlossary)
  await assert.rejects(ctx.serial(event, referenceRequest('sa'), AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(state.opens, 0)
  const a = await read('sa'), b = await read('sb')
  assert.ok(a && b)
  const text = 'abc temp one two secret github atlas'
  assert.deepEqual(a.vocabulary, [])
  assert.deepEqual(a.match(text), [{ ...term('abc', 'Abc'), source: 'workspace' }, { ...term('atlas', 'Atlas'), source: 'workspace' }])
  assert.deepEqual((await read('', 'a'))?.match(text), (await read('sa', 'a'))?.match(text))
  assert.deepEqual((await read(''))?.match(text).map(x => x.to), ['ABC', 'Temp', 'two', 'Atlas'])
  assert.deepEqual((await read('single'))?.vocabulary, [])
  assert.deepEqual(b.vocabulary, [{ text: 'Secret', source: 'workspace' }])
  assert.deepEqual(b.match('nothing mentioned'), [])
  assert.ok(Object.isFrozen(b) && Object.isFrozen(b.vocabulary) && Object.isFrozen(b.vocabulary[0]))
  assert.deepEqual(Object.keys(b).sort(), ['match', 'vocabulary'])
  await assert.rejects(read('sa', 'b'), { code: 'changed' })
  await assert.rejects(read('unknown', 'a'), { code: 'unavailable' })
  await assert.rejects(read('', 'unknown'), { code: 'changed' })
  await assert.rejects(read('unknown'), { code: 'unavailable' })
  spaces[1].sessionIds.push('sa')
  await assert.rejects(read('sa'), { code: 'unavailable' })
  assert.equal(state.writes, 0)
  await mounted.dispose()
  assert.equal(await read('sa'), undefined)
})

test('unmaterialized sessions visible to stat resolve to global while absent sessions fail closed', async t => {
  const { ctx } = fixture(t, {
    global: { rev: 'g', enabled: true, rules: [standard('Atlas'), term('gh', 'GitHub')], selected: ['Atlas'] },
    workspaces: { a: { rev: 'a', rules: [term('gh', null)], excluded: ['Atlas'] } },
  })
  const pending = new Set(['blank-live'])
  t.mock.method(ctx.sessionPersistence, 'stat', async (id: string) => pending.has(id)
    ? { header: { id }, revision: `pending:${id}` } : undefined)
  const store = await openGlossary(ctx)
  const route = glossaryRoute(store)
  const post = (body: unknown) => route.fetch(request(body))
  // An in-process unmaterialized blank session without a workspace resolves to global.
  const blank = await resolve(store, 'blank-live')
  assert.equal(blank.workspaceId, null)
  assert.deepEqual(compileTerms(blank.rules).scan('gh atlas').matches.map(r => r.to), ['GitHub', 'Atlas'])
  await check(store, 'blank-live', blank)
  const refs = await references(store, 'blank-live')
  assert.deepEqual(refs.vocabulary, [{ text: 'Atlas', source: 'global' }])
  assert.deepEqual(refs.match('gh'), [{ from: 'gh', to: 'GitHub', source: 'global' }])
  const tool = glossaryTool(ctx, store)
  await assert.rejects(tool.execute({ action: 'list', scope: 'workspace' }, execution('danger-full-access', 'blank-live')), { code: 'unavailable' })
  // Once absent from persistence (closed unmaterialized, cross-process unmaterialized, or unknown),
  // both resolve/check and personal references fail closed instead of falling back to global.
  pending.delete('blank-live')
  for (const id of ['blank-live', 'missing-session']) {
    await assert.rejects(resolve(store, id), { code: 'unavailable' })
    await assert.rejects(check(store, id, blank), { code: 'unavailable' })
    await assert.rejects(references(store, id), { code: 'unavailable' })
    const res = await post({ action: 'resolve', sessionId: id })
    assert.equal(res.status, 503)
    assert.deepEqual(await res.json(), { error: 'unavailable' })
  }
  await store.close()
})

test('selection, alias additions, exclusions and muting share the route, tool and persistent versioned store', async t => {
  const { ctx, state } = fixture(t)
  const store = await openGlossary(ctx)
  const tool = glossaryTool(ctx, store)
  const call = async (args: object, mode?: string) => JSON.parse(await tool.execute({ scope: 'workspace', ...args }, execution(mode)))
  const selected = ['Atlas', 'iOS']
  const original = await view(store, { action: 'save', workspaceId: null, version: (await list(store)).version,
    rules: selected.map(standard), selected })
  const globalItems = selected.map(text => ({ text, source: 'global' }))
  assert.deepEqual(original.vocabulary, globalItems)
  const a = await call({ action: 'list' })
  assert.deepEqual(a.vocabulary, globalItems)
  assert.deepEqual(a.globalSelected, selected)
  const exclude = { action: 'vocabulary', version: a.version, excluded: ['Atlas'] }
  await assert.rejects(call(exclude, 'workspace-write'), { code: 'denied' })
  await assert.rejects(call({ ...exclude, excluded: ['Other'] }), { code: 'invalid' })
  await assert.rejects(call({ ...exclude, action: 'put', from: 'Atlas' }), { code: 'invalid' })
  assert.equal(state.writes, 1)
  const excluded = await call(exclude)
  await assert.rejects(call(exclude), { code: 'changed' })
  assert.deepEqual(excluded.vocabulary, globalItems.slice(1))
  assert.deepEqual((await references(store, 'sa')).match('atlas'), [{ from: 'atlas', to: 'Atlas', source: 'global' }])
  const added = await call({ action: 'put', version: excluded.version, from: 'Project' })
  assert.deepEqual(added.selected, [])
  const chosen = await call({ action: 'vocabulary', version: added.version, selected: ['Project'] })
  const alias = await call({ action: 'put', version: chosen.version, from: '项目', to: 'Project' })
  assert.deepEqual(alias.vocabulary, [{ text: 'Project', source: 'workspace' }, globalItems[1]])
  const muted = await call({ action: 'disable', version: alias.version, from: 'Project' })
  assert.deepEqual(muted.vocabulary, globalItems.slice(1))
  assert.deepEqual(muted.selected, ['Project'])
  await store.close()
  const reopened = await openGlossary(ctx)
  const local = await list(reopened, 'a')
  assert.deepEqual(local.excluded, ['Atlas'])
  assert.deepEqual((await references(reopened, 'sa')).vocabulary, muted.vocabulary)
  assert.deepEqual((await references(reopened, 'sb')).vocabulary, globalItems)
  assert.deepEqual((await references(reopened, 'single')).vocabulary, globalItems)
  const restored = await view(reopened, { action: 'save', workspaceId: 'a', version: local.version, rules: alias.rules })
  assert.deepEqual(restored.vocabulary, alias.vocabulary)
  const cleared = await view(reopened, { action: 'save', workspaceId: 'a', version: restored.version,
    rules: restored.rules, selected: [], excluded: [] })
  assert.deepEqual(cleared.vocabulary, globalItems)
  assert.deepEqual((await references(reopened, 'sa')).match('project 项目').map(item => item.to), ['Project', 'Project'])
  assert.deepEqual(await list(reopened), original)
  await reopened.close()
})

test('a workspace can keep exclusions across many changes to the two active global slots', async t => {
  const { ctx } = fixture(t)
  const store = await openGlossary(ctx)
  const rules = ['Atlas', 'Luna', 'Terra'].map(standard)
  const global = async (selected: string[]) => view(store, { action: 'save', selected, rules,
    workspaceId: null, version: (await list(store)).version })
  const workspace = async (excluded: string[]) => view(store, { action: 'save', excluded, rules: [],
    workspaceId: 'a', version: (await list(store, 'a')).version })
  await global(['Atlas'])
  await workspace(['Atlas'])
  await global(['Luna', 'Terra'])
  const blocked = await workspace(['Atlas', 'Luna', 'Terra'])
  assert.deepEqual(blocked.vocabulary, [])
  await global(['Atlas', 'Luna'])
  assert.deepEqual((await references(store, 'sa')).vocabulary, [])
  assert.deepEqual((await references(store, 'sb')).vocabulary.map(item => item.text), ['Atlas', 'Luna'])
  assert.deepEqual((await workspace(['Luna', 'Terra'])).vocabulary, [{ text: 'Atlas', source: 'global' }])
  await assert.rejects(workspace(Array(1001).fill('Atlas')), { code: 'limit' })
  assert.deepEqual((await list(store, 'a')).excluded, ['Luna', 'Terra'])
  await store.close()
})

test('invalid and excessive vocabulary is atomic, with up to eight workspace-first names after merging', async t => {
  const { ctx, state } = fixture(t)
  const store = await openGlossary(ctx)
  const route = glossaryRoute(store)
  const post = (body: unknown) => route.fetch(request(body))
  const names = Array.from({ length: 9 }, (_, i) => `Project${i}`)
  const rules = [...names.map(standard), standard('Global'), standard('Extra'), { ...term('old', null), previous: 'Old' }]
  const global = { action: 'save', rules, workspaceId: null, version: (await list(store)).version }
  for (const [change, error] of [
    [{ selected: null }, 'invalid'], [{ selected: ['Project0', false] }, 'invalid'], [{ selected: ['Other'] }, 'invalid'],
    [{ selected: ['Old'] }, 'invalid'], [{ selected: ['project0'] }, 'invalid'], [{ selected: ['git push'] }, 'invalid'],
    [{ selected: ['Extra', 'EXTRA'] }, 'duplicate'], [{ selected: names.slice(0, 3) }, 'vocabularyLimit'],
    [{ excluded: ['Global'] }, 'invalid'], [{ excluded: true }, 'invalid'],
  ] as const) {
    const result = await post({ ...global, ...change })
    assert.equal(result.status, 400)
    assert.deepEqual(await result.json(), { error })
    assert.equal((await list(store)).version, global.version)
  }
  assert.equal(state.writes, 0)
  assert.equal((await post({ ...global, selected: ['Global', 'Extra'] })).status, 200)
  const local = { ...global, workspaceId: 'a', version: (await list(store, 'a')).version, rules: names.map(standard) }
  await assert.rejects(store.run({ ...local, selected: names }), { code: 'vocabularyLimit' })
  await assert.rejects(store.run({ ...local, excluded: ['Other'] }), { code: 'invalid' })
  const seven = await view(store, { ...local, selected: names.slice(0, 7) })
  assert.deepEqual(seven.vocabulary.map(item => item.text), [...names.slice(0, 7), 'Global'])
  const eight = await view(store, { ...local, selected: names.slice(0, 8), version: seven.version })
  assert.deepEqual(eight.vocabulary.map(item => item.text), names.slice(0, 8))
  assert.deepEqual((await references(store, 'sa')).vocabulary, eight.vocabulary)
  const removed = await save(store, 'a', names.slice(1).map(standard))
  assert.deepEqual(removed.selected, names.slice(1, 8))
  assert.deepEqual(removed.vocabulary.at(-1), { text: 'Global', source: 'global' })
  await store.close()
})

test('examples and terminology share revisions without replacing other preferences or the downloaded snapshot', async t => {
  const { ctx } = fixture(t)
  let store = await openGlossary(ctx, async previous => {
    const next = structuredClone(previous)
    next.software.version = '9.9.0'
    return next
  })
  const global = [pin('会话和工作区可以在侧边栏中管理。'), pin('把截图发到当前会话里。')]
  const local = [pin('项目的第一句。'), pin('项目的第二句。'), { text: global[1].text }]
  const updated = await view(store, { action: 'update', workspaceId: null, version: (await list(store)).version })
  const off = await view(store, { action: 'base', workspaceId: null, enabled: false, version: updated.version })
  const before = await resolve(store, 'sa')
  const original = await saveExamples(store, null, global)
  assert.deepEqual(original.base, off.base)
  assert.match(original.base.name, /9\.9\.0/)
  assert.deepEqual(original.globalExamples, [])
  await assert.rejects(check(store, 'sa', before), { code: 'changed' })
  const names = await view(store, { action: 'save', workspaceId: null, version: original.version,
    rules: [standard('Atlas')], selected: ['Atlas'] })
  assert.deepEqual(names.examples, global)
  const terms = await view(store, { action: 'save', workspaceId: 'a', version: (await list(store, 'a')).version,
    rules: [standard('Local')], selected: ['Local'], excluded: ['Atlas'] })
  const blocked = [global[1].text]
  const saved = await saveExamples(store, 'a', local, blocked)
  assert.deepEqual(saved, { ...terms, version: saved.version, examples: local, excludedExamples: blocked })
  assert.deepEqual(saved.globalExamples, global)
  const changed = await save(store, 'a', [...terms.rules, standard('Extra')])
  assert.deepEqual(changed, { ...saved, version: changed.version, rules: [...terms.rules, standard('Extra')] })
  await store.close()
  store = await openGlossary(ctx)
  t.after(() => store.close())
  assert.deepEqual(await list(store, 'a'), changed)
  assert.deepEqual(await list(store), names)
  assert.deepEqual((await resolve(store, 'sa')).rules.map(r => r.from).sort(), ['Atlas', 'Extra', 'Local'])
  const read = async (session: string) => {
    const views = await store.resolve(exampleRequest(session), t.signal)
    assert.deepEqual(Object.keys(views), ['examples'])
    assert.ok(views.examples)
    return views.examples
  }
  const first = await read('sa')
  const query = '把绘画作品发到当前绘画里'
  assert.deepEqual(first.pinned, local.slice(0, 2).map(e => e.text))
  assert.deepEqual(first.search(query), [global[1].text])
  assert.deepEqual((await read('sb')).pinned, global.map(e => e.text))
  assert.deepEqual((await read('single')).pinned, global.map(e => e.text))
  assert.equal('examples' in await store.resolve(referenceRequest('sa'), t.signal), false)
  await saveExamples(store, 'a', [], blocked)
  assert.deepEqual((await read('sa')).pinned, [global[0].text])
  assert.deepEqual(first.search(query), [global[1].text])
  await saveExamples(store, null, [global[0], pin('不同文本视为新句。')])
  assert.deepEqual((await read('sa')).pinned, [global[0].text, '不同文本视为新句。'])
  await saveExamples(store, null, global)
  assert.deepEqual((await read('sa')).pinned, [global[0].text])
  await saveExamples(store, 'a', [])
  assert.deepEqual((await read('sa')).pinned, global.map(e => e.text))
  assert.deepEqual((await list(store)).vocabulary, names.vocabulary)
})

test('example resolution fails closed on unavailability, conflicting ownership or a stale workspace', async t => {
  const { ctx, spaces, state } = fixture(t, {
    global: { rev: 'g', enabled: false, rules: [], examples: [pin('全局例句')] }, workspaces: {},
  })
  const read = (sessionId: string, workspaceId?: string) => ctx.serial(event, exampleRequest(sessionId, workspaceId), t.signal)
  assert.equal(await read('sa'), undefined)
  const mounted = await ctx.plugin(registerGlossary)
  state.locked = true
  await assert.rejects(read('sa'), { code: 'unavailable' })
  state.locked = false
  assert.deepEqual((await read('', 'a'))?.examples?.pinned, ['全局例句'])
  await assert.rejects(read('absent'), { code: 'unavailable' })
  await assert.rejects(read('sa', 'b'), { code: 'changed' })
  spaces[1].sessionIds.push('sa')
  await assert.rejects(read('sa'), { code: 'unavailable' })
  await mounted.dispose()
  assert.equal(await read('sa'), undefined)
})

test('example writes reject invalid batches and conflicts atomically and serialize with term writes', async t => {
  const { ctx, state } = fixture(t)
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  const route = glossaryRoute(store)
  const post = (body: unknown) => route.fetch(request(body))
  const current = await list(store, 'a')
  const valid = { action: 'saveExamples', workspaceId: 'a', version: current.version,
    examples: [pin('  Café   API。  '), { text: '下一句。' }], excludedExamples: [] }
  for (const bad of ['text', null, {}, { text: 0 }, { text: '' }, { text: ' \u3000' }, { text: '中\n文' },
    { text: '\t测试' }, { text: '一行\u2028' }, { text: 'a\0b' }, { text: '<|im_start|>' }, { text: '🙂'.repeat(97) },
    { text: '测试', score: 1 }, ...[false, null, 'true', 1].map(pinned => ({ text: '测试', pinned }))]) {
    const result = await post({ ...valid, examples: [...valid.examples, bad] })
    assert.equal(result.status, 400)
    assert.deepEqual(await result.json(), { error: 'invalid' })
  }
  for (const [change, error] of [
    [{ examples: null }, 'invalid'], [{ examples: undefined }, 'invalid'], [{ excludedExamples: undefined }, 'invalid'],
    [{ excludedExamples: null }, 'invalid'], [{ excludedExamples: ['Unknown'] }, 'invalid'],
    [{ excludedExamples: ['same', 'same'] }, 'duplicate'],
    [{ examples: [...valid.examples, { text: 'Cafe\u0301 API。' }] }, 'duplicate'],
    [{ examples: [pin('A'), pin('B'), pin('C')] }, 'pinnedLimit'],
    [{ examples: Array(501).fill({ text: 'extra' }) }, 'exampleLimit'],
  ] as const) {
    const result = await post({ ...valid, ...change })
    assert.equal(result.status, 400)
    assert.deepEqual(await result.json(), { error })
  }
  assert.equal(state.writes, 0)
  assert.deepEqual(await list(store, 'a'), current)
  const terms = { action: 'save', workspaceId: 'a', version: current.version, rules: [standard('Local')] }
  const responses = await Promise.all([post(valid), post(terms)])
  assert.deepEqual(responses.map(res => res.status), [200, 409])
  const saved = await list(store, 'a')
  assert.deepEqual(saved.examples, [pin('Café   API。'), { text: '下一句。' }])
  assert.deepEqual(saved.rules, [])
  const updated = await save(store, 'a', terms.rules)
  assert.equal((await post({ ...valid, version: saved.version })).status, 409)
  const global = await list(store)
  const command = { ...valid, workspaceId: null, version: global.version }
  assert.equal((await post({ ...command, excludedExamples: ['Café API。'] })).status, 400)
  state.rejectWrite = true
  assert.equal((await post({ ...valid, version: updated.version, examples: [] })).status, 503)
  assert.equal((await post(command)).status, 503)
  assert.deepEqual(await list(store, 'a'), updated)
  assert.deepEqual(await list(store), global)
  assert.equal(state.writes, 2)
})

test('example actions disclose only the requested layer, retain exclusions and require one approval per batch or global read', async t => {
  const { ctx, state } = fixture(t)
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  const tool = glossaryTool(ctx, store)
  const call = async (args: object, mode = 'workspace-write') => JSON.parse(await tool.execute({ scope: 'workspace', ...args }, execution(mode)))
  const secret = pin('个人全局例句。')
  const global = await saveExamples(store, null, [secret])
  const local = await saveExamples(store, 'a', [{ text: '本层第一句。' }], [secret.text])
  const read = { action: 'listExamples' }
  const readGlobal = { ...read, scope: 'global' }
  const batch = { action: 'saveExamples', version: local.version, examples: [...local.examples, pin('项目说明。')] }
  for (const mode of ['workspace-write', 'danger-full-access']) {
    assert.deepEqual(await call(read, mode), { version: local.version, examples: local.examples })
    assert.equal('examples' in await call({ action: 'list' }, mode), false)
  }
  await assert.rejects(call(readGlobal), { code: 'denied' })
  await assert.rejects(call(batch), { code: 'denied' })
  const requests: Array<{ reason: string, displayReason: Record<string, string> }> = []
  let decision = 'allowed-once'
  ctx.provide('approval', { async request(req: typeof requests[number]) { requests.push(req); return decision } })
  for (const bad of [{ excludedExamples: [] }, { excluded: [] }, { query: 'test' }, { examples: [{ text: 'test', pinned: false }] }]) {
    await assert.rejects(call({ ...batch, ...bad }), { code: 'invalid' })
  }
  assert.equal(requests.length, 0)
  for (decision of ['rejected', 'cancelled', 'unavailable']) {
    await assert.rejects(call(batch), { code: 'denied' })
  }
  assert.equal(state.writes, 2)
  assert.deepEqual(await list(store, 'a'), local)
  decision = 'allowed-once'
  const result = await call(batch)
  assert.deepEqual(result, await call(read))
  assert.deepEqual(result.examples, batch.examples)
  assert.deepEqual((await list(store, 'a')).excludedExamples, [secret.text])
  assert.deepEqual((await list(store, 'b')).examples, [])
  assert.equal(requests.length, 4)
  assert.deepEqual(Object.keys(requests[3].displayReason).sort(), ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
  assert.match(requests[3].displayReason.zh, /当前工作区.*替换全部例句.*润色模型.*项目说明/)
  assert.doesNotMatch(requests[3].reason, /项目说明/)
  assert.doesNotMatch(JSON.stringify(requests), /个人全局例句/)
  assert.deepEqual(await call(readGlobal), { version: global.version, examples: [secret] })
  const unpinned = [{ text: secret.text }]
  await call({ ...batch, scope: 'global', version: global.version, examples: unpinned })
  assert.equal(requests.length, 6)
  assert.match(requests[4].displayReason.zh, /个人全局.*读取例句/)
  assert.deepEqual((await call(readGlobal, 'danger-full-access')).examples, unpinned)
  await call({ ...batch, version: (await call(read)).version, examples: [] }, 'danger-full-access')
  assert.equal(requests.length, 6)
  assert.deepEqual((await list(store, 'a')).excludedExamples, [secret.text])
})

test('example approval is bound to the exact batch, session and shared revision through the queued commit', async t => {
  const { ctx, spaces, state } = fixture(t)
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  const tool = glossaryTool(ctx, store)
  const controller = new AbortController()
  const examples = [pin('已批准。')]
  const call = async (scope = 'workspace', signal = t.signal) => tool.execute({ action: 'saveExamples', scope,
    version: (await list(store, scope === 'workspace' ? 'a' : null)).version, examples }, execution('workspace-write', 'sa', signal))
  let during = async () => { controller.abort() }
  ctx.provide('approval', { async request() { await during(); return 'allowed-once' } })
  await assert.rejects(call('workspace', controller.signal), { name: 'AbortError' })
  during = async () => { await save(store, 'a', [standard('Other')]) }
  await assert.rejects(call(), { code: 'changed' })
  during = async () => { spaces[0].sessionIds = []; spaces[1].sessionIds.push('sa') }
  await assert.rejects(call(), { code: 'changed' })
  during = async () => { spaces[1].sessionIds.pop(); spaces[0].sessionIds.push('sa') }
  await assert.rejects(call('global'), { code: 'changed' })
  assert.equal(state.writes, 1)
  for (const id of [null, 'a', 'b']) assert.deepEqual((await list(store, id)).examples, [])
  during = async () => { examples[0].text = '未批准。' }
  await call()
  assert.deepEqual((await list(store, 'a')).examples, [pin('已批准。')])
})

test('a session moving during an asynchronous example read cannot receive the old layer', async t => {
  const { ctx, spaces } = fixture(t)
  const store = await openGlossary(ctx)
  t.after(() => store.close())
  await saveExamples(store, 'a', [pin('只属于工作区 A。')])
  const tool = glossaryTool(ctx, { async run(input, signal) {
    const response = await store.run(input, signal)
    spaces[0].sessionIds = []
    spaces[1].sessionIds.push('sa')
    return response
  } })
  await assert.rejects(tool.execute({ action: 'listExamples', scope: 'workspace' }, execution('workspace-write')), { code: 'changed' })
})

test('failed initialization releases the domain and the next requests share one retry', async t => {
  const { ctx, state } = fixture(t)
  state.locked = true
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', { fetch: { register(route: ConnectionFetchRoute) {
    routes.set(route.path, route)
    return () => { routes.delete(route.path) }
  } } })
  const mounted = await ctx.plugin(registerGlossary)
  const route = routes.get(new URL(endpoint).pathname)
  assert.ok(route)
  const post = () => route.fetch(request({ action: 'list', workspaceId: null }))
  const unavailable = await post()
  assert.equal(unavailable.status, 503)
  assert.deepEqual(await unavailable.json(), { error: 'unavailable' })
  state.locked = false
  state.rejectRead = true
  assert.equal((await post()).status, 503)
  assert.equal(state.closes, 1)
  state.rejectRead = false
  const results = await Promise.all([post(), post()])
  assert.deepEqual(results.map(r => r.status), [200, 200])
  assert.equal(state.opens, 3)
  await mounted.dispose()
  assert.equal(routes.size, 0)
  assert.equal(state.closes, 2)
  assert.equal((await post()).status, 503)
  assert.equal(state.opens, 3)
})

test('desktop owner route, independent same-name workspaces, durable reload and cleanup', {
  skip: !process.env.DRAFT_GLOSSARY_DESKTOP && 'Run under the DSH desktop Node runtime', timeout: 20000,
}, async t => {
  const install = process.env.DSH_INSTALL_DIR
  assert.ok(install)
  const load = createRequire(join(install, 'package.json'))
  const { Context: DesktopContext } = load('@deepseek-ai/cordis')
  const { WorkspaceRegistry } = load('@deepseek-ai/dsh-workspace')
  const prefix = 'draft-glossary-test-'
  const dir = await mkdtemp(join(tmpdir(), prefix))
  const ctx = new DesktopContext()
  t.after(async () => {
    await ctx.fiber.dispose()
    assert.equal(dirname(absolute(dir)), absolute(tmpdir()))
    assert.ok(basename(dir).startsWith(prefix))
    await rm(dir, { recursive: true, force: true })
  })
  const sessions = ['A', 'B'].map(name => ({ header: {
    id: randomUUID(), version: 1, createdAt: Date.now(), isSeeded: false, cwd: join(dir, name),
  } }))
  for (const { header } of sessions) await mkdir(header.cwd)
  ctx.provide('sessionPersistence', { list: async () => sessions, stat: async (id: string) => sessions.find(s => s.header.id === id) })
  ctx.provide('systemPrompt', { tools: () => () => {} })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  for (const [name, config] of [['storage'], ['storage-json', { root: join(dir, 'store') }], ['storage-domain', { backend: 'json' }],
    ['client-connection', {}], ['tools', {}], ['tool-registry-native', {}]]) {
    const p = load('@deepseek-ai/dsh-' + name)
    await ctx.plugin(p.default ?? p, config)
  }
  await ctx.plugin(WorkspaceRegistry, {})
  const connection = ctx.get('connection')
  const handler = connection.createSharedFetchHandler('/api')
  const post = (body: unknown, peer = connection.browserPeer): Promise<Response> => handler.fetch(request(body), peer)
  const store: Store = { async run(body) {
    const res = await post(body)
    const text = await res.text()
    assert.equal(res.status, 200, text.slice(0, 120))
    return JSON.parse(text)
  } }
  const registered: Workspace[] = ctx.get('workspaceRegistry').list()
  await Promise.all(registered.map(ws => ws.setTitle('Same')))
  const [a, b] = sessions.map(s => registered.find(ws => ws.sessionIds.some(id => id === s.header.id)))
  assert.ok(a && b && a.id !== b.id)
  // Simulate the outgoing plugin owning and writing its original v1 domain.
  const schema = { parse: (value: unknown) => value }
  const previous = await ctx.get('storageDomain').open({
    name: 'qwen3_glossary', version: 1,
    global: { initial: { rev: '0', rules: [], enabled: true }, schema },
    tables: { workspaces: { valueSchema: schema } },
  })
  const { software, ai } = bundledGlossary()
  software.version = '9.2.0'
  software.words.legacytool = 'LegacyTool'
  const legacy = { rev: 'v1-global', rules: [term('old', 'Old')], enabled: true, snapshot: { software, ai } }
  const local = { rev: 'v1-a', rules: [term('local', 'Local'), { from: 'github', to: null, previous: 'Github' }] }
  await previous.global.set(legacy)
  await previous.table('workspaces').put(a.id, local)
  const mounted = await ctx.plugin(registerGlossary)
  const query = { action: 'list', workspaceId: null }
  assert.equal((await post(query, { principal: { kind: 'guest' } })).status, 403)
  assert.equal((await post(query)).status, 503)
  await previous.close()
  assert.deepEqual((await list(store)).rules, [term('old', 'Old')])
  assert.deepEqual((await list(store, a.id)).rules, local.rules)
  assert.deepEqual((await list(store, b.id)).rules, [])
  const { count, speechCount, mixedCount } = (await list(store)).base
  assert.deepEqual([count, speechCount, mixedCount], [846, 72, 101])
  const corrections = async (ws: Workspace) => compileTerms((await resolve(store, ws.sessionIds[0])).rules)
    .scan('github legacytool').matches.map(rule => rule.to)
  assert.deepEqual(await corrections(a), ['LegacyTool'])
  assert.deepEqual(await corrections(b), ['GitHub', 'LegacyTool'])
  const personal = pin('在侧边栏里管理会话。')
  const sentence = '把截图发到当前会话里。'
  await saveExamples(store, null, [personal])
  await saveExamples(store, a.id, [pin(sentence)], [personal.text])
  await saveExamples(store, a.id, [{ text: sentence }], [personal.text])
  await view(store, { action: 'save', workspaceId: null, version: (await list(store)).version,
    rules: [term('global', 'Global')], selected: ['Global'] })
  await view(store, { action: 'save', workspaceId: a.id, version: (await list(store, a.id)).version,
    rules: [term('apple', 'Apple'), term('mac版本', null), term('单元侧试', '测试项')], selected: ['Apple'], excluded: ['Global'] })
  const tools: Context['tools'] = ctx.get('tools')
  const tool = tools.get('draft_glossary')
  assert.ok(tool)
  const exec = execution('danger-full-access', b.sessionIds[0], t.signal)
  await tool.execute({ action: 'put', scope: 'workspace', from: 'canvas', to: 'Canvas', version: (await list(store, b.id)).version }, exec)
  const version = (await list(store, b.id)).version
  await tool.execute({ action: 'saveExamples', scope: 'workspace', version, examples: [pin('另一个项目的例句。')] }, exec)
  await mounted.dispose()
  assert.equal((await post(query)).status, 404)
  assert.equal(tools.get('draft_glossary'), undefined)
  const restarted = await ctx.plugin(registerGlossary)
  const vocabulary = async (ws: Workspace) => (await ctx.serial(event, referenceRequest(ws.sessionIds[0]), t.signal))?.references?.vocabulary
  assert.deepEqual(await vocabulary(a), [{ text: 'Apple', source: 'workspace' }])
  assert.deepEqual(await vocabulary(b), [{ text: 'Global', source: 'global' }])
  const project = await list(store, a.id)
  assert.deepEqual(project.examples, [{ text: sentence }])
  assert.deepEqual(project.globalExamples, [personal])
  assert.deepEqual(project.excludedExamples, [personal.text])
  const examples = async (ws: Workspace) => (await ctx.serial(event, exampleRequest(ws.sessionIds[0]), t.signal))?.examples
  assert.deepEqual((await examples(a))?.pinned, [])
  assert.deepEqual((await examples(a))?.search('把绘画作品发到当前绘画里'), [sentence])
  assert.deepEqual((await examples(b))?.pinned, ['另一个项目的例句。', personal.text])
  assert.deepEqual((await examples(b))?.search(sentence), [])
  assert.deepEqual(await corrections(b), ['GitHub', 'LegacyTool'])
  for (const [ws, expected] of [[a, 'Apple'], [b, 'Canvas']] as const) {
    const result = await resolve(store, ws.sessionIds[0])
    assert.equal(result.workspaceId, ws.id)
    const index = compileTerms(result.rules)
    assert.deepEqual(index.scan('global apple canvas').matches.map(rule => rule.to), ['Global', expected])
    assert.deepEqual(index.scan('mac 版本和单元侧试').matches.map(rule => [rule.to, rule.preselect]),
      ws === a ? [['测试项', false]] : [['Mac 版本', true], ['单元测试', false]])
  }
  await restarted.dispose()
  assert.equal((await post(query)).status, 404)
  assert.equal(tools.get('draft_glossary'), undefined)
})
