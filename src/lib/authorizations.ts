import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { readVolatile, type VolatileLike } from '@miorin/dsh-plugin-knobs-ui/host'
import { termKey } from '@miorin/text-morphisms/glossary'
import { validId, validateSpellings, validateWorkspacePaths, WORKSPACE_PATH_LIMIT } from './glossary.js'
import { isSharing, type Sharing, type WorkspaceInfo } from './sharing.js'
import { normalizeWorkspacePath } from './workspace-plans.js'

export interface GlossaryHostConfig {
  readonly baseEnabled?: VolatileLike<boolean> | boolean
  readonly paths?: VolatileLike<readonly string[]> | readonly string[]
  readonly sharing?: VolatileLike<Sharing> | Sharing
}

export function fail(code: 'invalid' | 'changed' | 'unavailable' | 'limit' | 'duplicate' | 'missingPlan' | 'unreadable'): never {
  throw Object.assign(new Error(code), { code })
}

type Registry = Context['workspaceRegistry']

// The registry stores physical paths. Re-resolving those paths here could confer
// authorization on a new target when an old directory is replaced by a link.
export function workspaceDirectory(registry: Registry, id: string): WorkspaceInfo {
  const workspace = registry.get(id as WorkspaceId)
  if (!workspace) fail('changed')
  const env = registry.environments.get(workspace.defaultEnvironmentId)
  if (!env) fail('unavailable')
  const main = registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  const others = env.resources.map(resource => resource.path).filter(path => path !== main)
  return { id, title: workspace.title, paths: [main, ...others] }
}

export function checkSharing(value: unknown): Sharing {
  if (!isSharing(value) || !value.isolated.every(validId)) fail('invalid')
  const { grants, external, pending, isolated, desktop } = value
  if (desktop) {
    // Exceptions may span multiple plans and outlive a removed directory.
    validateSpellings(desktop.exceptions, Infinity)
    if (desktop.exceptions.some(key => key !== termKey(key))) fail('invalid')
  }
  if (new Set(isolated).size !== isolated.length) fail('duplicate')
  const seen = new Set<string>()
  for (const { workspaceId, path } of grants) {
    if (!validId(workspaceId)) fail('invalid')
    const key = JSON.stringify([workspaceId, path])
    if (seen.has(key)) fail('duplicate')
    seen.add(key)
  }
  const allPaths = new Set([...external, ...grants.map(g => g.path)])
  if (new Set([...allPaths, ...pending]).size > WORKSPACE_PATH_LIMIT) fail('limit')
  validateWorkspacePaths([...allPaths])
  for (const path of allPaths) {
    if (normalizeWorkspacePath(path) !== path) fail('invalid')
  }
  if (new Set(external).size !== external.length || new Set(pending).size !== pending.length) {
    fail('duplicate')
  }
  return value
}

// Keep legacy main-directory matching until that specific directory is reviewed.
// A versioned record, including an empty one, always supersedes inherited paths.
function readSharing(config: GlossaryHostConfig): Sharing {
  const sharing = readVolatile<Sharing | undefined>(config.sharing, undefined)
  if (sharing !== undefined) return checkSharing(sharing)
  const raw = readVolatile<readonly string[]>(config.paths, [])
  const pending = new Set<string>()
  for (const path of raw) {
    // Keep a malformed historical path visible and removable without trying to read it.
    try { pending.add(normalizeWorkspacePath(path)) } catch { pending.add(path) }
  }
  return checkSharing({ version: 1, grants: [], isolated: [], external: [], pending: [...pending] })
}

export function currentSettings(registry: Registry, config: GlossaryHostConfig) {
  const baseEnabled = readVolatile(config.baseEnabled, true)
  const current = readSharing(config)
  // Never wait for a persisted cleanup before excluding expired permissions.
  const isolated = current.isolated.filter(id => registry.get(id as WorkspaceId))
  const grants = current.grants.filter(grant => {
    const ws = registry.get(grant.workspaceId as WorkspaceId)
    if (!ws) return false
    const env = registry.environments.get(ws.defaultEnvironmentId)
    if (!env) fail('unavailable')
    return env.resources.some(resource => resource.path === grant.path)
  })
  return { baseEnabled, sharing: { ...current, grants, isolated } }
}
