import { bySel, byText, click, pointerAway, typeDraft, type Pilot } from '@miorin/dsh-plugin-shots'

const review = '.dg-review[data-term-review][role=group]'
const card = bySel(`[data-composer-card]:has(${review} + [data-composer-input])`)

export default {
  locales: ['zh', 'en'],
  model: ({ pick }) => ({ modelName: pick('示例模型', 'Demo model') }),
  scenes: [{
    id: 'main',
    async capture(page, { pick }) {
      const draft = pick('检查 github 上的 typescript 项目', 'Check the typescript project on github')
      const label = pick('术语校对 · 2', 'Review terms · 2')
      if (!await page.eval(`Boolean(${card})`)) {
        await typeDraft(page, draft)
        await click(page, bySel('[data-composer-card] .dg-trigger'), label)
      }
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const card = ${card}
        const group = card?.querySelector('${review}')
        const trigger = card?.querySelector('.dg-trigger[aria-expanded=true]')
        const body = group?.querySelector('.tm-terms .tm-terms-text')
        const apply = ${byText(pick('应用 · 2', 'Apply · 2'), `${review} button`)}
        if (!trigger?.checkVisibility() || !body?.checkVisibility() || !apply || !group.contains(apply)) return false
        const label = group.getAttribute('aria-label')
        if (label !== ${JSON.stringify(label)} || getComputedStyle(group.nextElementSibling).display !== 'none') return false
        const passage = body.cloneNode(true)
        const terms = Array.from(passage.querySelectorAll('button[data-term-start]'), button => {
          const pair = Array.from(button.querySelectorAll('bdi'), part => part.textContent)
          button.replaceWith(pair[0])
          return { label: button.getAttribute('aria-label'), pressed: button.getAttribute('aria-pressed'), pair }
        })
        const labels = ['github → GitHub', 'typescript → TypeScript']
        const ready = labels.every(label => terms.some(term =>
          term.label === label && term.pressed === 'true' && term.pair.join(' → ') === label))
        if (!ready || terms.length !== labels.length || passage.textContent !== ${JSON.stringify(draft)}) return false
        return { label, draft: passage.textContent, terms, apply: apply.innerText.trim() }
      })()`)
      return { finder: card, padding: 16, isolate: true, witness }
    },
  }],
} satisfies Pilot
