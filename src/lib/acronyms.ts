import {
  isProjectableAcronym,
  resolveAcronyms,
  resolveDefaultAcronyms,
  validateAcronym,
  type AcronymLayer,
  type ResolvedAcronymCatalogue,
} from '@miorin/cs-ai-acronyms'
import { compileAcronymCatalogue, matchSpacedAcronyms } from '@miorin/text-morphisms/core'
import {
  compileTerms,
  cycleKeys,
  termKey,
  type CompiledTerms,
  type EffectiveRule,
  type TermMatch,
  type TermSource,
} from './glossary.js'

export type { ResolvedAcronymCatalogue }

const spacedSingle = /^[a-z0-9](?: [a-z0-9]){1,7}$/
const leadingAlnum = /^([A-Za-z0-9]+)/

function toTermSource(source: string | undefined): TermSource {
  return source === 'workspace' ? 'workspace' : source === 'global' ? 'global' : 'base'
}

/**
 * Resolve the multi-source acronym catalogue for a draft scope from effective glossary rules.
 *
 * When `baseEnabled` is true, combines CSpell upstream + projected base glossary acronyms
 * (including Wanxiang uppercase prefixes) + curated CS/AI acronyms beneath user layers.
 * When `baseEnabled` is false, only user global/workspace layers contribute acronyms.
 */
export function resolveGlossaryAcronyms(
  rules: readonly EffectiveRule[],
  baseEnabled: boolean,
): ResolvedAcronymCatalogue {
  const cycles = cycleKeys(rules)
  const projected: string[] = []
  const layers = {
    global: { entries: [] as string[], disabled: [] as string[] },
    workspace: { entries: [] as string[], disabled: [] as string[] },
  }

  for (const rule of rules) {
    const key = termKey(rule.from)
    const inactive = rule.to === null || cycles.has(key)

    if (rule.source === 'base') {
      if (inactive || !baseEnabled) continue
      const to = rule.to!
      if (isProjectableAcronym(to)) {
        projected.push(to)
      } else if (rule.mixed) {
        const prefix = leadingAlnum.exec(to)?.[1]
        if (prefix && isProjectableAcronym(prefix)) projected.push(prefix)
      }
      continue
    }

    const bucket = layers[rule.source]
    if (spacedSingle.test(key)) {
      if (inactive) {
        const compact = key.replaceAll(' ', '')
        if (validateAcronym(compact)) bucket.disabled.push(compact)
      }
      continue
    }

    if (inactive) {
      const candidate = rule.from.trim()
      if (validateAcronym(candidate)) bucket.disabled.push(candidate)
      continue
    }

    const target = rule.to!.trim()
    if (isProjectableAcronym(target)) bucket.entries.push(target)
  }

  const extraLayers: AcronymLayer[] = []
  if (layers.global.entries.length || layers.global.disabled.length) {
    extraLayers.push({ source: 'global', entries: layers.global.entries, disabled: layers.global.disabled, applyExcluded: false })
  }
  if (layers.workspace.entries.length || layers.workspace.disabled.length) {
    extraLayers.push({ source: 'workspace', entries: layers.workspace.entries, disabled: layers.workspace.disabled, applyExcluded: false })
  }

  return baseEnabled
    ? resolveDefaultAcronyms({ projected, extraLayers })
    : resolveAcronyms(extraLayers)
}

/**
 * Compile the local draft proofreader index combining explicit glossary rules
 * with deterministic spaced-acronym merging (`A P I -> API`, `D S H -> DSH`).
 *
 * Explicit glossary matches always take precedence on overlapping spans.
 * Spaced acronyms stay strictly local and are never exposed through `personalReferences`.
 */
export function compileDraftIndex(rules: readonly EffectiveRule[], baseEnabled: boolean): CompiledTerms {
  const glossary = compileTerms(rules)
  const catalogue = resolveGlossaryAcronyms(rules, baseEnabled)
  const acronyms = catalogue.entries.length ? compileAcronymCatalogue(catalogue) : undefined

  return {
    has: glossary.has,
    match(text: string): TermMatch[] {
      const explicit = glossary.match(text)
      if (!acronyms) return explicit
      const patches = matchSpacedAcronyms(text, acronyms, { preselect: true })
      if (!patches.length) return explicit

      const extra: TermMatch[] = []
      for (const patch of patches) {
        if (patch.to === undefined) continue
        if (explicit.some(item => item.start < patch.end && patch.start < item.end)) continue
        const from = text.slice(patch.start, patch.end)
        if (from === patch.to) continue
        extra.push({
          start: patch.start,
          end: patch.end,
          from,
          to: patch.to,
          source: toTermSource(patch.meta?.source),
          preselect: patch.preselect !== false,
          ...(patch.meta?.ruleKey ? { muteKey: patch.meta.ruleKey } : {}),
        })
      }
      if (!extra.length) return explicit
      return [...explicit, ...extra].sort((a, b) => a.start - b.start || a.end - b.end)
    },
  }
}
