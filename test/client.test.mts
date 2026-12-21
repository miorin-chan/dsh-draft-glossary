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
  const ctx = {
    slots: {
      inject(name, register) {
        slots.add(name)
        register()
        effects.push({ dispose: () => slots.delete(name) })
      },
      register({ name }) { assert.ok(slots.has(name)) },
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
  return { ctx, effects, registered, slots }
}

test('declares the services it injects', () => {
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array')
  assert.deepEqual(plugin.inject, ['locale', 'slots'])
})

test('registers its labels and releases them on unload', () => {
  const { ctx, effects, registered, slots } = fakeContext()
  plugin.apply(ctx)

  assert.deepEqual([...slots], ['conversation.input.right', 'plugins.bundle.config'])
  assert.ok(registered.has('dsh-draft-glossary'), 'locale labels are registered under the plugin id')
  assert.equal(Object.keys(registered.get('dsh-draft-glossary')).length, 8, 'every locale has labels')

  for (const effect of effects) effect.dispose()
  assert.equal(slots.size, 0)
  assert.equal(registered.has('dsh-draft-glossary'), false, 'disposing removes the locale namespace')
})
