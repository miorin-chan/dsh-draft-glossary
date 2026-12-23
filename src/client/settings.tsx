import { useState } from 'react'
import { glossaryText } from '../lib/glossary-labels.js'
import { createGlossaryPanel } from '../lib/glossary-panel.js'

function loadPanel() {
  let ui: typeof import('@deepseek-ai/dsh-client-ui-primitives')
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch { return null }
  if (!ui?.Button || !ui.Modal || !ui.Menu || !ui.IconChevronDownOutlineRegular || !ui.Input || !ui.Switch || !ui.Tag
    || !ui.SegmentedControl || !ui.Checkbox) return null
  return createGlossaryPanel(ui)
}

export function Settings({ language }: { language: string }) {
  const [Panel] = useState(loadPanel)
  const t = glossaryText(language)
  return Panel ? <Panel t={t} /> : <p role="alert">{t('incompatible')}</p>
}
