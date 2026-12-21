import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve as absolute } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import {
  glossaryRoute, glossaryTool, openGlossary, registerGlossary,
  type GlossaryVersion, type GlossaryView, type ResolvedGlossary,
} from '../lib/glossary-host.js'
import { bundledGlossary } from '../lib/glossary-source.js'
import { compileTerms, type Rule } from '../lib/glossary.js'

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
const references = 'miorin/draft-glossary/personal-references'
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
  assert.deepEqual(JSON.parse(a.version), ['a', original.base.name, global.rev, workspace.rev])
  assert.equal(state.writes, 0)
  await store.run({ action: 'base', workspaceId: null, enabled: true, version: original.version })
  await store.close()
  const reopened = await openGlossary(ctx)
  const text = 'ios github legacytool ip 地址和单元侧试'
  const corrections = async (id: string) => compileTerms((await resolve(reopened, id)).rules).match(text).map(r => r.to)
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
  const corrected = (result: ResolvedGlossary) => compileTerms(result.rules).match(draft).map(rule => rule.to)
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
  assert.deepEqual(effective.match('github qwen futuretool').map(x => x.to), ['Github', 'FutureTool'])
  await reopened.close()
})

test('tool requires full access and uses the same current-workspace store and version checks', async t => {
  const { ctx } = fixture(t)
  const store = await openGlossary(ctx)
  const tool = glossaryTool(ctx, store)
  assert.equal(tool.name, 'draft_glossary')
  const call = async (args: object, mode?: string, id?: string) =>
    JSON.parse(await tool.execute({ scope: 'workspace', ...args }, execution(mode, id)))
  await assert.rejects(call({ action: 'list' }, 'workspace-write'), { code: 'denied' })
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

test('optional references expose a local matcher and scoped choices without importing old rules as vocabulary', async t => {
  const { ctx, state, spaces } = fixture(t, {
    global: { rev: 'g', enabled: true, rules: [term('abc', 'ABC'), term('temp', 'Temp'), term('one', 'two'), standard('Atlas')] },
    workspaces: {
      a: { rev: 'a', rules: [term('abc', 'Abc'), { ...term('temp', null), previous: 'Temp' }, term('two', 'one'), standard('Atlas')] },
      b: { rev: 'b', rules: [term('secret', 'Secret')], selected: ['Secret'] },
    },
  })
  const read = (session: string, workspaceId?: string) => ctx.serial(references, session, undefined, workspaceId)
  const mounted = await ctx.plugin(registerGlossary)
  assert.equal(await ctx.serial(references, 'sa', AbortSignal.abort()), undefined)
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
  assert.equal(await read('sa', 'b'), undefined)
  assert.equal(await read('unknown', 'a'), undefined)
  assert.equal(await read('', 'unknown'), undefined)
  assert.equal(await read('unknown'), undefined)
  spaces[1].sessionIds.push('sa')
  assert.equal(await read('sa'), undefined)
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
  assert.deepEqual(compileTerms(blank.rules).match('gh atlas').map(r => r.to), ['GitHub', 'Atlas'])
  await check(store, 'blank-live', blank)
  const refs = await store.references('blank-live')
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
    await assert.rejects(store.references(id), { code: 'unavailable' })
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
  assert.deepEqual((await store.references('sa')).match('atlas'), [{ from: 'atlas', to: 'Atlas', source: 'global' }])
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
  assert.deepEqual((await reopened.references('sa')).vocabulary, muted.vocabulary)
  assert.deepEqual((await reopened.references('sb')).vocabulary, globalItems)
  assert.deepEqual((await reopened.references('single')).vocabulary, globalItems)
  const restored = await view(reopened, { action: 'save', workspaceId: 'a', version: local.version, rules: alias.rules })
  assert.deepEqual(restored.vocabulary, alias.vocabulary)
  const cleared = await view(reopened, { action: 'save', workspaceId: 'a', version: restored.version,
    rules: restored.rules, selected: [], excluded: [] })
  assert.deepEqual(cleared.vocabulary, globalItems)
  assert.deepEqual((await reopened.references('sa')).match('project 项目').map(item => item.to), ['Project', 'Project'])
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
  assert.deepEqual((await store.references('sa')).vocabulary, [])
  assert.deepEqual((await store.references('sb')).vocabulary.map(item => item.text), ['Atlas', 'Luna'])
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
  assert.deepEqual((await store.references('sa')).vocabulary, eight.vocabulary)
  const removed = await save(store, 'a', names.slice(1).map(standard))
  assert.deepEqual(removed.selected, names.slice(1, 8))
  assert.deepEqual(removed.vocabulary.at(-1), { text: 'Global', source: 'global' })
  await store.close()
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
    .match('github legacytool').map(rule => rule.to)
  assert.deepEqual(await corrections(a), ['LegacyTool'])
  assert.deepEqual(await corrections(b), ['GitHub', 'LegacyTool'])
  await view(store, { action: 'save', workspaceId: null, version: (await list(store)).version,
    rules: [term('global', 'Global')], selected: ['Global'] })
  await view(store, { action: 'save', workspaceId: a.id, version: (await list(store, a.id)).version,
    rules: [term('apple', 'Apple'), term('mac版本', null), term('单元侧试', '测试项')], selected: ['Apple'], excluded: ['Global'] })
  const tools: Context['tools'] = ctx.get('tools')
  const tool = tools.get('draft_glossary')
  assert.ok(tool)
  const exec = execution('danger-full-access', b.sessionIds[0], t.signal)
  await tool.execute({ action: 'put', scope: 'workspace', from: 'canvas', to: 'Canvas', version: (await list(store, b.id)).version }, exec)
  await mounted.dispose()
  assert.equal((await post(query)).status, 404)
  assert.equal(tools.get('draft_glossary'), undefined)
  const restarted = await ctx.plugin(registerGlossary)
  assert.deepEqual((await ctx.serial(references, a.sessionIds[0]))?.vocabulary, [{ text: 'Apple', source: 'workspace' }])
  assert.deepEqual((await ctx.serial(references, b.sessionIds[0]))?.vocabulary, [{ text: 'Global', source: 'global' }])
  assert.deepEqual(await corrections(b), ['GitHub', 'LegacyTool'])
  for (const [ws, expected] of [[a, 'Apple'], [b, 'Canvas']] as const) {
    const result = await resolve(store, ws.sessionIds[0])
    assert.equal(result.workspaceId, ws.id)
    const index = compileTerms(result.rules)
    assert.deepEqual(index.match('global apple canvas').map(rule => rule.to), ['Global', expected])
    assert.deepEqual(index.match('mac 版本和单元侧试').map(rule => [rule.to, rule.preselect]),
      ws === a ? [['测试项', false]] : [['Mac 版本', true], ['单元测试', false]])
  }
  await restarted.dispose()
  assert.equal((await post(query)).status, 404)
  assert.equal(tools.get('draft_glossary'), undefined)
})
