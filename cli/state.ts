// What the command keeps for each project between runs: links, bases,
// mappings and settings. It lives in the user's own configuration folder,
// never inside the project, so it cannot end up in Git. The API key is never
// part of it (local.ts keeps that, when asked to).

import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { readSyncStore } from '../hooks/sync'
import type { SyncLink, SyncSettings } from '../types'

/** `needsRef`: the task's reference to its issue could not be written yet. */
export type Link = SyncLink & { needsRef?: boolean }

export type State = {
  settings: SyncSettings
  links: Record<string, Link>
  lastSync?: string
  /** Issues whose description differs from the task's: read again each time. */
  dirty: string[]
}

export function stateFolder(): string {
  const own = process.env.BACKLOG_SYNC_HOME
  if (own) return path.resolve(own)
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(homedir(), 'AppData', 'Roaming'), 'backlog-sync')
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Application Support', 'backlog-sync')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config'), 'backlog-sync')
}

/** The project's file: its folder's name, to be recognised, and a hash of its whole path. */
export function stateFile(root: string): string {
  let real = root
  try {
    real = realpathSync.native(root)
  } catch {
    // The path as given.
  }
  const id = createHash('sha256').update(process.platform === 'win32' ? real.toLowerCase() : real).digest('hex').slice(0, 12)
  const name = path.basename(real).replace(/[^\w.-]+/g, '_') || 'project'
  return path.join(stateFolder(), `${name}-${id}.json`)
}

const FRESH = { settings: { provider: 'redmine' } }

/** Throws when the file is there but cannot be read: starting over would forget the links. */
export function loadState(file: string): State {
  let raw: unknown = FRESH
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const kept = readSyncStore(raw)
  const dirty = (raw as { dirty?: unknown }).dirty
  return {
    settings: kept.settings ?? (readSyncStore(FRESH).settings as SyncSettings),
    links: kept.data.links,
    lastSync: kept.data.lastSync,
    dirty: Array.isArray(dirty) ? dirty.map(String) : [],
  }
}

export function saveState(file: string, root: string, state: State) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const { settings, links, lastSync, dirty } = state
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify({ project: root, settings, data: { links, lastSync }, dirty }, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, file)
}
