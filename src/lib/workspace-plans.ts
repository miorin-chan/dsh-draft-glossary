import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { exampleKey, termKey, type Example, type Rule } from '@miorin/text-morphisms/glossary'
import {
  PLAN_REL_PATH,
  VOCABULARY_LIMIT,
  WORKSPACE_PATH_LENGTH,
  validateExamples,
  validateSpellings,
  validateTerms,
} from './glossary.js'

const HAN_SHORT = /^[\p{Script=Han}]{1,3}$/u
const CONTROL = /[\p{C}\p{Zl}\p{Zp}]/u
const PLAN_SUFFIX = /[\\/]\.dsh(?:[\\/]glossary-extract(?:[\\/]plan\.json)?)?$/u
const DRIVE_ROOT = /^[A-Za-z]:[\\/]?$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(code: 'invalid'): never {
  throw Object.assign(new Error(code), { code })
}

export function normalizeWorkspacePath(raw: unknown): string {
  if (typeof raw !== 'string' || CONTROL.test(raw)) fail('invalid')
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > WORKSPACE_PATH_LENGTH) fail('invalid')
  const expanded = trimmed === '~' ? homedir()
    : trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(2))
      : trimmed
  const abs = resolve(expanded).replace(PLAN_SUFFIX, '')
  if (!abs || abs === '/' || DRIVE_ROOT.test(abs)) fail('invalid')
  return abs
}

export interface ParsedWorkspacePlan {
  rules: Rule[]
  dictationKeys: ReadonlySet<string>
  selected: string[]
  examples: Example[]
}

export function parseWorkspacePlan(raw: unknown): ParsedWorkspacePlan {
  if (!isRecord(raw) || !Array.isArray(raw.rules)) fail('invalid')
  const collected: { from: string; to: string | null }[] = []
  const dictationKeys = new Set<string>()
  const declaredTargets = new Set<string>()
  for (const entry of raw.rules) {
    if (!isRecord(entry) || typeof entry.from !== 'string') fail('invalid')
    if (entry.dictation !== undefined && typeof entry.dictation !== 'boolean') fail('invalid')
    const from = entry.from.trim()
    if (entry.to === null) {
      if (entry.dictation) fail('invalid')
      collected.push({ from, to: null })
      continue
    }
    if (typeof entry.to !== 'string') fail('invalid')
    const to = entry.to.trim()
    if (entry.dictation) {
      if (from === to || entry.evidence !== 'user') fail('invalid')
      dictationKeys.add(termKey(from))
    }
    declaredTargets.add(to)
    // Skip auto-casing rules for polysemous brand words, while keeping them valid as `selected` vocabulary targets.
    if (from === to && entry.allowCollision === true) continue
    if (from !== to && HAN_SHORT.test(from.replace(/\s+/gu, ''))) {
      if (entry.evidence !== 'user' && entry.evidence !== 'candidate') fail('invalid')
    }
    collected.push({ from, to })
  }
  const rules = validateTerms(collected)
  const ruleMap = new Map(rules.map(rule => [termKey(rule.from), rule]))

  let selected: string[] = []
  if (raw.selected !== undefined) {
    const rawSelected = validateSpellings(raw.selected, VOCABULARY_LIMIT)
    for (const word of rawSelected) {
      if (!declaredTargets.has(word)) fail('invalid')
      const own = ruleMap.get(termKey(word))
      if (own && own.to !== word) fail('invalid')
    }
    selected = rawSelected
  }

  const rawExamples = raw.examples === undefined ? [] : raw.examples
  if (!Array.isArray(rawExamples)) fail('invalid')
  const seen = new Set<string>()
  const deduped: Example[] = []
  for (const item of rawExamples) {
    if (!isRecord(item) || typeof item.text !== 'string') fail('invalid')
    const text = item.text.trim()
    const key = exampleKey(text)
    if (seen.has(key)) continue
    seen.add(key)
    if ('pinned' in item && item.pinned !== undefined && item.pinned !== true) fail('invalid')
    deduped.push(item.pinned === true ? { text, pinned: true } : { text })
  }
  const examples = validateExamples(deduped)
  return { rules, dictationKeys, selected, examples }
}

type CacheEntry = { mtimeMs: number; size: number; plan: LoadedWorkspacePlan }

export type LoadedWorkspacePlan =
  | (ParsedWorkspacePlan & { ready: true; stamp: string })
  | { ready: false; stamp: 'missing'; rules: []; selected: []; examples: [] }

export function createWorkspacePlanCache() {
  const cache = new Map<string, CacheEntry>()
  const empty: LoadedWorkspacePlan = { ready: false, stamp: 'missing', rules: [], selected: [], examples: [] }

  function read(dir: string): LoadedWorkspacePlan {
    const file = join(dir, PLAN_REL_PATH)
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(file)
    } catch {
      cache.delete(dir)
      return empty
    }
    if (!stat.isFile()) {
      cache.delete(dir)
      return empty
    }
    const hit = cache.get(dir)
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      return hit.plan
    }
    try {
      const parsed = parseWorkspacePlan(JSON.parse(readFileSync(file, 'utf8')))
      const stamp = `${Math.trunc(stat.mtimeMs)}:${stat.size}`
      const plan: LoadedWorkspacePlan = { ready: true, stamp, ...parsed }
      cache.set(dir, { mtimeMs: stat.mtimeMs, size: stat.size, plan })
      return plan
    } catch {
      cache.delete(dir)
      return empty
    }
  }

  function prune(keep: ReadonlySet<string>) {
    for (const key of cache.keys()) {
      if (!keep.has(key)) cache.delete(key)
    }
  }

  return { read, prune }
}
