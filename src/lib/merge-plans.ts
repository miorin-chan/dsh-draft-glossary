import {
  PINNED_LIMIT, cycleKeys, exampleKey, mergeTerms, termKey,
  type Example, type Rule,
} from '@miorin/text-morphisms/glossary'
import { VOCABULARY_LIMIT } from './glossary.js'
import type { ParsedWorkspacePlan } from './workspace-plans.js'

interface PlanSource {
  path: string
  scope: 'workspace' | 'global'
  legacy: boolean
  plan: ParsedWorkspacePlan
}

function mergeRules(base: readonly Rule[], sources: readonly PlanSource[]) {
  const layers: Record<PlanSource['scope'], Rule[]> = { workspace: [], global: [] }
  const groups = sources.map(({ path, scope, legacy, plan }) => {
    const rules = scope === 'global' && !legacy ? plan.rules.filter(rule => rule.to !== null) : plan.rules
    layers[scope].push(...rules)
    return { path, scope, rules }
  })
  const rules = mergeTerms(base, layers.global, layers.workspace)

  // mergeTerms reserves both masks and conflicts with a null target. Only those keys need provenance.
  const masked = new Map<string, { scope: PlanSource['scope']; from: string; paths: string[]; hasTarget: boolean }>()
  for (const { from, to, source } of rules) {
    if (source !== 'base' && to === null) {
      masked.set(termKey(from), { scope: source, from, paths: [], hasTarget: false })
    }
  }
  if (masked.size && groups.length > 1) {
    for (const { path, scope, rules } of groups) {
      for (const { from, to } of rules) {
        const mask = masked.get(termKey(from))
        if (mask?.scope !== scope) continue
        mask.paths.push(path)
        // A non-null declaration in the winning layer means the null result was a conflict.
        if (to !== null) mask.hasTarget = true
      }
    }
  }
  const conflicts = [...masked.values()].filter(mask => mask.hasTarget).map(({ from, paths }) => ({ from, paths }))
  return { rules, conflicts, masked }
}

// Sources already identify distinct readable directories in grant order.
export function mergePlans(
  base: readonly Rule[], sources: readonly PlanSource[], dictation: 'workspace' | 'desktop' = 'workspace',
) {
  const { rules, conflicts, masked } = mergeRules(base, sources)
  const workspace = sources.filter(source => source.scope === 'workspace')
  const global = sources.filter(source => source.scope === 'global')
  const corrections = dictation === 'desktop' ? global.filter(source => !source.legacy) : workspace
  const needsCycles = workspace.some(({ plan }) => plan.selected.length)
    || corrections.some(({ plan }) => plan.dictationKeys.size)
  const cycles = needsCycles ? cycleKeys(rules) : undefined
  const dictationKeys = new Set<string>()
  for (const { plan } of corrections) {
    for (const key of plan.dictationKeys) {
      if (!masked.has(key) && !cycles?.has(key)) dictationKeys.add(key)
    }
  }
  const words = new Map<string, string>()
  for (const { plan } of workspace) {
    // allowCollision targets may intentionally have no matching rule.
    for (const word of plan.selected) {
      const key = termKey(word)
      if (!words.has(key) && !cycles?.has(key) && masked.get(key)?.scope !== 'workspace') words.set(key, word)
    }
  }
  const vocabulary = [...words.values()]
  const selected = vocabulary.slice(0, VOCABULARY_LIMIT)
  const overflow = { selected: vocabulary.slice(VOCABULARY_LIMIT), pinned: [] as string[] }

  const workspaceExamples: Example[] = []
  const globalExamples: Example[] = []
  const seen = new Set<string>()
  let pinned = 0
  for (const { scope, plan } of [...workspace, ...global]) {
    for (const item of plan.examples) {
      const key = exampleKey(item.text)
      if (seen.has(key)) continue
      seen.add(key)
      if (scope === 'global') {
        globalExamples.push({ text: item.text })
      } else if (item.pinned && pinned < PINNED_LIMIT) {
        workspaceExamples.push({ text: item.text, pinned: true })
        pinned++
      } else {
        if (item.pinned) overflow.pinned.push(item.text)
        workspaceExamples.push({ text: item.text })
      }
    }
  }
  return { rules, selected, dictationKeys, workspaceExamples, globalExamples, conflicts, overflow }
}
