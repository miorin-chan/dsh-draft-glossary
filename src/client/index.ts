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
import { createGlossaryService, registerGlossaryActivity, type GlossaryUI } from './composer.js'
import { Settings } from './settings.js'

const locale = 'dsh-draft-glossary'
export const inject = ['locale', 'slots', 'configForms'] satisfies (keyof Context)[]
type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'inject' | 'provide'>

export function apply(ctx: PluginContext) {
  ctx.effect(() => ctx.locale.register(locale, LABELS))
  const form = ctx.configForms.get<GlossaryConfig>(locale)
  ctx.effect(() => form.subscribe(() => refreshGlossary()), `${locale}: config`)
  const service = createGlossaryService(ctx)
  ctx.effect(() => ctx.provide('miorinDraftGlossary', service), `${locale}: service`)
  let ui: GlossaryUI | undefined
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch { /* Optional headless client tests. */ }
  const isComponent = (value: unknown) => typeof value === 'function' || (typeof value === 'object' && value !== null)
  if (ui && isComponent(ui.Button) && isComponent(ui.Tooltip)
    && isComponent(ui.StateDot) && isComponent(ui.Toast)
    && isComponent(ui.IconCheckOutlineRegular)
    && isComponent(ui.IconRefreshOutlineRegular)
    && isComponent(ui.IconSparkleRegular)) {
    registerGlossaryActivity(ctx, ui, service)
  }
  const settings = 'plugins.bundle.config'
  ctx.slots.inject(settings, () => ctx.slots.register({ name: settings, key: '@miorin/dsh-draft-glossary', locale },
    props => props.view === 'page' ? createElement(Settings, { language: ctx.locale.getLocale().active, form }) : null))
}
