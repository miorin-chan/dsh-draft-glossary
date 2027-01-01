import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { watchSharing } from '../lib/sharing-lifecycle.js'
import type { Sharing } from '../src/lib/sharing.ts'

const ns = 'dsh-draft-glossary'
const both = { workspaceId: 'a', path: '/both', scope: 'shared' } as const
const other = { ...both, workspaceId: 'b' }
const local = { workspaceId: 'a', path: '/offline', scope: 'local' } as const
const sharing: Sharing = {
  version: 1, grants: [both, other, local], isolated: ['a', 'c'], external: ['/both'], pending: ['/legacy'],
}

function fixture(t: TestContext) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const directories = new Map([['a', ['/offline', '/both']], ['b', ['/both']], ['c', ['/c']]])
  const state = {
    value: { sharing: structuredClone(sharing), baseEnabled: false, paths: [] },
    revision: 4, ready: true, available: true,
    beforeWrite: async () => {},
  }
  const writes: { ns: string; patch: { sharing: Sharing }; revision: number }[] = []
  ctx.provide('workspaceRegistry', {
    list() {
      if (!state.available) throw new Error('registry is unavailable')
      return [...directories.keys()].map(id => ({ id, defaultEnvironmentId: `env-${id}` }))
    },
    environments: {
      get(id: string) {
        const paths = directories.get(id.slice(4))
        return paths && { resources: paths.map(path => ({ kind: 'dir', path })) }
      },
    },
  })
  ctx.provide('settings', {
    describe: () => state.ready ? [{ ns, value: structuredClone(state.value), revision: state.revision }] : [],
    async update(name: string, patch: { sharing: Sharing }, revision: number) {
      writes.push({ ns: name, patch, revision })
      await state.beforeWrite()
      if (revision !== state.revision) throw Object.assign(new Error('changed'), { code: 'SETTINGS_CONFLICT' })
      Object.assign(state.value, patch)
      ctx.emit('settings/document-updated', ns, ++state.revision)
    },
  })
  async function mount() {
    const plugin = ctx.inject(['workspaceRegistry'], watchSharing)
    await plugin.settle()
    await setImmediate()
    return { dispose: () => plugin.dispose() }
  }
  function change(id: string, ...paths: string[]) {
    directories.set(id, paths)
    const value = { resources: paths.map(path => ({ kind: 'dir', path })) }
    ctx.emit('domain/changed', { domain: 'workspace', table: 'environments', key: `env-${id}`, operation: 'put', value })
  }
  return { ctx, directories, state, writes, mount, change }
}

test('restart removes stale ids and resources in one revision, retaining offline paths and live receiver opt-outs', async t => {
  const { ctx, directories, state, writes, mount } = fixture(t)
  directories.delete('b')
  directories.delete('c')
  directories.set('a', ['/offline'])
  state.ready = false
  await mount()
  assert.deepEqual(writes, [])
  state.ready = true
  ctx.emit('settings/document-updated', ns, state.revision)
  await setImmediate()
  assert.deepEqual(writes, [{ ns, revision: 4, patch: { sharing: { ...sharing, grants: [local], isolated: ['a'] } } }])
})

test('an unreadable saved environment does not block cleanup of a different workspace on restart', async t => {
  const { directories, state, mount } = fixture(t)
  directories.set('a', [])
  directories.delete('b')
  await mount()
  assert.deepEqual(state.value.sharing, { ...sharing, grants: [both, local] })
})

test('only committed workspace deletion clears its grants and receiver choice, even when a directory is reused', async t => {
  const { ctx, directories, state, writes, mount } = fixture(t)
  await mount()
  directories.delete('a')
  const deleted = { domain: 'workspace', table: 'workspaces', key: 'a', operation: 'deleted' } as const
  ctx.emit('domain/changed', { ...deleted, table: '', key: '', operation: 'put', value: { workspaceIds: ['b', 'c'] } })
  ctx.emit('domain/changed', { ...deleted, domain: 'other' })
  ctx.emit('domain/changed', { ...deleted, table: 'environments', key: 'env-a' })
  ctx.emit('domain/changed', { ...deleted, operation: 'put', value: {} })
  await setImmediate()
  assert.deepEqual(writes, [])
  directories.set('replacement', ['/offline', '/both'])
  ctx.emit('domain/changed', deleted)
  await setImmediate()
  assert.deepEqual(state.value.sharing, { ...sharing, grants: [other], isolated: ['c'] })
})

test('a resource removal survives immediate re-addition and a revision conflict without overwriting a later grant', async t => {
  const { change, state, writes, mount } = fixture(t)
  await mount()
  change('a', '/both', '/offline')
  await setImmediate()
  assert.deepEqual(writes, [])
  const added = { ...both, path: '/added' }
  state.beforeWrite = async () => {
    state.beforeWrite = async () => {}
    state.revision++
    state.value.sharing.grants.push(added)
    state.value.sharing.external = []
    state.value.sharing.isolated.push('b')
    state.value.sharing.desktop = { enabled: false, exceptions: ['绘画'] }
  }
  change('a', '/offline')
  change('a', '/both', '/offline', '/added')
  await setImmediate()
  assert.deepEqual(writes.map(item => item.revision), [4, 5])
  assert.deepEqual(state.value.sharing, {
    ...sharing, grants: [other, local, added], external: [], isolated: ['a', 'c', 'b'],
    desktop: { enabled: false, exceptions: ['绘画'] },
  })
})

test('a failed registry read or incomplete environment cannot revoke a directory', async t => {
  const { state, mount, writes, change } = fixture(t)
  state.available = false
  await mount()
  change('a', '/offline')
  state.available = true
  change('a')
  await setImmediate()
  assert.deepEqual(writes, [])
  assert.deepEqual(state.value.sharing, sharing)
  change('a', '/both')
  await setImmediate()
  assert.deepEqual(state.value.sharing.grants, [both, other])
})

test('legacy and malformed configurations are never migrated or reset by cleanup', async t => {
  for (const value of [{ paths: ['/both'] }, { sharing: { ...sharing, version: 2 } }]) {
    const { state, directories, writes, mount, change } = fixture(t)
    Object.assign(state, { value: structuredClone(value) })
    directories.delete('b')
    await mount()
    change('a', '/offline')
    await setImmediate()
    assert.deepEqual(writes, [])
    assert.deepEqual(state.value, value)
  }
})

test('a write refusal logs no configuration and does not prevent the next committed removal', async t => {
  const { ctx, state, mount, writes, change } = fixture(t)
  await mount()
  state.beforeWrite = async () => { throw new Error(JSON.stringify(state.value)) }
  change('a', '/offline')
  await setImmediate()
  assert.equal(writes.length, 1)
  assert.deepEqual(state.value.sharing, sharing)
  const warnings = ctx.logger.buffer.filter(message => message.type === 'warn')
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].args.length, 1)
  assert.doesNotMatch(String(warnings[0].args[0]), /offline/)
  state.beforeWrite = async () => {}
  change('a', '/offline', '/new')
  await setImmediate()
  assert.deepEqual(state.value.sharing.grants, [other, local])
})

test('unloading cancels queued removals and retries for an in-flight conflict', async t => {
  const { state, mount, writes, change } = fixture(t)
  const plugin = await mount()
  const hold = Promise.withResolvers<void>()
  state.beforeWrite = () => hold.promise
  change('a', '/offline')
  change('b', '/new')
  await setImmediate()
  assert.equal(writes.length, 1)
  await plugin.dispose()
  state.revision++
  hold.resolve()
  change('a', '/new')
  await setImmediate()
  assert.equal(writes.length, 1)
  assert.deepEqual(state.value.sharing, sharing)
})
