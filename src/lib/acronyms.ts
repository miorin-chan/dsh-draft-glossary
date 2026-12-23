import { resolveGlossaryAcronyms } from '@miorin/cs-ai-acronyms'
import { spacedAcronymsMorphism, type AcronymView } from '@miorin/text-morphisms/core'
import {
  compileTerms, glossarySuggestionsMorphism, termKey,
  type EffectiveRule, type TermMatch, type TermScan,
} from '@miorin/text-morphisms/glossary'

export function acronymView(rules: readonly EffectiveRule[], baseEnabled: boolean,
  cycles: ReadonlySet<string>, protectedRanges: AcronymView['protectedRanges']): AcronymView {
  const { entries, disabled } = resolveGlossaryAcronyms(rules, {
    baseEnabled, layers: ['global', 'workspace'], keyOf: termKey, cycles,
  })
  return Object.freeze({
    entries: Object.freeze(entries.map(entry => Object.freeze(entry))),
    disabled: Object.freeze(disabled),
    protectedRanges,
  })
}

export type DraftIndex = (text: string) => TermMatch[]

export function compileDraftIndex(rules: readonly EffectiveRule[], baseEnabled: boolean): DraftIndex {
  const index = compileTerms(rules)
  // Both steps run synchronously on the same input. Keep the view stable for the compiled acronym trie.
  let ranges: TermScan['ranges']
  const acronyms = acronymView(rules, baseEnabled, index.cycles, () => ranges)
  return text => {
    const scan = index.scan(text)
    ranges = scan.ranges
    const explicit = glossarySuggestionsMorphism(text, {}, { resolveRef: () => scan })
    const spaced = spacedAcronymsMorphism(text, {}, { resolveRef: () => acronyms })
    return [...explicit.patches, ...spaced.patches].sort((a, b) => a.start - b.start).flatMap(({ start, end, to, meta, preselect }) => {
      if (to === undefined) return []
      const source = meta?.source
      return [{ start, end, from: text.slice(start, end), to, preselect: preselect !== false,
        source: source === 'workspace' || source === 'global' ? source : 'base', muteKey: meta?.ruleKey }]
    })
  }
}
