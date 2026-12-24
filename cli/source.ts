// Reads Redmine, from a CSV it exported or from its API, into the sync core's
// terms, and (API, both ways) writes to it.

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { errorLine } from '../hooks/cli'
import { decodeText, prioritiesOf, readExport, refFor, statusesOf, toRemoteRow } from '../hooks/csv'
import type { Strings } from '../hooks/i18n'
import {
  PAGE,
  defaultPriorityMap,
  defaultStatusMap,
  headers,
  normalizeUrl,
  readCreated,
  readCurrentUser,
  readError,
  readIssues,
  readPriorities,
  readStatuses,
  toRemoteItem,
  urls,
} from '../hooks/redmine'
import type { RedminePriority, RedmineStatus } from '../hooks/redmine'
import type { RemoteItem } from '../hooks/sync'
import { textileToMarkdown } from '../hooks/textile'
import type { SyncSettings } from '../types'
import type { texts } from './strings'

type Texts = ReturnType<typeof texts>

/** A problem to tell the person; it ends the run. */
export class Problem extends Error {}

export type Maps = { status: Record<string, string>; priority: Record<string, string> }
export type Meta = { statusId: number | string; priorityId: number | string | null }

export type Source = {
  items: RemoteItem[]
  statuses: RedmineStatus[]
  priorities: RedminePriority[]
  /** By the source's ids (a CSV's are its names). */
  maps: Maps
  meta: Record<string, Meta>
  /** By name, new ones included, to keep; and those new this time. */
  names: Maps
  fresh: Maps
  warnings: string[]
  api?: Api
}

const fold = (text: string) => text.trim().toLowerCase()

/**
 * The mapping of each name: the one kept, when Backlog.md still has where it
 * goes, else the default. Kept by name, which a CSV and the API share.
 */
function mapNames(
  remote: { id: number | string; name: string }[],
  defaults: Record<string, string>,
  kept: Record<string, string>,
  targets: string[],
  canSkip: boolean,
) {
  const byId: Record<string, string> = {}
  const names = { ...kept }
  const fresh: Record<string, string> = {}
  for (const one of remote) {
    const known = kept[one.name]
    const target = known === '' && canSkip ? '' : targets.find(to => known !== undefined && fold(to) === fold(known))
    if (target === undefined) fresh[one.name] = defaults[String(one.id)] ?? ''
    names[one.name] = target ?? defaults[String(one.id)] ?? ''
    byId[String(one.id)] = names[one.name] as string
  }
  return { byId, names, fresh }
}

function mapped(statuses: RedmineStatus[], priorities: RedminePriority[], settings: SyncSettings, order: string[], levels: string[]) {
  const status = mapNames(statuses, defaultStatusMap(statuses, order), settings.statusMap, order, false)
  const priority = mapNames(priorities, defaultPriorityMap(priorities, levels), settings.priorityMap, levels, true)
  return {
    statuses,
    priorities,
    maps: { status: status.byId, priority: priority.byId },
    names: { status: status.names, priority: priority.names },
    fresh: { status: status.fresh, priority: priority.fresh },
  }
}

/** A description in Markdown. A NUL cannot be passed to a command. */
const markdownOf = (settings: SyncSettings, text: string) => {
  const clean = text.replace(/\0/g, '').replace(/\r\n?/g, '\n')
  return settings.textFormat === 'markdown' ? clean : textileToMarkdown(clean)
}

export function readCsv(file: string, settings: SyncSettings, order: string[], levels: string[], shared: Strings): Source {
  const full = path.resolve(/^~[\\/]/.test(file) ? path.join(homedir(), file.slice(2)) : file)
  let bytes: Uint8Array
  try {
    bytes = readFileSync(full)
  } catch (error) {
    throw new Problem(shared.fileUnreadable(full, (error as Error).message))
  }
  const read = readExport(decodeText(bytes))
  if (!('rows' in read)) throw new Problem(shared.csvColumns(read.headers.filter(Boolean).slice(0, 12).join(', ')))
  // An issue listed twice would be created twice.
  const rows = [...new Map(read.rows.map(row => [row.id, row])).values()]
  const map = mapped(statusesOf(rows), prioritiesOf(rows), settings, order, levels)
  const base = normalizeUrl(settings.url)
  return {
    ...map,
    items: rows.map(row =>
      toRemoteRow(base, { ...row, description: markdownOf(settings, row.description) }, read.skip, map.maps.status, map.maps.priority, order[0] ?? ''),
    ),
    meta: Object.fromEntries(rows.map(row => [String(row.id), { statusId: row.status, priorityId: row.priority || null }])),
    warnings: read.skip.length > 0 ? [shared.csvMissing(read.skip.map(field => shared.fieldNames[field] ?? field).join(', '))] : [],
  }
}

export type Api = ReturnType<typeof connect>

/** Redmine's API with the key, which goes in its header and nowhere else. */
export function connect(base: string, project: string, key: string, t: Texts, shared: Strings) {
  /** Throws a Problem on anything but a success. */
  async function call(method: string, url: string, body?: unknown): Promise<string> {
    let answer: Response
    let text: string
    try {
      answer = await fetch(url, {
        method,
        headers: headers(key, body !== undefined),
        body: body === undefined ? undefined : JSON.stringify(body),
        // Following a redirect would hand the key to wherever it points.
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      })
      text = await answer.text()
    } catch (error) {
      const { message, cause } = error as Error & { cause?: { message?: string; code?: string } }
      throw new Problem(shared.unreachable(errorLine(cause?.message || cause?.code || message, '?').replaceAll(key, '…')))
    }
    if (answer.ok) return text
    if (answer.status >= 300 && answer.status < 400) throw new Problem(t.redirect(answer.headers.get('location') ?? '?'))
    if (answer.status === 401) throw new Problem(t.wrongKey)
    if (answer.status === 403) throw new Problem(shared.forbidden)
    if (answer.status === 404) throw new Problem(method === 'GET' ? shared.noProject(project) : 'HTTP 404')
    throw new Problem(method === 'GET' ? shared.unexpected(readError(answer.status, text)) : readError(answer.status, text))
  }

  async function me(): Promise<number | undefined> {
    try {
      return readCurrentUser(await call('GET', urls.currentUser(base)))?.[0]
    } catch {
      return undefined
    }
  }

  return {
    call,
    me,
    async update(key: string, issue: Record<string, string | number>) {
      await call('PUT', urls.issue(base, key), { issue })
    },
    /** The status Redmine has the issue in: its workflow may drop a change without a word. */
    async statusOf(key: string): Promise<number | undefined> {
      const text = await call('GET', urls.issue(base, key))
      return readIssues(`{"issues":[${(JSON.stringify((JSON.parse(text) as { issue?: unknown }).issue) ?? '')}]}`)?.issues[0]?.statusId
    },
    async create(issue: Record<string, string | number>): Promise<number> {
      const id = readCreated(await call('POST', urls.create(base), { issue: { project_id: project, ...issue } }))
      if (id === undefined) throw new Problem(shared.unexpected('issue'))
      return id
    },
  }
}

/** Whether the key would cross a network unencrypted. */
export const isExposed = (base: string) => /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?:[:\/]|$))/i.test(base)

/** What Redmine has for statuses and priorities, and where each goes. */
export async function readLists(api: Api, base: string, settings: SyncSettings, order: string[], levels: string[], shared: Strings) {
  const statuses = readStatuses(await api.call('GET', urls.statuses(base)))
  if (!statuses) throw new Problem(shared.unexpected('issue_statuses'))
  let priorities: RedminePriority[] = []
  const warnings: string[] = []
  try {
    priorities = readPriorities(await api.call('GET', urls.priorities(base))) ?? []
  } catch (error) {
    // Without them priorities are left alone, as the pane does.
    warnings.push((error as Error).message)
  }
  return { ...mapped(statuses, priorities, settings, order, levels), warnings }
}

export async function readApi(settings: SyncSettings, key: string, order: string[], levels: string[], t: Texts, shared: Strings): Promise<Source> {
  const base = normalizeUrl(settings.url)
  if (!base) throw new Problem(t.needUrl)
  const project = settings.project.trim()
  if (!project) throw new Problem(t.needProject)
  if (!key) throw new Problem(t.needKey)
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(t.badKey)
  const api = connect(base, project, key, t, shared)

  await api.call('GET', urls.project(base, project))
  const map = await readLists(api, base, settings, order, levels, shared)
  const warnings = [...(isExposed(base) ? [t.plainHttp] : []), ...map.warnings]
  const issues = new Map<number, NonNullable<ReturnType<typeof readIssues>>['issues'][number]>()
  for (let offset = 0; ; offset += PAGE) {
    const page = readIssues(await api.call('GET', urls.issues(base, project, offset, settings.onlyMine)))
    if (!page) throw new Problem(shared.unexpected('issues'))
    for (const issue of page.issues) issues.set(issue.id, issue)
    if (page.issues.length === 0 || offset + PAGE >= page.total) break
  }
  const all = [...issues.values()]
  return {
    ...map,
    items: all.map(issue =>
      toRemoteItem(base, { ...issue, description: markdownOf(settings, issue.description) }, map.maps.status, map.maps.priority, order[0] ?? ''),
    ),
    meta: Object.fromEntries(all.map(issue => [String(issue.id), { statusId: issue.statusId, priorityId: issue.priorityId }])),
    warnings,
    api,
  }
}

/** Whether a reference names this issue: "#12", or its URL on any server. */
export const namesIssue = (ref: string, key: string) => ref === `#${key}` || ref.endsWith(`/issues/${key}`)

/** Whether it is one a new link can be made from: "#12", or its URL on this one. */
export const isRefOf = (ref: string, key: string, base: string | undefined) => ref === `#${key}` || ref === refFor(base, Number(key))
