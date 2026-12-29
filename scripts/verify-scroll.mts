import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { sessionProjectKey } from '../../../packages/dsh-plugin-shots/dist/index.js'
import { runDisposableWebProfile } from '../../../tools/dsh-web-drive/lib/harness.mts'
import { bySel, byText, dismissWelcomeNotice, sleep, type Page } from '../../../tools/dsh-web-drive/lib/page.mts'

const id = '01950000-0000-7000-8000-000000000001'
const input = '[data-composer-input][contenteditable=true]'
const suggestion = '.dg-hover:popover-open'
const draft = '检查 github 上的项目'

async function seed({ home, workspace }: { home: string, workspace: string }) {
  const cwd = await realpath(workspace)
  const store = join(home, 'sessions')
  const directory = join(store, sessionProjectKey(cwd), id)
  await mkdir(directory, { recursive: true })
  await appendFile(join(home, 'profiles/web/cordis.patch.yml'), `- id: session-persistence-jsonl
  config:
    root: ${JSON.stringify(store)}
    compression: none
`)
  const createdAt = Date.now() - 360_000
  const messages = Array.from({ length: 50 }, (_, seq) => ({
    type: 'user/message', seq, time: createdAt + seq * 1000, surfaceOp: 'append',
    data: { id: crypto.randomUUID(), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: `第 ${seq + 1} 条滚动测试消息` }] },
  }))
  const records = [
    { type: 'session', version: 4, id, createdAt, cwd, isSeeded: false, delegationDepth: 0 },
    ...messages,
    { type: 'session/title', seq: messages.length, time: createdAt + 52_000,
      data: { title: '滚动对照', source: { kind: 'user' }, messageSeqs: [] } },
  ]
  await writeFile(join(directory, 'session.v4.jsonl'), records.map(row => JSON.stringify(row)).join('\n') + '\n')
  const path = join(home, 'storages/workspace.json')
  const storage = JSON.parse(await readFile(path, 'utf8'))
  const target = storage.tables.workspaces[storage.global.defaultWorkspaceId]
  assert.equal(target.path, cwd)
  target.sessionIds = [id]
  await writeFile(path, JSON.stringify(storage))
}

async function hoverTerm(page: Page) {
  const point = await page.waitFor(`(() => {
    const editor = document.querySelector('${input}')
    for (const [name, ranges] of CSS.highlights) {
      if (!name.startsWith('draft-glossary-')) continue
      for (const range of ranges) {
        if (range.toString() !== 'github') continue
        const r = range.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
        if (!editor.contains(document.elementFromPoint(x, y))) continue
        performance.clearMarks('term-hover')
        editor.addEventListener('pointermove', () => performance.mark('term-hover'), { once: true })
        return { x, y }
      }
    }
  })()`, 4000) as { x: number, y: number }
  await page.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
}

// Runs in Chrome. Keep the original DOM references across each scroll and measure
// from the actual pointer event, including time spent crossing the CDP connection.
async function probe(editor: HTMLElement, selector: string, area: 'chat' | 'draft', pending: boolean, delta: number) {
  const card = editor.closest('[data-composer-card]')!
  const chat = card.closest<HTMLElement>('[data-conversation-scroll]')!
  function draftPort() {
    for (let el: HTMLElement | null = editor; el && el !== card; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el
    }
    throw Error('No scrollable draft inside the composer card')
  }
  const scroller = area === 'chat' ? chat : draftPort()
  const panel = () => document.querySelector<HTMLElement>(selector)
  const before = panel(), text = editor.innerText, top = editor.getBoundingClientRect().top
  const [mark] = performance.getEntriesByName('term-hover')
  if (!mark) throw Error('Pointer did not reach the highlighted term')
  const start = mark.startTime
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  const events = new AbortController()
  const options = { capture: true, signal: events.signal }
  const interruptions: string[] = []
  for (const type of ['pointermove', 'pointerdown', 'input', 'keydown', 'resize']) {
    window.addEventListener(type, () => interruptions.push(type), options)
  }
  const opened: number[] = []
  document.addEventListener('beforetoggle', event => {
    if (event.target instanceof Element && event.target.matches('.dg-hover') && 'newState' in event && event.newState === 'open') {
      opened.push(performance.now() - start)
    }
  }, options)
  function scrollTo(position: number) {
    return new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error(`No ${area} scroll event`)), 1000)
      scroller.addEventListener('scroll', () => {
        clearTimeout(timeout)
        resolve(performance.now() - start)
      }, { once: true, signal: events.signal })
      scroller.scrollTop = position
    })
  }
  try {
    if (document.activeElement !== editor) throw Error('Draft lost focus before scroll')
    if (pending ? before : !before) throw Error(`Expected ${pending ? 'pending' : 'visible'} suggestion before scroll`)
    await wait(pending ? 65 : 400)
    if (before !== panel()) throw Error('Suggestion changed before scroll')
    const initial = scroller.scrollTop
    const at = await scrollTo(initial + delta)
    const moved = scroller.scrollTop - initial
    const dy = editor.getBoundingClientRect().top - top
    // Restore the word under the stationary pointer before the deadline. A stale
    // timer would otherwise miss the moved range even without a scroll listener.
    const restore = area === 'draft' && pending
    const restoredAt = restore ? await scrollTo(initial) : undefined
    if (restore && editor.getBoundingClientRect().top !== top) throw Error('Draft did not return under the pointer')
    await wait(pending ? 550 : 290)
    if (scroller.scrollTop !== initial + (restore ? 0 : delta)) throw Error(`${area} scroll position changed`)
    const after = panel()
    return { at, restoredAt, opened, delta: moved, dy,
      focused: document.activeElement === editor, unchanged: editor.innerText === text, interruptions,
      same: before === after, content: after?.innerText }
  } finally {
    events.abort()
  }
}

async function checkScroll(page: Page, area: 'chat' | 'draft', phase: 'pending' | 'visible', delta: number) {
  const pending = phase === 'pending'
  const result = await page.eval(`(${probe})(document.querySelector('${input}'),
    '${suggestion}', '${area}', ${pending}, ${delta})`) as Awaited<ReturnType<typeof probe>>
  const label = `${area} ${phase} ${delta}px`
  const labelTime = (ms: number) => `${Math.round(ms)}ms`
  console.log(label, `scroll at ${labelTime(result.at)}, editor moved ${result.dy}px`,
    result.restoredAt === undefined ? '' : `returned at ${labelTime(result.restoredAt)}`,
    pending ? `opened: ${result.opened.map(labelTime).join(', ') || 'never'}` : `same card: ${result.same}`)
  assert.equal(result.delta, delta, label)
  assert.equal(result.dy, area === 'chat' ? 0 : -delta, label)
  assert.ok(result.focused && result.unchanged, `${label}: focus or draft changed`)
  assert.deepEqual(result.interruptions, [], label)
  if (pending) assert.ok((result.restoredAt ?? result.at) < 300, `${label}: missed the hover delay`)
  if (area === 'chat') {
    assert.match(result.content ?? '', /github → GitHub.*采用.*忽略此次/su, `${label}: missing suggestion or actions`)
    if (pending) {
      assert.equal(result.opened.length, 1, label)
      const [opened] = result.opened
      assert.ok(opened > result.at && opened - result.at < 300, `${label}: hover timer restarted`)
    } else assert.ok(result.same, `${label}: suggestion replaced`)
  } else assert.equal(result.content, undefined, `${label}: suggestion still open`)
  if (!pending || area === 'draft') assert.deepEqual(result.opened, [], `${label}: unexpected popup`)
}

await runDisposableWebProfile({
  prefix: 'dsh-terms-scroll-', plugins: [resolve(import.meta.dirname, '..')],
  viewport: { width: 1500, height: 880 }, environment: { seed },
}, async ({ page }) => {
  const row = bySel(`[data-row-key="session:${id}"]`)
  const editor = `document.querySelector('${input}')`
  await dismissWelcomeNotice(page)
  await page.waitFor(`!!(${row})`)
  await page.click(row)
  await page.waitFor(`${editor}?.closest('[data-conversation-scroll]')?.scrollTop >= 92
    && document.body.innerText.includes('第 50 条滚动测试消息')`)
  await page.typeInto(input, draft)
  await page.waitFor(`${editor}.innerText === '${draft}' && !!document.querySelector('.dg-trigger')`)
  await sleep(400)
  await hoverTerm(page)
  await checkScroll(page, 'chat', 'pending', -92)
  await checkScroll(page, 'chat', 'visible', 92)
  await checkScroll(page, 'chat', 'visible', -92)
  await page.click(byText('采用', `${suggestion} button`))
  await page.waitFor(`${editor}.innerText === '${draft.replace('github', 'GitHub')}' && !document.querySelector('${suggestion}')`)

  // Leave enough lines below the marked word to keep it on screen when scrolling.
  const long = '说明文字\n'.repeat(40) + draft + '\n其他内容'.repeat(6)
  await page.hover(row)
  await page.eval(`(() => { const el = ${editor}; el.focus(); getSelection().selectAllChildren(el) })()`)
  await sleep(180)
  await page.eval(`(() => {
    const data = new DataTransfer()
    data.setData('text/plain', ${JSON.stringify(long)})
    ${editor}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
  })()`)
  await page.waitFor(`${editor}.innerText.includes('说明文字') && !!document.querySelector('.dg-trigger')`)
  await sleep(400)
  await hoverTerm(page)
  await checkScroll(page, 'draft', 'pending', -30)
  await page.hover(row)
  await hoverTerm(page)
  await page.waitFor(`!!document.querySelector('${suggestion}')`, 3000)
  await checkScroll(page, 'draft', 'visible', -30)
})
