import { useState } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GlossaryConfig } from '../lib/glossary.js'
import { glossaryText } from '../lib/glossary-labels.js'
import { createWorkspacePanel } from '../lib/workspace-panel.js'

function loadPanel() {
  let ui: typeof import('@deepseek-ai/dsh-client-ui-primitives')
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch { return null }
  if (!ui?.Button || !ui.Input || !ui.Switch || !ui.Tag || !ui.Menu || !ui.Modal || !ui.IconChevronDownOutlineRegular) return null
  return createWorkspacePanel(ui)
}

export function Settings({ language, form }: { language: string; form: ConfigForm<GlossaryConfig> }) {
  const [Panel] = useState(loadPanel)
  const t = glossaryText(language)
  return Panel ? <Panel t={t} form={form} /> : <p role="alert">{t('incompatible')}</p>
}
