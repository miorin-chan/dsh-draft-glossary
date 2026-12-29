import {
  EXAMPLE_LIMIT, PINNED_LIMIT, cycleKeys, exampleKey, termKey, validExampleKey, validExampleText,
  type EffectiveRule, type Example, type Rule, type VocabularyItem,
} from '@miorin/text-morphisms/glossary'
import type { SourceInfo } from './glossary-source.js'

export interface GlossaryVersion {
  workspaceId: string | null
  version: string
}

export interface ResolvedGlossary extends GlossaryVersion {
  rules: EffectiveRule[]
  baseEnabled: boolean
}

export interface Preferences {
  rules: Rule[]
  selected: string[]
  excluded: string[]
}

export interface WorkspaceExamples {
  examples: Example[]
  excludedExamples: string[]
}

export interface GlossaryView extends GlossaryVersion, Preferences, WorkspaceExamples {
  workspaces: { id: string, title: string, path: string }[]
  globalSelected: string[]
  globalExamples: Example[]
  vocabulary: VocabularyItem[]
  inherited: EffectiveRule[]
  base: SourceInfo & { enabled: boolean }
}

// Shared by the Host and draft review. Only personal layers have a row limit.
export const TERM_LIMIT = 1000
export const TERM_LENGTH = 80
export const TERM_WORDS = 12
export const GLOBAL_VOCABULARY_LIMIT = 2
export const VOCABULARY_LIMIT = 8
export const CANDIDATE_LIMIT = 100
export const CANDIDATE_BATCH_LIMIT = 24
export const WORKSPACE_PATH_LIMIT = 64
export const WORKSPACE_PATH_LENGTH = 1024
export const PLAN_REL_PATH = '.dsh/glossary-extract/plan.json'

export interface DiscoveredWorkspaceItem {
  title: string
  path: string
  ready: boolean
  ruleCount: number
  exampleCount: number
}

export interface WorkspaceDiscoveryView {
  version: string
  added: DiscoveredWorkspaceItem[]
  recommended: DiscoveredWorkspaceItem[]
}

export type Candidate = {
  text: string
  source: 'raw' | 'polished'
  edits: [number, number][]
  restored: [number, number][]
}
export type StoredCandidate = Candidate & { id: string }
export type CandidateList = { workspaceId: string, version: string, enabled: boolean, candidates: StoredCandidate[] }

function reject(code: 'invalid' | 'limit' | 'duplicate' | 'cycle' | 'vocabularyLimit' | 'exampleLimit' | 'pinnedLimit'): never {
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

function parseExample(item: unknown): Example {
  if (!item || typeof item !== 'object' || Array.isArray(item) || !('text' in item) || !validExampleText(item.text)
    || Object.keys(item).some(key => key !== 'text' && key !== 'pinned')) reject('invalid')
  const text = item.text.trim()
  if (!('pinned' in item)) return { text }
  if (item.pinned !== true) reject('invalid')
  return { text, pinned: true }
}

export function validateExamples(value: unknown): Example[] {
  if (!Array.isArray(value)) reject('invalid')
  if (value.length > EXAMPLE_LIMIT) reject('exampleLimit')
  const examples = Array.from(value, parseExample)
  if (new Set(examples.map(item => exampleKey(item.text))).size !== examples.length) reject('duplicate')
  if (examples.filter(item => item.pinned).length > PINNED_LIMIT) reject('pinnedLimit')
  return examples
}

export function validateExcludedExamples(value: unknown): string[] {
  if (!Array.isArray(value)) reject('invalid')
  if (value.length > EXAMPLE_LIMIT) reject('exampleLimit')
  const keys = Array.from(value, (key: unknown) => {
    if (!validExampleKey(key)) reject('invalid')
    return key
  })
  if (new Set(keys).size !== keys.length) reject('duplicate')
  return keys
}

export function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
}

// The final sentence uses UTF-16 offsets. A deletion can leave a zero-width range.
function ranges(text: string, value: unknown): [number, number][] {
  if (!Array.isArray(value) || value.length > text.length + 1) reject('invalid')
  const boundary = (i: number) => Number.isInteger(i) && i >= 0 && i <= text.length && !/[\uDC00-\uDFFF]/.test(text[i])
  let previous = 0
  return Array.from(value, (range: unknown) => {
    if (!Array.isArray(range) || range.length !== 2) reject('invalid')
    const [start, end] = range
    if (!boundary(start) || !boundary(end) || start < previous || end < start) reject('invalid')
    previous = end
    return [start, end]
  })
}

export function validateCandidate(item: unknown): Candidate {
  if (!item || typeof item !== 'object' || Array.isArray(item) || !('text' in item) || !('source' in item)
    || !('edits' in item) || !('restored' in item) || Object.keys(item).length !== 4) reject('invalid')
  const { text, source } = item
  if (!validExampleText(text) || text !== text.trim() || (source !== 'raw' && source !== 'polished')) reject('invalid')
  return { text, source, edits: ranges(text, item.edits), restored: ranges(text, item.restored) }
}

export function validateStoredCandidates(value: unknown): StoredCandidate[] {
  if (!Array.isArray(value)) reject('invalid')
  if (value.length > CANDIDATE_LIMIT) reject('limit')
  const rows = Array.from(value, (item: unknown) => {
    if (!item || typeof item !== 'object' || !('id' in item) || !validId(item.id)) reject('invalid')
    const { id, ...candidate } = item
    return { id, ...validateCandidate(candidate) }
  })
  if (new Set(rows.map(row => row.id)).size !== rows.length
    || new Set(rows.map(row => exampleKey(row.text))).size !== rows.length) reject('duplicate')
  return rows
}

export function validateCandidateList(value: unknown): CandidateList {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('workspaceId' in value) || !validId(value.workspaceId)
    || !('version' in value) || typeof value.version !== 'string' || !value.version
    || !('enabled' in value) || typeof value.enabled !== 'boolean' || !('candidates' in value)) reject('invalid')
  const { workspaceId, version, enabled } = value
  return { workspaceId, version, enabled, candidates: validateStoredCandidates(value.candidates) }
}

export function validateWorkspacePaths(value: unknown): string[] {
  if (!Array.isArray(value)) reject('invalid')
  if (value.length > WORKSPACE_PATH_LIMIT) reject('limit')
  const seen = new Set<string>()
  const paths: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || /[\p{C}\p{Zl}\p{Zp}]/u.test(item)) reject('invalid')
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > WORKSPACE_PATH_LENGTH) reject('invalid')
    if (seen.has(trimmed)) reject('duplicate')
    seen.add(trimmed)
    paths.push(trimmed)
  }
  return paths
}
