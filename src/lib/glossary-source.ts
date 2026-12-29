import { readFileSync } from 'node:fs'
import { validateTerms } from './glossary.js'
import { mixedName, reviewedAliases } from './glossary-zh.js'

interface Release {
  version: string
  updatedAt: string
}

export interface Source {
  software: Release & { words: Record<string, string> }
  ai: Release & { titles: string[] }
  speech: Release & { aliases: Record<string, string> }
  mixed: Release & { names: string[] }
}

export type SourceInfo = ReturnType<typeof prepareSource>['info']

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const police = 'made-in-common/case-police'
const lobe = 'lobehub/lobe-icons'
const polish = 'angus-hu-gzy/asr-polish'
const wanxiang = 'amzxyz/rime-wanxiang'
const speechPath = 'asr_polish/data/corrections.json'
const mixedPath = 'dicts/mixed.dict.yaml'
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const spelling = (value: string) => value.toLowerCase().replace(/[ .+-]/g, '')
const term = /^[A-Za-z0-9][A-Za-z0-9 .+-]{1,59}$/
const selectedNames = new Set([
  'Anthropic', 'Antigravity', 'Baichuan', 'ChatGLM', 'Claude', 'Cline', 'Codex', 'ComfyUI', 'Copilot',
  'Cursor', 'Dify', 'Doubao', 'Gemini', 'Gradio', 'Grok', 'Hunyuan', 'Kimi', 'Langfuse', 'Midjourney',
  'Mistral', 'Ollama', 'Perplexity', 'Qwen', 'Replit', 'Sora', 'Windsurf', 'Zhipu',
])

function check(ok: unknown): asserts ok {
  if (!ok) throw Object.assign(new Error('Invalid dictionary release'), { code: 'update' })
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function words(value: unknown): value is Record<string, string> {
  return record(value) && Object.values(value).every(item => typeof item === 'string')
}

function strings(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  for (const item of value) if (typeof item !== 'string') return false
  return true
}

function releaseData(value: unknown): value is Release & Record<string, unknown> {
  return record(value) && typeof value.version === 'string' && versionPattern.test(value.version)
    && typeof value.updatedAt === 'string' && Number.isFinite(Date.parse(value.updatedAt))
}

function softwareData(value: unknown): value is Source['software'] {
  return releaseData(value) && words(value.words)
}

function aiData(value: unknown): value is Source['ai'] {
  return releaseData(value) && strings(value.titles)
}

function speechData(value: unknown): value is Source['speech'] {
  return releaseData(value) && words(value.aliases)
}

function mixedData(value: unknown): value is Source['mixed'] {
  return releaseData(value) && strings(value.names)
}

function readBundle<T>(path: string, valid: (value: unknown) => value is T): T {
  const data: unknown = JSON.parse(read(path))
  check(valid(data))
  return data
}

const speechBundle = readBundle('../asr-polish.json', speechData)
const mixedBundle = readBundle('../wanxiang.json', mixedData)

export function bundledGlossary(): Source {
  return {
    software: readBundle('../case-police.json', softwareData),
    ai: readBundle('../lobe-names.json', aiData),
    speech: structuredClone(speechBundle),
    mixed: structuredClone(mixedBundle),
  }
}

export function prepareSource(value: unknown) {
  check(record(value) && softwareData(value.software) && aiData(value.ai)
    && (value.speech === undefined || speechData(value.speech))
    && (value.mixed === undefined || mixedData(value.mixed)))
  const { software, ai, speech = speechBundle, mixed = mixedBundle } = value
  const releases = [software, ai, speech, mixed]
  const dictionary = new Map<string, string>()
  const pairs = Object.entries(software.words)
  check(pairs.length >= 400 && pairs.length <= 5000 && software.words.github === 'GitHub' && software.words.typescript === 'TypeScript')
  for (const [from, to] of pairs) {
    // The source is trusted for casing and separators only, never rewrites.
    check([from, to].every(s => term.test(s) && s.trim() === s && !s.includes('  '))
      && from === from.toLowerCase() && spelling(from) === spelling(to))
    dictionary.set(from, to)
  }
  check(ai.titles.length >= 250 && ai.titles.length <= 3000
    && ai.titles.includes('DeepSeek') && ai.titles.includes('Qwen'))
  for (const name of ai.titles) {
    check(name.length < 128)
    // A catalogue also contains common words such as Make, Sync and Pi. Only
    // take distinctive casing, multi-word brands or selected single names.
    if (!term.test(name) || name.trim() !== name || name.includes('  ')) continue
    if (!selectedNames.has(name) && !/[a-z0-9][A-Z]| [A-Z]|^[A-Z]{3,}$/.test(name)) continue
    if (!dictionary.has(name.toLowerCase())) dictionary.set(name.toLowerCase(), name)
  }
  // Also accept the spaced spelling when the source only lists its alias.
  for (const name of [...dictionary.values(), 'MLX']) {
    if (!dictionary.has(name.toLowerCase())) dictionary.set(name.toLowerCase(), name)
  }
  const aliases = reviewedAliases(speech.aliases, speechBundle.aliases)
  for (const [from, to] of Object.entries(aliases)) dictionary.set(from, to)
  check(mixed.names.length >= 120 && mixed.names.length <= 2000
    && new Set(mixed.names).size === mixed.names.length && mixed.names.includes('IP地址')
    && mixed.names.includes('AI模型') && mixed.names.includes('Go语言'))
  const beforeMixed = dictionary.size
  for (const name of mixed.names) {
    check(mixedName(name))
    const key = name.toLowerCase()
    // A standalone spelling (e.g. iOS) already matches before Han text and
    // should keep responding to personal exceptions for that shorter form.
    const prefix = key.match(/^[a-z0-9]+/u)?.[0]
    check(prefix)
    if (dictionary.has(prefix)) continue
    check(!dictionary.has(key))
    dictionary.set(key, name)
  }
  const rules = Array.from(dictionary, ([from, to]) => ({ from, to }))
  // Every published spelling must also be a valid override or mask.
  for (const rule of rules) validateTerms([rule])
  return {
    rules,
    info: {
      name: `CasePolice ${software.version} · LobeHub ${ai.version} · asr-polish ${speech.version} · Rime Wanxiang ${mixed.version}`,
      url: `https://github.com/${police}/tree/v${software.version}/packages/case-police/dict`,
      aiUrl: `https://github.com/${lobe}/blob/v${ai.version}/src/toc.json`,
      speechUrl: `https://github.com/${polish}/blob/v${speech.version}/${speechPath}`,
      mixedUrl: `https://github.com/${wanxiang}/blob/v${mixed.version}/${mixedPath}`,
      speechCount: Object.keys(aliases).length,
      mixedCount: dictionary.size - beforeMixed,
      count: rules.length,
      updatedAt: new Date(Math.max(...releases.map(item => Date.parse(item.updatedAt)))).toISOString(),
    },
  }
}
