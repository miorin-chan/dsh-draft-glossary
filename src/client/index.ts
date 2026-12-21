import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { LABELS } from './labels.js'
import { Composer, TextReview } from './composer.js'
import type { TextEditor } from '../lib/review.js'
import { Settings } from './settings.js'

const locale = 'dsh-draft-glossary'
const review = 'dsh-draft-glossary.review'
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    [review]: { scope: 'root', props: TextEditor, locale: typeof locale }
  }
}
export const inject = ['locale', 'slots']

export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register(locale, LABELS))
  ctx.slots.registerFactory({ name: review, scope: 'root', inline: true, locale },
    props => createElement(TextReview, { ...props, key: JSON.stringify([props.workspaceId, props.contextId]) }))
  const name = 'conversation.input.right'
  ctx.slots.inject(name, () => ctx.slots.register({ name, id: locale, order: 24, locale },
    props => createElement(Composer, { ...props, key: props.sessionId })))
  const settings = 'plugins.bundle.config'
  ctx.slots.inject(settings, () => ctx.slots.register({ name: settings, key: '@miorin/dsh-draft-glossary', locale },
    props => props.view === 'page' ? createElement(Settings, { language: ctx.locale.getLocale().active }) : null))
}
