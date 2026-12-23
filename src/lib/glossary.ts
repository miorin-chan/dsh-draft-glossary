// Shared by the Host and draft review. Only personal layers have a row limit.
export const TERM_LIMIT = 1000
export const TERM_LENGTH = 80
export const TERM_WORDS = 12
export const GLOBAL_VOCABULARY_LIMIT = 2
export const VOCABULARY_LIMIT = 8

export interface Rule {
  from: string
  to: string | null
  /** A local preference that can be restored after muting it. */
  previous?: string
}

export type TermSource = 'base' | 'global' | 'workspace'
type PersonalSource = Exclude<TermSource, 'base'>

export interface VocabularyItem {
  text: string
  source: PersonalSource
}

export interface PersonalReferences {
  match(text: string): readonly { from: string, to: string, source: PersonalSource }[]
  readonly vocabulary: readonly VocabularyItem[]
}

export interface EffectiveRule extends Rule {
  source: TermSource
  mixed?: boolean
}

export interface TermMatch {
  start: number
  end: number
  from: string
  to: string
  source: TermSource
  preselect: boolean
  /** Explicit normalized key written when the user mutes this match (e.g. `"a p i"` for spaced acronyms). */
  muteKey?: string
}

export interface CompiledTerms {
  match(text: string): TermMatch[]
  has(from: string): boolean
}

const spaces = /[\p{Zs}\t]+/gu
const foldCase = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function termKey(from: string) {
  return foldCase(from.trim().replace(spaces, ' '))
}

export function mutedRule(rules: readonly Rule[], from: string): Rule {
  const key = termKey(from)
  const local = rules.find(rule => termKey(rule.from) === key)
  const previous = local?.to ?? local?.previous
  return { from: local?.from ?? from, to: null, ...(previous && { previous }) }
}

const mixedWord = /^([a-z0-9]+)(\p{Script=Han}+)$/u
const spacedWord = (key: string) => key.replace(mixedWord, '$1 $2')

// Search also accepts the spaced spelling as it appears in a draft.
export function termMatches(rule: Rule | null | undefined, needle: string) {
  return [rule?.from, rule?.to, rule?.previous].some(value => {
    if (!value) return false
    const key = termKey(value)
    return key.includes(needle) || spacedWord(key).includes(needle)
  })
}

function reject(code: 'invalid' | 'limit' | 'duplicate' | 'cycle' | 'vocabularyLimit'): never {
  throw Object.assign(new Error(code), { code })
}

// Accept literal names, including .NET, Node.js, Qwen3-ASR, C# and Notepad++.
// A separately spoken suffix (notepad ++) needs its own explicit alias.
const word = /^(?:\.net|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[.-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*(?:\+\+|#)?)$/u
const command = /^(?:sudo|rm|rmdir|chmod|chown|mkfs|reboot|shutdown|eval)(?: |$)|^(?:sh|bash|zsh|powershell|cmd|curl|wget|ssh|kubectl|npx) /u
const subcommand = /^(?:git|npm|pnpm|yarn|docker) (?:add|branch|checkout|clean|clone|commit|config|fetch|init|install|merge|pull|push|publish|remove|reset|restore|run|start|status|switch|test|uninstall|update)(?: |$)/u
const script = /^(?:node|python3?) [^ ]+\.(?:[cm]?js|py)(?: |$)/u

function termText(value: unknown) {
  if (typeof value !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) reject('invalid')
  const text = value.trim()
  if (text.length > TERM_LENGTH || !/\p{L}/u.test(text)) reject('invalid')
  const key = termKey(text)
  const words = key.split(' ')
  if (words.length > TERM_WORDS || command.test(key) || subcommand.test(key) || script.test(key)) reject('invalid')
  if (words.at(-1) === '++') words.pop()
  if (!words.every(part => word.test(part))) reject('invalid')
  return text
}

// Only aliases between distinct keys form edges. A case preference is a terminal,
// and a long but acyclic chain still means one substitution per original span.
export function cycleKeys(rules: Iterable<Rule>) {
  const edges = new Map<string, string>()
  for (const { from, to } of rules) {
    if (to === null || from === to) continue
    const key = termKey(from), target = termKey(to)
    if (key !== target) edges.set(key, target)
  }
  const cycles = new Set<string>()
  for (let key of edges.keys()) {
    const path = new Set<string>()
    while (!path.has(key)) {
      const next = edges.get(key)
      if (next === undefined) break
      path.add(key)
      key = next
    }
    let cyclic = false
    for (const step of path) {
      if (step === key) cyclic = true
      if (cyclic) cycles.add(step)
      edges.delete(step)
    }
  }
  return cycles
}

function parseRule(rule: unknown): Rule {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || !('from' in rule) || !('to' in rule)) reject('invalid')
  const from = termText(rule.from)
  if ('previous' in rule) {
    if (rule.to !== null) reject('invalid')
    return { from, to: null, previous: termText(rule.previous) }
  }
  return { from, to: rule.to === null ? null : termText(rule.to) }
}

export function validateTerms(rules: unknown): Rule[] {
  if (!Array.isArray(rules)) reject('invalid')
  if (rules.length > TERM_LIMIT) reject('limit')
  const seen = new Set<string>(), terms: Rule[] = []
  for (const rule of rules) {
    const term = parseRule(rule)
    const key = termKey(term.from)
    if (seen.has(key)) reject('duplicate')
    seen.add(key)
    terms.push(term)
  }
  if (cycleKeys(terms).size) reject('cycle')
  return terms
}

export function validateSpellings(value: unknown, limit: number) {
  if (!Array.isArray(value)) reject('invalid')
  if (value.length > limit) reject(limit === TERM_LIMIT ? 'limit' : 'vocabularyLimit')
  const terms = Array.from(value, termText)
  if (new Set(terms.map(termKey)).size !== terms.length) reject('duplicate')
  return terms
}

// A spelling needs a surviving personal definition in its own layer. An
// explicit rule for its name can also protect, mute or change that spelling.
export function vocabularyFor(rules: readonly EffectiveRule[], global: readonly string[],
  workspace: readonly string[], excluded: readonly string[]): VocabularyItem[] {
  if (!global.length && !workspace.length) return []
  const cycles = cycleKeys(rules)
  const targets = { global: new Set<string>(), workspace: new Set<string>() }
  const definitions = new Map<string, EffectiveRule>()
  const blocked = new Set(excluded.map(termKey))
  for (const rule of rules) {
    if (rule.source === 'base') continue
    const key = termKey(rule.from)
    definitions.set(key, rule)
    if (rule.to === null || cycles.has(key)) continue
    targets[rule.source].add(rule.to)
    if (rule.source === 'workspace') {
      const spelling = termKey(rule.to)
      if (global.some(text => termKey(text) === spelling && text !== rule.to)) blocked.add(spelling)
    }
  }
  const items: VocabularyItem[] = []
  for (const source of ['workspace', 'global'] as const) {
    for (const text of source === 'workspace' ? workspace : global) {
      const key = termKey(text), rule = definitions.get(key)
      if (!targets[source].has(text) || cycles.has(key)) continue
      if (rule && (rule.source === 'workspace' || source === 'global') && rule.to !== text) continue
      if (source === 'global' && blocked.has(key)) continue
      items.push({ text, source })
      if (items.length === VOCABULARY_LIMIT) return items
      blocked.add(key)
    }
  }
  return items
}

export function mergeTerms(base: readonly Rule[], global: readonly Rule[], workspace: readonly Rule[]): EffectiveRule[] {
  const effective = new Map<string, EffectiveRule>()
  const layers = { base, global, workspace }
  for (const source of ['base', 'global', 'workspace'] as const) {
    for (const { from, to } of layers[source]) {
      const key = termKey(from)
      const old = effective.get(key)
      // Keep ambiguous entries in pre-existing data from overriding the text.
      const conflict = old?.source === source && old.to !== to
      // The two spacings belong to one catalogue row, even after a user
      // overrides or disables it. Explicit spaced entries are independent.
      const mixed = old?.mixed || (source === 'base' && mixedWord.test(key))
      effective.set(key, { from, to: conflict ? null : to, source, ...(mixed && { mixed }) })
    }
  }
  return [...effective.values()]
}

// Non-Han identifiers are indivisible. Han names can occur inside continuous
// speech. Offsets come from matchAll on a length-preserving ASCII case fold.
const token = /`[^`]*`|[/\\@][^\s，。！？；、]*|[\p{Zs}\t]+|\+\+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+|./gsu
const separate = /^[\p{Script=Han}\p{Extended_Pictographic}\s，。！？；：、（）…,;]$/u

interface Token { key: string, start: number }

function boundary(tokens: Token[], index: number, direction: -1 | 1) {
  const adjacent = tokens[index + direction]?.key
  const beyond = tokens[index + 2 * direction]?.key
  // Spaces around an assignment or operator don't make its operands prose.
  if (adjacent === ' ' && beyond && /^[=+<>|&{}]$/u.test(beyond)) return false
  if (!adjacent || separate.test(adjacent)) return true
  if (/\p{Script=Han}/u.test(tokens[index].key) && /^[\p{L}\p{N}]+$/u.test(adjacent)) return true
  // A sentence stop is fine, a file extension, URL query or method call isn't.
  if (direction > 0 ? !/^[.!?:)]$/u.test(adjacent) : adjacent !== '(') return false
  return !beyond || separate.test(beyond)
}

function keepSpacing(from: string, to: string) {
  const gaps = from.match(spaces)
  let i = 0
  return to.replace(spaces, gap => gaps?.[i++] ?? gap)
}

interface Terminal {
  to: string | null
  source: TermSource
  caseOnly: boolean
  technical: boolean
}

interface Trie {
  children: Map<string, Trie>
  rule?: Terminal
}

export function compileTerms(effective: readonly EffectiveRule[]): CompiledTerms {
  const keys = new Set(effective.map(rule => termKey(rule.from)))
  const root: Trie = { children: new Map() }
  const hasPersonal = effective.some(rule => rule.source !== 'base')
  function terminal(key: string) {
    let node = root
    for (const part of key.match(token) ?? []) {
      let child = node.children.get(part)
      if (!child) {
        child = { children: new Map() }
        node.children.set(part, child)
      }
      node = child
    }
    return node
  }

  // Independently valid layers can introduce a cycle when merged. Keep its
  // members as protected spans, just like explicit masks and canonical names.
  const cycles = cycleKeys(effective)
  for (const { from, to, source, mixed } of effective) {
    const key = termKey(from), target = to === null ? null : termKey(to)
    const technical = source === 'base' && /\p{Script=Han}/u.test(key)
    const rule = { to: cycles.has(key) ? null : to, source, caseOnly: key === target, technical }
    terminal(key).rule = rule
    if (mixed && !keys.has(spacedWord(key))) {
      const spaced = rule.caseOnly && rule.to ? rule.to.replace(/^([a-zA-Z0-9]+)/u, '$1 ') : rule.to
      terminal(spacedWord(key)).rule = { ...rule, to: spaced }
    }
    // A target phrase protects its component words but never invents an input
    // definition. Explicit rules for that phrase always take precedence.
    if (target && !keys.has(target)) terminal(target).rule = { to: null, source, technical, caseOnly: false }
  }

  function longest(tokens: Token[], i: number, personalOnly = false) {
    if (!root.children.has(tokens[i].key) || !boundary(tokens, i, -1)) return
    let node: Trie | undefined = root
    let best: { rule: Terminal, last: number } | undefined
    for (let j = i; j < tokens.length; j++) {
      node = node.children.get(tokens[j].key)
      if (!node) break
      const rule = node.rule
      if (rule && (!personalOnly || rule.source !== 'base') && boundary(tokens, j, 1)) best = { rule, last: j }
    }
    return best
  }

  function match(text: string) {
    const tokens = Array.from(foldCase(text).matchAll(token), part => ({
      key: /^[\p{Zs}\t]/u.test(part[0]) ? ' ' : part[0], start: part.index,
    }))
    const changes: TermMatch[] = []
    for (let i = 0; i < tokens.length; i++) {
      const best = longest(tokens, i)
      if (!best) continue
      let { rule, last } = best
      // Han text has no word separators. For example, the public spelling
      // 单元测试 must not swallow a user's 测试用例 in 单元测试用例.
      if (rule.technical && hasPersonal) {
        for (let j = i; j <= last; j++) {
          const personal = longest(tokens, j, true)
          if (personal) {
            i = j
            rule = personal.rule
            last = personal.last
            break
          }
        }
      }
      const start = tokens[i].start, end = tokens[last + 1]?.start ?? text.length
      i = last
      if (rule.to === null) continue
      const from = text.slice(start, end)
      const to = rule.caseOnly ? keepSpacing(from, rule.to) : rule.to
      if (from !== to) changes.push({ start, end, from, to, source: rule.source, preselect: rule.caseOnly })
    }
    return changes
  }

  return { match, has: from => keys.has(termKey(from)) }
}

export function personalReferences(rules: readonly EffectiveRule[], vocabulary: VocabularyItem[]): PersonalReferences {
  const index = compileTerms(rules)
  return Object.freeze({
    vocabulary: Object.freeze(vocabulary.map(item => Object.freeze(item))),
    match(text: string) {
      const seen = new Set<string>()
      return index.match(text).flatMap(({ from, to, source }) => {
        if (source === 'base') return []
        const key = index.has(from) ? termKey(from) : termKey(from).replace(' ', '')
        if (seen.has(key)) return []
        seen.add(key)
        return [{ from, to, source }]
      })
    },
  })
}
