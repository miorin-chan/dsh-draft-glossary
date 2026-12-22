import { bySel, byText, click, pointerAway, typeDraft, type Pilot } from '@miorin/dsh-plugin-shots'

const review = bySel('.dg-review')

export default {
  locales: ['zh', 'en'],
  scenes: [{
    id: 'main',
    async capture(page, { pick }) {
      if (!await page.eval(`Boolean(${review})`)) {
        await typeDraft(page, pick('检查 github 上的 typescript 项目', 'Check the typescript project on github'))
        await click(page, bySel('.dg-trigger'), 'Review terms')
      }
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const dialog = ${review}
        const terms = [...(dialog?.querySelectorAll('.dg-row .dg-pair') ?? [])].map(row => row.innerText.trim())
        const apply = ${byText(pick('应用', 'Apply'), '.dg-review button, [role="dialog"] button')}
        if (terms.length !== 2 || !terms.some(term => term.includes('github → GitHub')) || !apply) return false
        return { terms, apply: apply.innerText.trim() }
      })()`)
      return { finder: `(${review})?.closest('[role="dialog"]') ?? ${review}`, padding: 20, isolate: true, witness }
    },
  }],
} satisfies Pilot
