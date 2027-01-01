import { bySel, byText, click, pointerAway, typeDraft, type Pilot } from '@miorin/dsh-plugin-shots'

const review = bySel('.dg-review[role=dialog]')

export default {
  locales: ['zh', 'en'],
  scenes: [{
    id: 'main',
    async capture(page, { pick }) {
      const draft = pick('检查 github 上的 typescript 项目', 'Check the typescript project on github')
      if (!await page.eval(`Boolean(${review})`)) {
        await typeDraft(page, draft)
        await click(page, bySel('.dg-trigger'), 'Review terms')
      }
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const dialog = ${review}
        const passage = dialog?.querySelector('.tm-terms .tm-terms-text')?.cloneNode(true)
        const apply = ${byText(pick('应用 · 2', 'Apply · 2'), '.dg-review button')}
        if (!passage || !apply) return false
        const terms = Array.from(passage.querySelectorAll('button[data-term-start]'), button => {
          const pair = Array.from(button.querySelectorAll('bdi'), part => part.textContent)
          button.replaceWith(pair[0])
          return { label: button.getAttribute('aria-label'), pressed: button.getAttribute('aria-pressed'), pair }
        })
        const labels = ['github → GitHub', 'typescript → TypeScript']
        const ready = labels.every(label => terms.some(term =>
          term.label === label && term.pressed === 'true' && term.pair.join(' → ') === label))
        if (!ready || terms.length !== labels.length || passage.textContent !== ${JSON.stringify(draft)}) return false
        return { draft: passage.textContent, terms, apply: apply.innerText.trim() }
      })()`)
      return { finder: review, padding: 20, isolate: true, witness }
    },
  }],
} satisfies Pilot
