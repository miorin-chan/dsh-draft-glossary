import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GlossaryConfig } from '../lib/glossary.js'
import { refreshGlossary } from '../lib/glossary-client.js'
import { LABELS } from './labels.js'
import { Composer, TextReview } from './composer.js'
import type { TextEditor } from '../lib/review.js'
import { Settings } from './settings.js'
import { highlightRule, styles } from './styles.js'

const locale = 'dsh-draft-glossary'
const review = 'dsh-draft-glossary.review'
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    [review]: { scope: 'root', props: TextEditor, locale: typeof locale }
  }
}
export const inject = ['locale', 'slots', 'configForms'] satisfies (keyof Context)[]
type PluginContext = Pick<Context, (typeof inject)[number] | 'effect'>

export function apply(ctx: PluginContext) {
  ctx.effect(() => ctx.locale.register(locale, LABELS))
  const form = ctx.configForms.get<GlossaryConfig>(locale)
  ctx.effect(() => form.subscribe(() => refreshGlossary()), `${locale}: config`)
  let styleElement: HTMLStyleElement | null = null
  ctx.effect(() => {
    if (typeof document === 'undefined' || !document.head) return () => {}
    const style = document.createElement('style')
    style.dataset.plugin = locale
    style.textContent = styles
    document.head.appendChild(style)
    styleElement = style
    return () => {
      style.remove()
      if (styleElement === style) styleElement = null
    }
  })
  const registerHighlight = (name: string) => {
    const style = styleElement
    const sheet = style?.sheet
    if (!style || !sheet) return
    try {
      const index = sheet.insertRule(highlightRule(name), sheet.cssRules.length)
      const rule = sheet.cssRules[index]
      return () => {
        if (style.sheet !== sheet) return
        for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
          if (sheet.cssRules[i] === rule) { sheet.deleteRule(i); break }
        }
      }
    } catch {
      return
    }
  }
  ctx.slots.registerFactory({ name: review, scope: 'root', inline: true, locale },
    props => createElement(TextReview, { ...props, key: JSON.stringify([props.workspaceId, props.contextId]) }))
  const name = 'conversation.input.right'
  ctx.slots.inject(name, () => ctx.slots.register({ name, id: locale, order: 24, locale },
    props => createElement(Composer, { ...props, registerHighlight, key: props.sessionId })))
  const settings = 'plugins.bundle.config'
  ctx.slots.inject(settings, () => ctx.slots.register({ name: settings, key: '@miorin/dsh-draft-glossary', locale },
    props => props.view === 'page' ? createElement(Settings, { language: ctx.locale.getLocale().active, form }) : null))
}
