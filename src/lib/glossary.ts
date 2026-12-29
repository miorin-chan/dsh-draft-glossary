import {
  EXAMPLE_LIMIT, PINNED_LIMIT, cycleKeys, exampleKey, termKey, validExampleText,
  type EffectiveRule, type Example, type Rule,
} from '@miorin/text-morphisms/glossary'
import type { SourceInfo } from './glossary-source.js'

export interface GlossaryConfig {
  readonly baseEnabled?: boolean
  readonly paths?: readonly string[]
}

export interface GlossaryVersion {
  workspaceId: string | null
  version: string
}

export interface ResolvedGlossary extends GlossaryVersion {
  rules: EffectiveRule[]
  baseEnabled: boolean
}

export interface DiscoveredWorkspaceItem {
  title: string
  path: string
  ready: boolean
  ruleCount: number
  exampleCount: number
}

export interface WorkspaceDiscoveryView {
  base: SourceInfo
  added: DiscoveredWorkspaceItem[]
  recommended: DiscoveredWorkspaceItem[]
}

export const TERM_LIMIT = 1000
export const TERM_LENGTH = 80
export const TERM_WORDS = 12
export const VOCABULARY_LIMIT = 8
export const WORKSPACE_PATH_LIMIT = 64
export const WORKSPACE_PATH_LENGTH = 1024
export const PLAN_REL_PATH = '.dsh/glossary-extract/plan.json'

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

export function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)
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
