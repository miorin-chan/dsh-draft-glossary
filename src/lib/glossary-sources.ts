import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { termKey, type Rule } from '@miorin/text-morphisms/glossary'
import { checkSharing, fail, workspaceDirectory } from './authorizations.js'
import { mergePlans } from './merge-plans.js'
import type { DirectoryInfo, Sharing, WorkspaceDiscoveryView } from './sharing.js'
import { createWorkspacePlanCache, inspectPath, type LoadedWorkspacePlan } from './workspace-plans.js'

type Registry = Context['workspaceRegistry']
type Scope = 'workspace' | 'global'
interface Source { path: string; scope: Scope; legacy: boolean; plan: LoadedWorkspacePlan }

function describe(path: string, plan: LoadedWorkspacePlan, aliases: string[] = []): DirectoryInfo {
  return {
    path, aliases, stamp: plan.stamp, status: plan.ready ? 'ready' : plan.stamp,
    ruleCount: plan.ready ? plan.rules.length : 0,
    exampleCount: plan.ready ? plan.examples.length : 0,
    selectedCount: plan.ready ? plan.selected.length : 0,
    pinnedCount: plan.ready ? plan.examples.filter(item => item.pinned).length : 0,
    dictationCount: plan.ready ? plan.dictationKeys.size : 0,
    masks: plan.ready ? plan.rules.filter(rule => rule.to === null).map(rule => rule.from) : [],
  }
}

function aliasesByPath(paths: string[]) {
  const aliases = new Map<string, string[]>()
  for (const original of paths) {
    let path: string
    try { path = inspectPath(original).path } catch { path = original }
    const group = aliases.get(path) ?? []
    group.push(original)
    aliases.set(path, group)
  }
  return aliases
}

export function createSources(registry: Registry) {
  const cache = createWorkspacePlanCache()

  function inspect(path: unknown): DirectoryInfo {
    const resolved = inspectPath(path)
    const plan = resolved.failure ? { ready: false as const, stamp: resolved.failure } : cache.read(resolved.path)
    return describe(resolved.path, plan)
  }

  // Filter before reading the filesystem. Paths in a non-receiving workspace
  // must not even be consulted for conflicts or for glossary version checks.
  function resolve(
    sharing: Sharing, id: string | null, base: readonly Rule[], dictation: 'workspace' | 'desktop' = 'workspace',
  ) {
    const workspace = id !== null ? registry.get(id as WorkspaceId) : undefined
    if (id !== null && !workspace) fail('changed')
    const receive = id === null || !sharing.isolated.includes(id)
    const main = workspace && sharing.pending.length ? registry.environments.mainDirectory(workspace.defaultEnvironmentId) : undefined
    const active = new Map<string, Source>()
    function include(path: string, scope: Scope, legacy = false) {
      if (!active.has(path)) active.set(path, { path, scope, legacy, plan: cache.read(path) })
    }
    for (const grant of sharing.grants) {
      if (grant.workspaceId === id) include(grant.path, 'workspace')
    }
    if (main && sharing.pending.includes(main)) include(inspectPath(main).path, 'workspace', true)
    if (receive) {
      for (const grant of sharing.grants) {
        if (grant.scope === 'shared') include(grant.path, 'global')
      }
      for (const path of sharing.external) include(path, 'global')
      for (const path of aliasesByPath(sharing.pending).keys()) include(path, 'global', true)
    }
    const sources = [...active.values()]
    const merged = mergePlans(base, sources.flatMap(({ path, scope, legacy, plan }) =>
      plan.ready ? [{ path, scope, legacy, plan }] : []), dictation)
    return { ...merged, sources }
  }

  function discover(
    base: WorkspaceDiscoveryView['base'], baseRules: readonly Rule[], current: Sharing, draft?: unknown,
  ): WorkspaceDiscoveryView {
    const workspaces = registry.list().map(ws => workspaceDirectory(registry, ws.id))
    const sharing = draft === undefined ? current : checkSharing(draft)
    const { grants, pending, external, isolated } = sharing
    // Reject invented legacy paths before resolving any directory aliases.
    if (draft !== undefined && pending.some(path => !current.pending.includes(path))) fail('invalid')
    const paths = new Set([...external, ...grants.map(grant => grant.path)])
    const aliases = aliasesByPath(pending)
    const all = new Set([...paths, ...aliases.keys()])
    cache.prune(all)
    if (draft !== undefined) {
      function requirePlan(path: string) {
        const plan = cache.read(path)
        if (!plan.ready) fail(plan.stamp === 'missing' ? 'missingPlan' : plan.stamp)
      }
      for (const group of aliasesByPath(current.pending).values()) {
        const kept = group.filter(path => pending.includes(path))
        if (kept.length && kept.length !== group.length) fail('duplicate')
      }
      if (isolated.some(id => !workspaces.some(ws => ws.id === id))) fail('changed')
      for (const { workspaceId, path, scope } of grants) {
        if (!workspaces.some(ws => ws.id === workspaceId && ws.paths.includes(path))) fail('changed')
        const prior = current.grants.find(g => g.workspaceId === workspaceId && g.path === path)
        if (!prior || (scope === 'shared' && prior.scope === 'local')) requirePlan(path)
      }
      for (const path of external) {
        if (!current.external.includes(path)) requirePlan(path)
      }
      for (const path of paths) if (aliases.has(path)) fail('duplicate')
    }
    const directories = [...all].map(path => describe(path, cache.read(path), aliases.get(path)))
    const { rules, dictationKeys } = resolve(sharing, null, baseRules, 'desktop')
    const desktopTerms = rules.flatMap(({ from, to, source }) => {
      if (source !== 'global' || to === null) return []
      const key = termKey(from)
      return dictationKeys.has(key) ? [{ from, to, key }] : []
    })
    const overflow = workspaces.flatMap(ws => {
      if (grants.filter(g => g.workspaceId === ws.id).length + Number(pending.includes(ws.paths[0])) < 2) return []
      const { overflow } = resolve(sharing, ws.id, baseRules)
      return overflow.selected.length || overflow.pinned.length ? [{ workspaceId: ws.id, ...overflow }] : []
    })
    return { base, workspaces, directories, sharing, desktopTerms, overflow }
  }

  return { inspect, discover, resolve }
}
