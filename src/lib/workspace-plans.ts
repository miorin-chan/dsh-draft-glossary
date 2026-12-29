import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { exampleKey, type Example, type Rule } from '@miorin/text-morphisms/glossary'
import { PLAN_REL_PATH, WORKSPACE_PATH_LENGTH, validateExamples, validateTerms } from './glossary.js'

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

export function parseWorkspacePlan(raw: unknown): { rules: Rule[]; examples: Example[] } {
  if (!isRecord(raw) || !Array.isArray(raw.rules)) fail('invalid')
  const collected: { from: string; to: string }[] = []
  for (const entry of raw.rules) {
    if (!isRecord(entry) || typeof entry.from !== 'string') fail('invalid')
    if (entry.to === null) continue
    if (typeof entry.to !== 'string') fail('invalid')
    const from = entry.from.trim()
    const to = entry.to.trim()
    if (from === to && entry.allowCollision === true) continue
    if (from !== to && HAN_SHORT.test(from.replace(/\s+/gu, ''))) {
      if (entry.evidence !== 'user' && entry.evidence !== 'candidate') fail('invalid')
    }
    collected.push({ from, to })
  }
  const rules = validateTerms(collected)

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
    deduped.push({ text })
  }
  const examples = validateExamples(deduped)
  return { rules, examples }
}

type CacheEntry = { mtimeMs: number; size: number; rules: Rule[]; examples: Example[] }

export type LoadedWorkspacePlan =
  | { ready: true; rules: Rule[]; examples: Example[] }
  | { ready: false; rules: []; examples: [] }

export function createWorkspacePlanCache() {
  const cache = new Map<string, CacheEntry>()
  const empty: LoadedWorkspacePlan = { ready: false, rules: [], examples: [] }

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
      return { ready: true, rules: hit.rules, examples: hit.examples }
    }
    try {
      const parsed = parseWorkspacePlan(JSON.parse(readFileSync(file, 'utf8')))
      cache.set(dir, { mtimeMs: stat.mtimeMs, size: stat.size, ...parsed })
      return { ready: true, ...parsed }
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
