import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { clickControl, openPackage, packageDetail, q } from '../../../packages/dsh-plugin-shots/dist/index.js'
import { runDisposableWebProfile } from '../../../tools/dsh-web-drive/lib/harness.mts'
import { assertNoPageErrors, byLabel, bySel, byText, dismissWelcomeNotice, sleep } from '../../../tools/dsh-web-drive/lib/page.mts'

const dark = process.argv.includes('--dark')
const english = process.argv.includes('--english')
const shotsIndex = process.argv.indexOf('--shots')
const shots = shotsIndex !== -1 ? resolve(process.argv[shotsIndex + 1]) : undefined
if (shots) {
  await mkdir(shots, { recursive: true })
  console.log('Screenshots', shots)
}
await runDisposableWebProfile({
  prefix: 'dsh-terms-',
  plugins: [resolve(import.meta.dirname, '..')],
  prebuilt: true,
  workspaceName: 'Project',
  theme: dark ? 'dark' : 'light',
  locale: english ? 'en' : 'zh',
  viewport: { width: 1200, height: 860, deviceScaleFactor: 1 },
  checkErrors: false,
  setup: async ({ workspace }) => {
    await writeFile(join(workspace, 'github.md'), 'sample')
    await mkdir(join(workspace, '.dsh/glossary-extract'), { recursive: true })
    await writeFile(join(workspace, '.dsh/glossary-extract/plan.json'), JSON.stringify({
      targetPath: '.',
      mode: 'single',
      rules: [{ from: 'Sideby', to: 'Sideby' }],
      selected: ['Sideby'],
      examples: [{ text: '打开边记部面板查看当前会话便笺。' }],
    }))
  },
}, async ({ page }) => {
  let failed = false
  try {
    const editor = '[data-composer-input]'
    const wait = (selector: string) => page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 8000)
    const click = async (expr: string) => { await page.waitFor(`Boolean(${expr})`, 6000); await page.click(expr) }
    await dismissWelcomeNotice(page, { readySelector: editor + '[contenteditable=true][data-lexical-editor]', settleMs: 1200 })
    await wait(editor + '[contenteditable=true][data-lexical-editor]')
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
    const shot = async (kind: string) => { if (shots) await page.shot(join(shots, `${kind}.png`)) }
    if (english) {
      await click(bySel('.dg-trigger'))
      await wait('.dg-review')
      await page.waitFor(`document.body.innerText.includes('Review terms')`, 4000)
      await page.key('Escape')
      await openPackage(page, '@miorin/dsh-draft-glossary', 'en')
      await wait('.draft-glossary-ws-input')
      await page.waitFor(`document.body.innerText.includes('Base glossary') && document.body.innerText.includes('1 rules · 1 examples')`, 4000)
      await shot('english')
      await clickControl(page, byText('Overview', `${packageDetail('@miorin/dsh-draft-glossary')} [role="tab"]`), 'Overview tab')
      await page.waitFor(`document.body.innerText.includes('View user guide')`, 4000)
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
      await page.key('Escape')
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
    await openPackage(page, '@miorin/dsh-draft-glossary', english ? 'en' : 'zh')
    await wait('.draft-glossary-ws-input')
    await sleep(400)
    await shot('settings')
    if (!dark) {
      await page.waitFor(`document.body.innerText.includes('基础词库') && document.body.innerText.includes('1 条规则 · 1 条例句')`, 4000)
      await clickControl(page, byText('加入', '.draft-glossary-workspaces button'), 'add recommended workspace')
      await page.waitFor(`Boolean(${byText('移除', `${packageDetail('@miorin/dsh-draft-glossary')} button`)})`, 5000)
      await click(bySel('[data-row-key^="session:"]'))
      await wait(editor)
      await page.eval(`(()=>{const el=document.querySelector('${editor}');el.focus();window.getSelection().selectAllChildren(el)})()`)
      await sleep(150)
      await page.session.send('Input.insertText', { text: '检查 sideby 面板' })
      await count(1)
      await openPackage(page, '@miorin/dsh-draft-glossary', 'zh')
      await wait('.draft-glossary-ws-input')
      const pkgSwitch = `${packageDetail('@miorin/dsh-draft-glossary')} [role="switch"]:not([aria-label="基础词库"])`
      await clickControl(page, q(pkgSwitch), 'disable draft glossary')
      await page.waitFor(`${q(pkgSwitch)}?.getAttribute('aria-checked') === 'false'`, 10_000)
      await click(bySel('[data-row-key^="session:"]'))
      await wait(editor)
      await page.click(bySel(editor))
      await page.session.send('Input.insertText', { text: ' github ' })
      await sleep(500)
      assert.ok((await draft()).includes(' github '))
      assert.equal(await page.eval(`!!document.querySelector('.dg-trigger') || [...CSS.highlights.keys()].some(k=>k.startsWith('draft-glossary-'))`), false)
    }
  } catch (error) {
    failed = true
    console.log(await page.eval(`({body:document.body.innerText.slice(-330),editor:document.querySelector('[data-composer-input]')?.innerHTML.slice(0,350)})`))
    throw error
  } finally {
    const errors = page.errors()
    if (errors.logErrors.length) console.log('Failed resources', await page.eval(`performance.getEntriesByType('resource')
      .filter(entry => entry.responseStatus >= 400).map(entry => [entry.responseStatus, new URL(entry.name).pathname])`).catch(() => []))
    if (!failed) assertNoPageErrors(errors)
  }
})
