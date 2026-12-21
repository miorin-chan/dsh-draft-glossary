import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { withEnvironment } from '../../../packages/dsh-plugin-shots/dist/index.js'
import { byText, bySel, byLabel, open, sleep } from '../../../tools/dsh-web-drive/lib/page.mts'

const root = resolve(import.meta.dirname, '../../..')
const prefix = 'dsh-terms-'
const temp = await mkdtemp(join(tmpdir(), prefix))
const home = join(temp, 'home'), workspace = join(temp, 'Project')
const dark = process.argv.includes('--dark')
const english = process.argv.includes('--english')
const shots = await mkdtemp(join(tmpdir(), 'term-shots-'))
console.log('Screenshots', shots)
try {
  await mkdir(workspace)
  await writeFile(join(workspace, 'github.md'), 'sample')
  execFileSync(process.execPath, [join(root, 'tools/dsh-web-dev.mts'), 'prepare', '--workspace', workspace,
    '--home', home, '--prebuilt-plugin', resolve(import.meta.dirname, '..')], { timeout: 30000 })
  await withEnvironment({ home, workspace }, {}, dark ? 'dark' : 'light', english ? 'en' : 'zh', async url => {
    const page = await open(url, { scheme: dark ? 'dark' : 'light', viewport: { width: 1200, height: 860, deviceScaleFactor: 1 } })
    try {
      const editor = '[data-composer-input]'
      const wait = (selector: string) => page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 8000)
      const click = async (expr: string) => { await page.waitFor(`Boolean(${expr})`, 6000); await page.click(expr) }
      await wait(editor + '[contenteditable=true][data-lexical-editor]')
      await sleep(1200)
      const proceed = byText(english ? 'Continue' : '继续')
      if (await page.eval(`Boolean(${proceed})`)) await click(proceed)
      await sleep(500)
      await page.click(bySel(editor))
      await page.waitFor(`document.activeElement?.matches('${editor}')`, 3000)
      const text = '检查 github 上的项目，再看 github 和 typescript。单元侧试'
      await page.session.send('Input.insertText', { text })
      await wait('.dg-trigger')
      const draft = () => page.eval(`document.querySelector('${editor}').textContent`)
      const count = (n: number) => page.waitFor(`document.querySelector('.dg-trigger')?.getAttribute('aria-label')?.endsWith('· ${n}')`, 4000)
      await count(4)
      assert.equal(await draft(), text)
      assert.equal(await page.eval(`[...CSS.highlights.values()].at(-1).size`), 4)
      const shot = (kind: string) => page.shot(join(shots, `${kind}.png`))
      if (english) {
        await click(bySel('.dg-trigger'))
        await wait('.dg-review')
        await page.waitFor(`document.body.innerText.includes('Review terms')`, 4000)
        await page.key('Escape')
        await click(byLabel('Plugins'))
        await wait('[aria-label*="Draft glossary"]')
        await page.eval(`document.querySelector('[aria-label*="Draft glossary"]').scrollIntoView({block:'center'})`)
        await sleep(300)
        await click(bySel('[aria-label*="Draft glossary"]'))
        await wait('.draft-glossary-rows')
        await page.waitFor(`document.body.innerText.includes('Hover over a highlighted term')`, 4000)
        await shot('english')
        return
      }
      if (dark) await page.session.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
      await sleep(300)
      await shot('composer')
      if (!dark) {
        const point = await page.eval(`(()=>{const r=[...[...CSS.highlights.values()].at(-1)][0].getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
        await page.session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
        await wait('.dg-hover')
        await shot('hover')
        await click(byText('忽略此次'))
        await count(3)
      }
      await click(bySel('.dg-trigger'))
      await wait('.dg-review')
      await sleep(300)
      await shot('review')
      if (dark) await click(bySel('.dg-row label'))
      await click(byText('应用 · 2'))
      await count(dark ? 2 : 1)
      assert.equal(await draft(), '检查 github 上的项目，再看 GitHub 和 TypeScript。单元侧试')
      await page.click(bySel(editor))
      await page.session.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', modifiers: 4, windowsVirtualKeyCode: 90, commands: ['undo'] })
      await sleep(350)
      assert.equal(await draft(), text)
      if (!dark) {
        await click(bySel('.dg-trigger'))
        await click(bySel('.dg-row label'))
        await click(byText('采用'))
        await page.waitFor(`document.querySelectorAll('.dg-row').length === 2`, 4000)
        await click(byText('在此工作区停用'))
        await page.waitFor(`document.querySelectorAll('.dg-row').length === 1`, 4000)
        await page.key('Escape')
        await click(byText('撤销'))
        await count(2)
        await page.eval(`(()=>{const el=document.querySelector('${editor}');el.focus();window.getSelection().selectAllChildren(el)})()`)
        await sleep(180)
        await page.session.send('Input.insertText', { text: 'github @github' })
        await wait('[role=option]')
        await sleep(200)
        await click(bySel('[role=option]'))
        await wait('[data-composer-chip]')
        await page.session.send('Input.insertText', { text: ' typescript' })
        await count(2)
        await shot('chip')
        await click(bySel('.dg-trigger'))
        await click(byText('应用 · 2'))
        await page.waitFor(`document.querySelector('${editor}').textContent.endsWith('TypeScript')`, 3000)
        assert.ok((await draft()).startsWith('GitHub'))
        await wait('[data-composer-chip]')
        await page.eval(`(()=>{const el=document.querySelector('${editor}');el.focus();window.getSelection().selectAllChildren(el)})()`)
        await sleep(150)
        await page.eval(`(()=>{const data=new DataTransfer();data.setData('text/plain','🙂 github\\n\\ntypescript');document.querySelector('${editor}').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}))})()`)
        await count(2)
        await click(bySel('.dg-trigger'))
        await click(byText('应用 · 2'))
        await page.waitFor(`document.querySelector('${editor}').innerText.includes('TypeScript')`, 3000)
        assert.match(await page.eval(`document.querySelector('${editor}').innerText`), /🙂 GitHub\n\n+TypeScript/)
      }
      if (dark) await click(byLabel('打开侧边栏'))
      await click(byLabel('插件'))
      await sleep(700)
      await page.eval(`document.querySelector('[aria-label="查看 草稿术语校对"]').scrollIntoView({block:'center'})`)
      await sleep(300)
      await click(byLabel('查看 草稿术语校对'))
      await wait('.draft-glossary-rows')
      await sleep(400)
      await shot('settings')
      if (!dark) {
        await click(byText('新增词条'))
        await wait('.draft-glossary-edit input')
        await page.typeInto('.draft-glossary-edit input', 'TermCheck')
        await click(byText('保存'))
        await page.waitFor(`document.querySelector('.draft-glossary-rows')?.innerText.includes('TermCheck')`, 5000)
        await click(byText('停用'))
        await click(byText('启用', '.draft-glossary-rows button'))
        await page.waitFor(`!document.querySelector('.draft-glossary-rows')?.innerText.includes('已停用')`, 3000)
        await click(byLabel('启用 草稿术语校对'))
        await page.waitFor(`document.body.innerText.includes('已关闭')`, 4000)
        await click(bySel('[data-row-key^="session:"]'))
        await wait(editor)
        await page.click(bySel(editor))
        await page.session.send('Input.insertText', { text:' github ' })
        await sleep(500)
        assert.ok((await draft()).includes(' github '))
        assert.equal(await page.eval(`!!document.querySelector('.dg-trigger') || [...CSS.highlights.keys()].some(k=>k.startsWith('draft-glossary-'))`), false)
      }
    } catch (error) {
      console.log(await page.eval(`({body:document.body.innerText.slice(-330),editor:document.querySelector('[data-composer-input]')?.innerHTML.slice(0,350)})`))
      throw error
    } finally {
      const errors = page.errors()
      if (errors.logErrors.length) console.log('Failed resources', await page.eval(`performance.getEntriesByType('resource')
        .filter(entry => entry.responseStatus >= 400).map(entry => [entry.responseStatus, new URL(entry.name).pathname])`).catch(() => []))
      await page.close()
      assert.deepEqual(errors, { consoleErrors: [], exceptions: [], logErrors: [] })
    }
  })
} finally {
  assert.equal(dirname(resolve(temp)), resolve(tmpdir()))
  assert.ok(basename(temp).startsWith(prefix))
  await rm(temp, { recursive: true, force: true })
}
