import type { SourceInfo } from './glossary-source.js'

export type GrantScope = 'local' | 'shared'
export interface Grant { workspaceId: string; path: string; scope: GrantScope }

// Authorizations live in the profile. The glossary data stays in its project.
export interface Sharing {
  version: 1
  grants: Grant[]
  isolated: string[]
  external: string[]
  pending: string[]
  desktop?: { enabled: boolean; exceptions: string[] }
}

export interface WorkspaceInfo {
  id: string
  title: string
  paths: string[] // Main directory first, then the rest of the saved environment.
}

export interface DirectoryInfo {
  path: string
  stamp: string // Detect file changes between inspection and consent, even at the same counts.
  aliases: string[] // Pending legacy paths for this physical directory.
  status: 'ready' | 'missing' | 'invalid' | 'unreadable' | 'changed'
  ruleCount: number
  exampleCount: number
  selectedCount: number
  pinnedCount: number
  dictationCount: number
  masks: string[]
}

export interface WorkspaceDiscoveryView {
  base: SourceInfo
  sharing: Sharing
  workspaces: WorkspaceInfo[]
  directories: DirectoryInfo[] // Authorized and pending directories only.
  desktopTerms: { from: string; to: string; key: string }[] // Before consent and per-key exceptions.
  overflow: { workspaceId: string; selected: string[]; pinned: string[] }[]
}

export interface ScopePreview {
  baseEnabled: boolean
  sources: { path: string; scope: 'workspace' | 'global'; status: DirectoryInfo['status'] }[]
  conflicts: { from: string; paths: string[] }[]
  selectedCount: number
  pinnedCount: number
  dynamicCount: number
  dictationCount: number
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

export function isSharing(value: unknown): value is Sharing {
  return record(value) && value.version === 1 && strings(value.isolated)
    && (value.desktop === undefined || (record(value.desktop)
      && typeof value.desktop.enabled === 'boolean' && strings(value.desktop.exceptions)))
    && strings(value.external) && strings(value.pending) && Array.isArray(value.grants)
    && value.grants.every(grant => record(grant)
      && typeof grant.workspaceId === 'string' && typeof grant.path === 'string'
      && (grant.scope === 'local' || grant.scope === 'shared'))
}
