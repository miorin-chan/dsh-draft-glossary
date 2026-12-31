import assert from 'node:assert/strict'
import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { clickControl, openPackage, packageDetail, q } from '../../../packages/dsh-plugin-shots/dist/index.js'
import { runDisposableWebProfile } from '../../../tools/dsh-web-drive/lib/harness.mts'
import { assertNoPageErrors, byLabel, bySel, byText, dismissWelcomeNotice, sleep } from '../../../tools/dsh-web-drive/lib/page.mts'
import { glossaryLabels, glossaryText } from '../lib/glossary-labels.js'
import type { Sharing } from '../src/lib/sharing.js'

const plugin = '@miorin/dsh-draft-glossary'
const detail = packageDetail(plugin)
const panel = `${detail} .draft-glossary-panel`
const dark = process.argv.includes('--dark')
const english = process.argv.includes('--english')
const legacy = process.argv.includes('--legacy')
const desktop = process.argv.includes('--desktop')
assert.ok(!(desktop && legacy), 'Run --desktop and --legacy with separate profiles')
const shotsIndex = process.argv.indexOf('--shots')
const shots = shotsIndex !== -1 ? resolve(process.argv[shotsIndex + 1]) : undefined
if (shots) {
  await mkdir(shots, { recursive: true })
  console.log('Screenshots', shots)
}

function desktopFolders(workspace: string) {
  return {
    external: join(workspace, '..', 'Standalone'),
    pending: join(workspace, '..', 'Pending'),
    added: join(workspace, '..', 'AnotherSharedFolder'),
  }
}

// Start with confirmed global grants from before desktop dictation was available.
async function seedDesktop(home: string, workspace: string): Promise<Sharing> {
  const storage = JSON.parse(await readFile(join(home, 'storages/workspace.json'), 'utf8'))
  const workspaceId = storage.global.defaultWorkspaceId
  assert.ok(workspaceId)
  const { external, pending, added } = desktopFolders(workspace)
  async function correction(folder: string, from: string, to: string) {
    const dir = join(folder, '.dsh/glossary-extract')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'plan.json'), JSON.stringify({ rules: [{ from, to, evidence: 'user', dictation: true }] }))
  }
  await correction(workspace, '绘画', '会话')
  await correction(external, 'Side By', 'Sideby')
  await correction(pending, '发板', '发版')
  await correction(added, '五亿全书', '5e全书')
  return {
    version: 1, grants: [{ workspaceId, path: workspace, scope: 'shared' }],
    external: [external], pending: [pending], isolated: [],
  }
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
  environment: legacy || desktop ? {
    async seed({ home, workspace }) {
      // The harness owns this disposable profile and deletes it after the test.
      const path = await realpath(workspace)
      const setting = desktop
        ? `sharing: ${JSON.stringify(await seedDesktop(home, path))}`
        : `paths: [${JSON.stringify(path)}]`
      await appendFile(join(home, 'profiles/web/cordis.patch.yml'), [
        '- id: dsh-draft-glossary', "  name: '@miorin/dsh-draft-glossary'", '  config:',
        `    ${setting}`, '',
      ].join('\n'))
    },
  } : undefined,
  setup: desktop ? undefined : async ({ workspace }) => {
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
}, async ({ page, home, workspace, locale }) => {
  let failed = false
  try {
    const editor = '[data-composer-input]'
    const wait = (selector: string) => page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 8000)
    const click = async (expr: string) => { await page.waitFor(`Boolean(${expr})`, 6000); await page.click(expr) }
    await dismissWelcomeNotice(page, { readySelector: editor + '[contenteditable=true][data-lexical-editor]', settleMs: 1200 })
    await wait(editor + '[contenteditable=true][data-lexical-editor]')
    const labels = glossaryLabels[locale]
    const translate = glossaryText(locale)
    const settings = () => readFile(join(home, 'profiles/web/cordis.patch.yml'), 'utf8')
    const act = (label: string, scope = panel) => clickControl(page, byText(label, `${scope} button`), label)
    const shows = (text: string, scope = panel) => page.waitFor(`${q(scope)}?.innerText.includes(${JSON.stringify(text)})`)
    const shot = async (kind: string) => { if (shots) await page.shot(join(shots, `${kind}.png`)) }
    const fits = async (selector: string) => {
      assert.ok(await page.eval(`((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)(${q(selector)})`),
        `Horizontal overflow in ${selector}`)
    }
    const narrow = () => page.session.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
    })
    if (desktop) {
      const initial = await settings()
      const { external, pending, added } = desktopFolders(workspace)
      const row = `${panel} [data-desktop-dictation]`
      const dialog = '.draft-glossary-dialog'
      const term = `${dialog} [data-term-key="side by"]`
      const toggle = `${term} [role=switch]`
      const countLabel = (count: number) => translate('desktopCount', { count })
      const closed = () => page.waitFor(`!${q(dialog)}`)
      const capture = async (name: string, target: string) => {
        if (!shots) return
        await page.eval(`(${target}).scrollIntoView({block:'center', behavior:'instant'})`)
        await page.waitFor(`(${target}).getAnimations({subtree:true}).every(a => a.playState !== 'running')`)
        await shot(`desktop-${name}`)
      }
      const preview = async (expected: number, screenshot = false) => {
        await act(labels.inspectSources)
        const close = byText(labels.closePreview, `${panel} button`)
        // The settings summary and review dialog can show a different count.
        const source = `(${close})?.closest('.knobs-item')`
        await page.waitFor(`${source}?.innerText.includes(${JSON.stringify(labels.previewHint)})`)
        const text = await page.eval(`${source}.innerText`)
        assert.ok(text.includes(labels.desktop) && text.includes(countLabel(expected)), text)
        if (screenshot) await capture('preview', source)
        await act(labels.closePreview)
      }
      const review = async (label: string, suggestOnly: boolean) => {
        await act(label, row)
        await wait(toggle)
        assert.equal(await page.eval(`${q(toggle)}.getAttribute('aria-checked')`), String(suggestOnly))
        await shows(countLabel(suggestOnly ? 1 : 2), dialog)
      }
      const toggleException = async (remaining: number) => {
        await clickControl(page, q(toggle), labels.desktopException)
        await shows(countLabel(remaining), dialog)
      }
      const finish = async (label: string) => {
        await act(label, dialog)
        await closed()
      }

      await openPackage(page, plugin, locale)
      await shows(labels.desktopEnable, row)
      await preview(0)
      assert.equal(await settings(), initial)
      await review(labels.desktopEnable, false)
      const text = await page.eval(`${q(dialog)}.innerText`)
      for (const item of [
        labels.desktopImpact, labels.desktopSources, labels.desktopTerms, labels.desktopExceptionHint,
        workspace, external, '绘画 → 会话', 'Side By → Sideby',
      ]) {
        assert.ok(text.includes(item), item)
      }
      assert.ok(!text.includes(pending) && !text.includes('发板'))
      assert.equal(await settings(), initial)
      await toggleException(1)
      assert.equal(await settings(), initial)
      await capture('confirm', q(dialog))
      await finish(labels.cancel)
      assert.equal(await settings(), initial)

      await review(labels.desktopEnable, false)
      await finish(labels.desktopConfirm)
      await shows(labels.desktopEnabled, row)
      await preview(2)
      await review(labels.manage, false)
      await toggleException(1)
      await finish(labels.confirmChange)
      await preview(1)
      const saved = await settings()
      assert.ok(saved.includes('side by'))

      await page.reload()
      await openPackage(page, plugin, locale)
      await shows(labels.desktopEnabled, row)
      await narrow()
      await preview(1, true)
      await fits('html')
      await fits(`${panel} .draft-glossary-list`)
      await fits(row)
      await capture('settings', q(row))
      await review(labels.manage, true)
      await fits(dialog)
      await fits(`${dialog} .draft-glossary-dialog-content`)
      await fits(term)
      await capture('exception', q(dialog))
      await toggleException(2)
      await page.key('Escape')
      await closed()
      assert.equal(await settings(), saved)
      await act(labels.disable, row)
      await shows(labels.desktopEnable, row)
      await preview(0)
      await review(labels.desktopEnable, true)
      await finish(labels.desktopConfirm)
      await preview(1)

      await page.typeInto(`${panel} input[aria-label=${JSON.stringify(labels.external)}]`, added)
      await act(labels.addDirectory)
      await shows(labels.desktopShareOn, dialog)
      await fits(`${dialog} .draft-glossary-dialog-content`)
      await capture('sharing', q(dialog))
      await finish(labels.confirmShare)
      await preview(2)
      return
    }
    if (legacy) {
      const initial = await settings()
      await openPackage(page, plugin, locale)
      await shows(labels.legacyActive)
      await act(labels.review)
      await shows(labels.recommend)
      if (shots) await page.shot(join(shots, 'migration.png'))
      await act(labels.bindShared)
      await act(labels.previewChanges)
      await shows(labels.sharingList)
      await act(labels.cancel)
      await act(labels.cancel)
      await shows(labels.manage)
      assert.equal(await settings(), initial)
      await act(labels.review)
      await act(labels.bindShared)
      await act(labels.previewChanges)
      await shows(labels.sharingList)
      if (shots) await page.shot(join(shots, 'checklist.png'))
      await act(labels.confirmList)
      await shows(translate('wsSummary', { enabled: 1, shared: 1 }))
      assert.ok(!(await page.eval(`${q(panel)}.innerText`)).includes(labels.pending))
      await act(labels.manage)
      await act(labels.withdraw)
      await act(labels.confirmChange)
      await shows(labels.shared)
      await act(labels.done)
      await shows(translate('wsSummary', { enabled: 1, shared: 0 }))
      await act(labels.inspectSources)
      await shows(translate('dynamic', { count: 0 }))
      await act(labels.closePreview)
      return
    }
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
    const checkSharing = async () => {
      const counts = translate('wsCounts', { rules: 1, examples: 1 })
      const workspaceRow = `${panel} [data-workspace-id]`
      const folder = `${panel} [data-path]`
      const share = byText(labels.shared, `${folder} button`)
      const confirm = byText(labels.confirmShare, '[role=dialog] button')
      await openPackage(page, plugin, locale)
      await wait(workspaceRow)
      const summary = await page.eval(`${q(panel)}.innerText`)
      assert.ok(summary.includes(english ? 'Base glossary' : '基础词库'))
      assert.ok(summary.includes(english ? 'Workspace glossaries' : '工作区词库'))
      assert.ok(summary.includes(labels.external) && !summary.includes(labels.review))
      assert.ok(!summary.includes(counts))
      await fits(workspaceRow)
      await shot(english ? 'english' : 'settings')

      await clickControl(page, byText(labels.manage, `${workspaceRow} button`), 'manage workspace')
      await wait(folder)
      await fits(folder)
      await clickControl(page, share, 'inspect project glossary')
      await page.waitFor(`(${confirm})?.closest('[role=dialog]')?.innerText.includes(${JSON.stringify(workspace)})`)
      const dialog = await page.eval(`(${confirm}).closest('[role=dialog]').innerText`)
      assert.ok(dialog.includes(counts) && dialog.includes(labels.shareImpact) && dialog.includes(labels.shareLimits))
      assert.ok(dialog.includes(labels.desktopShareOff))
      await shot('sharing')
      await page.key('Escape')
      await page.waitFor(`!(${confirm}) && document.activeElement === (${share})`)
      assert.equal(await page.eval(`Boolean(${byText(labels.withdraw, `${folder} button`)})`), false)

      await clickControl(page, share, 'reopen sharing confirmation')
      await clickControl(page, confirm, 'confirm global sharing')
      await page.waitFor(`Boolean(${byText(labels.withdraw, `${folder} button`)})`)
      await clickControl(page, byText(labels.done, `${panel} button`), 'finish workspace settings')
      await wait(workspaceRow)
      const shared = translate('wsSummary', { enabled: 1, shared: 1 })
      await page.waitFor(`${q(workspaceRow)}?.innerText.includes(${JSON.stringify(shared)})`)

      await clickControl(page, byText(labels.inspectSources, `${panel} button`), 'preview desktop sources')
      const preview = [labels.desktop, workspace, translate('dynamic', { count: 1 }), labels.previewHint]
      await page.waitFor(`${JSON.stringify(preview)}.every(text => ${q(panel)}?.innerText.includes(text))`)
      await clickControl(page, byText(labels.closePreview, `${panel} button`), 'close source preview')
    }
    if (english) {
      await click(bySel('.dg-trigger'))
      await wait('.dg-review')
      await page.waitFor(`document.body.innerText.includes('Review terms')`, 4000)
      await page.key('Escape')
      await checkSharing()
      await clickControl(page, byText('Overview', `${detail} [role="tab"]`), 'Overview tab')
      await page.waitFor(`document.body.innerText.includes('View user guide')`, 4000)
      return
    }
    if (dark) await narrow()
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
    await checkSharing()
    if (!dark) {
      await click(bySel('[data-row-key^="session:"]'))
      await wait(editor)
      await page.eval(`(()=>{const el=document.querySelector('${editor}');el.focus();window.getSelection().selectAllChildren(el)})()`)
      await sleep(150)
      await page.session.send('Input.insertText', { text: '检查 sideby 面板' })
      await count(1)
      await openPackage(page, plugin, locale)
      await wait(`${panel} [data-workspace-id]`)
      const pkgSwitch = `${detail} [role="switch"]:not(.draft-glossary-panel [role="switch"])`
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
