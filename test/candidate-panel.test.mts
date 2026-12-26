import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidateParts } from '../lib/candidate-panel.js'
import { candidateRequest } from '../lib/glossary-client.js'

const row = { id: 'a', text: '🎨绘画设置', source: 'polished', edits: [[2, 5]], restored: [[3, 6]] }
const list = { workspaceId: 'work', version: 'v1', enabled: false, candidates: [row] }

test('the sent text keeps unmarked parts and both annotations at overlapping UTF-16 offsets', () => {
  assert.deepEqual(candidateParts(row), [
    { text: '🎨', edited: false, restored: false },
    { text: '绘', edited: true, restored: false },
    { text: '画设', edited: true, restored: true },
    { text: '置', edited: false, restored: true },
  ])
  assert.deepEqual(candidateParts({ ...row, edits: [], restored: [] }), [
    { text: row.text, edited: false, restored: false },
  ])
})

test('zero-width deletions at either edge and inside a restoration do not change the sentence', () => {
  const parts = candidateParts({ ...row, edits: [[0, 0], [3, 3], [6, 6]], restored: [[2, 4], [6, 6]] })
  assert.equal(parts.map(part => part.text).join(''), row.text)
  assert.deepEqual(parts.map(part => [part.text, part.edited, part.restored]), [
    ['', true, false], ['🎨', false, false], ['绘', false, true], ['', true, false],
    ['画', false, true], ['设置', false, false], ['', true, true],
  ])
})

test('candidate calls use the current workspace and send only the requested decision and IDs', async t => {
  const baseURI = 'https://example.invalid/dsh/'
  Object.defineProperty(globalThis, 'document', { value: { baseURI }, configurable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  const requests: unknown[] = []
  let response = Response.json(list)
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
    assert.equal(typeof url === 'string' ? url : url.href, `${baseURI}api/draft-glossary`)
    assert.equal(init.method, 'POST')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.cache, 'no-store')
    requests.push(JSON.parse(String(init.body)))
    return response
  })
  const read = { action: 'listCandidates', workspaceId: list.workspaceId }
  assert.deepEqual(await candidateRequest(read), list)
  const write = { ...read, action: 'reviewCandidates', version: list.version }
  const changes = [{ enabled: true }, { accept: ['a'] }, { reject: ['b'] }]
  for (const change of changes) {
    const next = { ...list, version: 'v2', enabled: true }
    response = Response.json(next)
    assert.deepEqual(await candidateRequest({ ...write, ...change }), next)
  }
  assert.deepEqual(requests, [read, ...changes.map(change => ({ ...write, ...change }))])

  response = Response.json({ ...list, workspaceId: 'other' })
  await assert.rejects(candidateRequest(read), /unavailable/)
  response = Response.json({ ...list, candidates: [{ ...row, edits: [[1, 2]] }] })
  await assert.rejects(candidateRequest(read), { code: 'invalid' })
  for (const [status, code] of [[409, 'changed'], [403, 'denied'], [400, 'exampleLimit']] as const) {
    response = Response.json({ error: code }, { status })
    await assert.rejects(candidateRequest({ ...write, accept: ['a'] }), { code })
  }
  assert.equal(requests.length, 9, 'failures must not retry a review automatically')
})
