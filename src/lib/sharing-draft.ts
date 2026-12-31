import type { DirectoryInfo, Grant, Sharing, WorkspaceDiscoveryView } from './sharing.js'
import { reject } from './workspace-form.js'

export function grantFor(sharing: Sharing, workspaceId: string, path: string) {
  return sharing.grants.find(g => g.workspaceId === workspaceId && g.path === path)
}

// Changing a scope must not move the directory behind newer grants in the local budgets.
export function withGrant(sharing: Sharing, workspaceId: string, path: string, scope: Grant['scope'] | 'off'): Sharing {
  const current = grantFor(sharing, workspaceId, path)
  const grants = scope === 'off' ? sharing.grants.filter(g => g !== current)
    : current ? sharing.grants.map(g => g === current ? { ...g, scope } : g)
    : [...sharing.grants, { workspaceId, path, scope }]
  return { ...sharing, grants }
}

export function withExternal(sharing: Sharing, path: string, enable: boolean): Sharing {
  if (enable && sharing.external.includes(path)) reject('duplicate')
  return { ...sharing, external: enable ? [...sharing.external, path] : sharing.external.filter(p => p !== path) }
}

export function legacyGroups(view: WorkspaceDiscoveryView) {
  return view.directories.filter(info => info.aliases.length > 0)
}

// Legacy local privileges followed the old normalized main path, before symlink resolution.
export function legacyOwners(view: WorkspaceDiscoveryView, source: DirectoryInfo) {
  return view.workspaces.filter(ws => source.aliases.includes(ws.paths[0]))
}

export type Decision = { kind: 'bind'; grants: Grant[] } | { kind: 'external' } | { kind: 'disable' }
export interface Selection { source: DirectoryInfo; decision: Decision }

export function selectGrant(decision: Decision | undefined, grant: Grant): Decision | undefined {
  const before = decision?.kind === 'bind' ? decision.grants : []
  const current = before.find(g => g.workspaceId === grant.workspaceId && g.path === grant.path)
  const grants = !current ? [...before, grant] : current.scope === grant.scope ? before.filter(g => g !== current)
    : before.map(g => g === current ? grant : g)
  return grants.length ? { kind: 'bind', grants } : undefined
}

export function stillPending(view: WorkspaceDiscoveryView, source: DirectoryInfo) {
  return legacyGroups(view).some(group => group.path === source.path && group.aliases.length === source.aliases.length
    && group.aliases.every(alias => source.aliases.includes(alias)))
}

export function migrate(view: WorkspaceDiscoveryView, rows: Selection[]): Sharing {
  let next = view.sharing
  const bound: Grant[] = []
  for (const { source, decision } of rows) {
    if (!stillPending(view, source)) reject('changed')
    next = { ...next, pending: next.pending.filter(path => !source.aliases.includes(path)) }
    if (decision.kind === 'external') next = withExternal(next, source.path, true)
    if (decision.kind !== 'bind') continue
    for (const grant of decision.grants) {
      const { workspaceId, path, scope } = grant
      if (!view.workspaces.some(ws => ws.id === workspaceId && ws.paths.includes(path))) reject('changed')
      if (bound.some(g => g.workspaceId === workspaceId && g.path === path)) reject('duplicate')
      bound.push(grant)
      next = withGrant(next, workspaceId, path, scope)
    }
  }
  return next
}
