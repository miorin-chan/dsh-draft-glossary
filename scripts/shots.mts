import { bySel, click, pointerAway, typeDraft, type Pilot } from '@miorin/dsh-plugin-shots'

const review = '[data-voice-review]'
const card = bySel(`[data-composer-card]:has(${review})`)

export default {
  locales: ['zh', 'en'],
  model: ({ pick }) => ({ modelName: pick('示例模型', 'Demo model') }),
  scenes: [{
    id: 'main',
    async capture(page, { pick }) {
      const draft = pick('检查 github 上的 typescript 项目', 'Check the typescript project on github')
      const triggerSel = '[data-composer-card] [data-voice-action="glossary"]'
      if (!await page.eval(`Boolean(${card})`)) {
        await typeDraft(page, draft)
        await click(page, bySel(triggerSel), pick('术语校对 · 2', 'Review terms · 2'))
      }
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const card = ${card}
        const layer = card?.querySelector('${review}')
        const done = card?.querySelector('[data-voice-action="done"]')
        const undo = card?.querySelector('[data-voice-action="undo"]')
        const edits = layer ? Array.from(layer.querySelectorAll('[data-voice-edit]')) : []
        if (!layer?.checkVisibility() || !done?.checkVisibility() || !undo?.checkVisibility() || edits.length !== 2) return false
        const expected = ['github → GitHub', 'typescript → TypeScript']
        const ready = expected.every(pair => edits.some(el =>
          el.getAttribute('aria-pressed') === 'true' && el.getAttribute('aria-label')?.includes(pair.split(' → ')[1])))
        if (!ready) return false
        return {
          edits: edits.map(el => el.getAttribute('aria-label')),
          text: card.querySelector('[data-composer-input]')?.textContent,
        }
      })()`)
      return { finder: card, padding: 16, isolate: true, witness }
    },
  }],
} satisfies Pilot
