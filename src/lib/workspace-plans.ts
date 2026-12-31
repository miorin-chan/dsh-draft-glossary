import { readFileSync, realpathSync, statSync } from 'node:fs'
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

export type PlanFailure = 'missing' | 'unreadable' | 'invalid' | 'changed'
type ReadyPlan = ParsedWorkspacePlan & { ready: true; stamp: string }
export type LoadedWorkspacePlan = ReadyPlan | { ready: false; stamp: PlanFailure }

function fileFailure(error: unknown): PlanFailure {
  return isRecord(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? 'missing' : 'unreadable'
}

// Only explicit selections and pending legacy aliases can resolve to a different
// path. A saved physical directory must never follow a replacement symlink.
export function inspectPath(raw: unknown) {
  const path = normalizeWorkspacePath(raw)
  try {
    return { path: realpathSync(path) }
  } catch (error) {
    return { path, failure: fileFailure(error) }
  }
}

export function createWorkspacePlanCache() {
  const cache = new Map<string, ReadyPlan>()

  function read(dir: string): LoadedWorkspacePlan {
    try {
      if (normalizeWorkspacePath(dir) !== dir) return { ready: false, stamp: 'invalid' }
    } catch {
      return { ready: false, stamp: 'invalid' }
    }
    const file = join(dir, PLAN_REL_PATH)
    function failed(stamp: PlanFailure): LoadedWorkspacePlan {
      cache.delete(dir)
      return { ready: false, stamp }
    }
    let stamp: string
    let text: string
    try {
      if (realpathSync(file) !== file) return failed('changed')
      const stat = statSync(file)
      if (!stat.isFile()) return failed('invalid')
      stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`
      const hit = cache.get(dir)
      if (hit?.stamp === stamp) return hit
      text = readFileSync(file, 'utf8')
    } catch (error) {
      return failed(fileFailure(error))
    }
    try {
      const plan: ReadyPlan = { ready: true, stamp, ...parseWorkspacePlan(JSON.parse(text)) }
      cache.set(dir, plan)
      return plan
    } catch {
      return failed('invalid')
    }
  }

  function prune(keep: ReadonlySet<string>) {
    for (const key of cache.keys()) {
      if (!keep.has(key)) cache.delete(key)
    }
  }

  return { read, prune }
}
