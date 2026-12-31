import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import { checkSharing } from './authorizations.js'
import { record, type Grant } from './sharing.js'

const namespace = 'dsh-draft-glossary'
type WatchContext = Pick<Context, 'on' | 'effect' | 'workspaceRegistry' | 'inject' | 'logger'>
type Expired = (workspaceId: string, path?: string) => boolean

function grantKey({ workspaceId, path, scope }: Grant) {
  return JSON.stringify([workspaceId, path, scope])
}

// Only a complete saved environment proves that a resource was removed.
// DSH stores physical paths here, including directories that are currently offline.
function directories(registry: Context['workspaceRegistry'], workspace: Workspace) {
  const resources = registry.environments.get(workspace.defaultEnvironmentId)?.resources
  if (!resources?.length || resources.some(item => item.kind !== 'dir' || typeof item.path !== 'string' || !item.path)) {
    throw new Error('Unable to read the saved workspace environment')
  }
  return new Set(resources.map(item => item.path))
}

export function watchSharing(ctx: WatchContext) {
  const registry = ctx.workspaceRegistry
  ctx.inject(['settings'], scope => {
    const { settings } = scope
    const { signal } = scope.fiber
    let started = false
    let writes = Promise.resolve()
    // SDK errors may contain the complete settings document.
    const warn = (reason: string) => ctx.logger.warn(`Draft glossary cleanup failed to ${reason}`)

    function read() {
      const row = settings.describe({ redactSecrets: true }).find(item => item.ns === namespace)
      if (!row) return
      if (!record(row.value) || !Number.isSafeInteger(row.revision)) throw new Error('Invalid glossary settings')
      if (row.value.sharing === undefined) return { revision: row.revision, sharing: undefined }
      return { revision: row.revision, sharing: checkSharing(row.value.sharing) }
    }

    // Capture the exact grants before queuing the write. Re-adding a directory
    // must not undo its removal, and a later unrelated grant must survive a retry.
    function remove(expired: Expired, snapshot = read()) {
      if (!snapshot?.sharing) return
      const owners = snapshot.sharing.grants.map(grant => grant.workspaceId)
      const ids = new Set([...snapshot.sharing.isolated, ...owners].filter(id => expired(id)))
      const keys = new Set(snapshot.sharing.grants.filter(g => expired(g.workspaceId, g.path)).map(grantKey))
      if (!ids.size && !keys.size) return

      writes = writes.then(async () => {
        let current: ReturnType<typeof read> = snapshot
        for (let attempt = 0; !signal.aborted && current?.sharing; attempt++) {
          const { sharing, revision } = current
          const isolated = sharing.isolated.filter(id => !ids.has(id))
          const grants = sharing.grants.filter(g => !ids.has(g.workspaceId) && !keys.has(grantKey(g)))
          if (grants.length === sharing.grants.length && isolated.length === sharing.isolated.length) return
          try {
            await settings.update(namespace, { sharing: { ...sharing, grants, isolated } }, revision)
            return
          } catch (error) {
            if (!record(error) || error.code !== 'SETTINGS_CONFLICT' || attempt >= 2) throw error
            if (signal.aborted) return
            current = read()
          }
        }
      }).catch(() => warn('save the revised settings'))
    }

    // The plugin may have been disabled while the workspace was removed.
    // Settings only exposes ready entries, so retry on the first publication.
    function start() {
      if (started || signal.aborted) return
      try {
        const snapshot = read()
        if (!snapshot) return
        if (!snapshot.sharing) {
          started = true
          return
        }
        const workspaces = new Map<string, Workspace>(registry.list().map(ws => [ws.id, ws]))
        const paths = new Map<string, Set<string>>()
        for (const id of new Set(snapshot.sharing.grants.map(grant => grant.workspaceId))) {
          const ws = workspaces.get(id)
          if (!ws) continue
          try { paths.set(id, directories(registry, ws)) } catch { warn('read a workspace environment') }
        }
        remove((id, path) => !workspaces.has(id) || (path !== undefined && paths.get(id)?.has(path) === false), snapshot)
        started = true
      } catch {
        warn('read the initial workspace or settings snapshot')
      }
    }
    scope.on('settings/document-updated', ns => {
      if (ns === namespace && !started) queueMicrotask(start)
    })
    queueMicrotask(start)

    // DSH updates workspace order before deleting the row and may roll that
    // order back. Only the durable row deletion revokes the workspace itself.
    scope.on('domain/changed', change => {
      if (change.domain !== 'workspace') return
      try {
        if (change.table === 'workspaces' && change.operation === 'deleted') {
          remove(id => id === change.key)
        } else if (change.table === 'environments' && change.operation === 'put') {
          const ws = registry.list().find(item => item.defaultEnvironmentId === change.key)
          if (!ws) return // Environment creation precedes workspace registration.
          const paths = directories(registry, ws)
          remove((id, path) => id === ws.id && path !== undefined && !paths.has(path))
        }
      } catch {
        warn('read a workspace or settings change')
      }
    })
  })
}
