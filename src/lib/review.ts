import type { TermMatch } from '@miorin/text-morphisms/glossary'
import type { DraftIndex } from './acronyms.js'

// Inline decorators (chips and quotes) occupy one U+FFFC atom. Plain-text
// references remain visible and are filtered via protectedRanges.
export const atom = '\ufffc'

export function suggestions(
  index: DraftIndex,
  text: string,
  protectedRanges: readonly { readonly start: number; readonly end: number }[] = [],
) {
  const result: TermMatch[] = []
  for (const part of text.matchAll(/[^\ufffc]+/gu)) {
    for (const match of index(part[0])) {
      const start = part.index + match.start
      const end = part.index + match.end
      if (protectedRanges.some(range => start < range.end && range.start < end)) continue
      result.push({ ...match, start, end })
    }
  }
  return result
}
