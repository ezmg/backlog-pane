// One sync, as the pane's "Sync now" does it, with Node instead of the
// engine. hooks/sync.ts decides; this reads both sides, carries it out, and
// keeps the links of what went through.
//
// Three things go further than the pane, because here nobody is watching the
// board when it runs: a task is only taken for an issue's while it still
// references it; a task found by its reference with no kept link never has a
// differing field overwritten (it is a conflict); and a description is read
// again whenever Redmine's changed, so an earlier edit is not missed.

import { args, createdId, errorLine, readTaskList, readTaskView } from '../hooks/cli'
import type { Strings } from '../hooks/i18n'
import { issueBody, issueIdOf, issueUrl, normalizeUrl } from '../hooks/redmine'
import { FIELDS, changedFields, needsRead, plan } from '../hooks/sync'
import type { Change, Conflict, Field, Fields, LocalItem, RemoteItem } from '../hooks/sync'
import { markdownToTextile } from '../hooks/textile'
import type { TaskSummary } from '../types'
import type { Run } from './backlog'
import { Problem, isRefOf, namesIssue } from './source'
import type { Source } from './source'
import type { Link, State } from './state'
import type { texts } from './strings'

type Texts = ReturnType<typeof texts>
export type Backlog = (argv: string[]) => Promise<Run>
export type Side = 'remote' | 'local' | null

/** A base that equals neither side: what they last agreed on is not known. */
const UNKNOWN = '\u0000unknown'

const json = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').replace(/\r\n/g, '\n').trimEnd() === (b ?? '').replace(/\r\n/g, '\n').trimEnd()

/** The same text but for the white space, which Backlog.md tidies when it saves. */
const alike = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()

/** What Backlog.md has, as Redmine or the base spells it when only white space differs. */
const settle = (mine: string, ...spellings: (string | null | undefined)[]) =>
  spellings.find((one): one is string => typeof one === 'string' && alike(one, mine)) ?? mine

const labelOf = (type: string | undefined) => type?.replace(/,/g, ' ').trim() || undefined

async function each<T>(list: T[], work: (one: T) => Promise<void>, atOnce = 6) {
  const queue = [...list]
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let one = queue.shift(); one !== undefined; one = queue.shift()) await work(one)
    }),
  )
}

export async function listTasks(backlog: Backlog, t: Texts): Promise<TaskSummary[]> {
  const run = await backlog(args.list())
  const tasks = run.ok ? readTaskList(json(run.stdout)) : undefined
  if (!tasks) throw new Problem(t.noList(errorLine(run.stderr, '?')))
  return tasks
}

const fieldsOf = (task: TaskSummary): LocalItem['fields'] => ({
  title: task.title,
  status: task.status,
  priority: task.priority?.toLowerCase() ?? null,
})

export type Result = {
  created: number
  updated: number
  sent: number
  conflicts: Conflict[]
  /** What Backlog.md has that Redmine does not (read only). */
  differs: string[]
  warnings: string[]
  /** Something could not be done. */
  isPartial: boolean
}

export async function sync(input: {
  source: Source
  state: State
  backlog: Backlog
  isDryRun: boolean
  t: Texts
  shared: Strings
  say: (line: string) => void
  ask: (conflict: Conflict, title: string) => Promise<Side>
}): Promise<Result> {
  const { source, state, backlog, isDryRun, t, shared, say } = input
  const { settings, links } = state
  const { api } = source
  const mode = api ? settings.mode : 'read'
  const isStructured = settings.structure !== false
  const base = normalizeUrl(settings.url)
  const warnings = [...source.warnings]
  let isPartial = false
  const fail = (text: string) => {
    warnings.push(text)
    isPartial = true
  }
  const result = { created: 0, updated: 0, sent: 0 }
  const startedAt = new Date().toISOString()

  // The Backlog.md side, and which task is whose.
  const tasks = await listTasks(backlog, t)
  const byId = new Map(tasks.map(task => [task.id, task]))
  const skipped = new Set<string>()
  const away: string[] = []
  const drop = (key: string) => {
    const link = links[key] as Link
    // Never sent to Redmine as if it were new.
    if (!settings.excluded.includes(link.taskId)) settings.excluded.push(link.taskId)
    delete links[key]
  }
  await each(source.items, async item => {
    const link = links[item.key]
    if (!link) return
    const task = byId.get(link.taskId)
    if (task) {
      if (link.needsRef && !isDryRun && (await backlog(args.addRef(task.id, item.url))).ok) delete link.needsRef
      else if (!link.needsRef && !task.references.some(ref => namesIssue(ref, item.key))) drop(item.key)
      return
    }
    const run = await backlog(args.view(link.taskId))
    const found = run.ok ? readTaskView(json(run.stdout)) : undefined
    if (found?.references.some(ref => namesIssue(ref, item.key))) {
      away.push(`#${item.key} (${link.taskId})`)
      skipped.add(item.key)
    } else if (found || /not found/i.test(run.stderr)) drop(item.key)
    else {
      fail(t.notRead(link.taskId))
      skipped.add(item.key)
    }
  })
  if (away.length > 0) warnings.push(t.away(away.join(', ')))
  const taken = new Set(Object.values(links).map(link => link.taskId))
  const adopted = new Set<string>()
  for (const item of source.items) {
    if (links[item.key]) continue
    const task = tasks.find(one => !taken.has(one.id) && one.references.some(ref => isRefOf(ref, item.key, base)))
    if (!task) continue
    taken.add(task.id)
    adopted.add(item.key)
    links[item.key] = { taskId: task.id, base: { title: UNKNOWN, status: UNKNOWN, priority: UNKNOWN, description: UNKNOWN } }
  }

  const local = new Map<string, LocalItem>(tasks.map(task => [task.id, { id: task.id, references: task.references, fields: fieldsOf(task) }]))
  await each(source.items, async item => {
    const link = links[item.key]
    const task = link && byId.get(link.taskId)
    if (!link || !task || skipped.has(item.key)) return
    const mine = local.get(task.id) as LocalItem
    mine.fields.title = settle(task.title, item.fields.title, link.base.title)
    const isDue = needsRead(task.updatedAt, state.lastSync) || state.dirty.includes(item.key) || !same(item.fields.description, link.base.description)
    if (!item.skip?.includes('description') && isDue) {
      const run = await backlog(args.view(task.id))
      const detail = run.ok ? readTaskView(json(run.stdout)) : undefined
      if (!detail) {
        // Not knowing it, merging could overwrite an edit.
        fail(t.notRead(task.id))
        skipped.add(item.key)
        if (adopted.has(item.key)) delete links[item.key]
        return
      }
      mine.fields.description = settle(detail.description ?? '', item.fields.description, link.base.description)
    }
    if (adopted.has(item.key)) {
      for (const field of FIELDS) {
        if (!item.skip?.includes(field) && same(mine.fields[field], item.fields[field])) link.base = { ...link.base, [field]: item.fields[field] }
      }
    }
  })

  const items = source.items.filter(item => !skipped.has(item.key))
  const planned = plan({
    remote: items,
    local: [...local.values()],
    links,
    conflicts: [],
    mode,
    excluded: settings.excluded,
    createsRemote: true,
    ownsRef: ref => /^#\d+$/.test(ref) || (base !== undefined && issueIdOf(base, ref) !== undefined),
    askOnClash: true,
  })

  // Each link moves on only as its actions go through, so a run cut short
  // leaves the rest to be seen as changed next time.
  const byKey = new Map(items.map(item => [item.key, item]))
  const pending = new Map<string, Set<string>>()
  for (const action of planned.actions) {
    if (action.kind !== 'update-local' && action.kind !== 'update-remote') continue
    const fields = pending.get(action.key) ?? new Set()
    for (const field of changedFields(action.change)) fields.add(field)
    pending.set(action.key, fields)
  }
  const next: Record<string, Link> = {}
  for (const item of items) {
    const old = links[item.key]
    const now = planned.links[item.key]
    if (!old || !now?.taskId) continue
    const agreed: Fields = { ...now.base }
    for (const field of FIELDS) {
      // A field Redmine did not give this time keeps what was agreed on it.
      const isAbsent = item.skip?.includes(field) || (field === 'priority' && item.fields.priority === null)
      if (isAbsent || pending.get(item.key)?.has(field)) Object.assign(agreed, { [field]: old.base[field] })
    }
    next[item.key] = { ...old, base: agreed }
  }
  if (!isDryRun) Object.assign(links, next)

  const agree = (key: string, change: Change) => {
    const link = links[key]
    if (link) link.base = { ...link.base, ...change }
  }
  const take = (taskId: string, change: Change) => {
    const mine = local.get(taskId)
    if (mine) Object.assign(mine.fields, change)
  }
  const textile = (change: Change): Change =>
    typeof change.description !== 'string' || settings.textFormat === 'markdown'
      ? change
      : { ...change, description: markdownToTextile(change.description) }
  const lists = { statuses: source.statuses, priorities: source.priorities }
  const names = (change: Change) => changedFields(change).map(field => shared.fieldNames[field]).join(', ')

  async function updateLocal(key: string, taskId: string, change: Change): Promise<boolean> {
    const run = await backlog(args.editFields(taskId, change))
    if (!run.ok) {
      fail(shared.localFailed(taskId, errorLine(run.stderr, '?')))
      return false
    }
    agree(key, change)
    take(taskId, change)
    return true
  }

  /** Sends a change to Redmine; only what it took is agreed. */
  async function updateRemote(key: string, taskId: string, change: Change): Promise<boolean> {
    if (!api) return false
    const body = issueBody(textile(change), source.maps, lists, source.meta[key])
    const went = { ...change }
    for (const field of body.skipped as ('status' | 'priority')[]) {
      fail(field === 'status' ? shared.statusNotSent(taskId, change.status ?? '') : shared.priorityNotSent(taskId, change.priority ?? ''))
      delete went[field]
    }
    if (Object.keys(body.issue).length === 0) return false
    try {
      await api.update(key, body.issue)
      if (went.status !== undefined && (await api.statusOf(key)) !== body.issue.status_id) {
        fail(t.notTaken(key, went.status))
        delete went.status
      }
    } catch (error) {
      fail(shared.refused(key, (error as Error).message))
      return false
    }
    agree(key, went)
    return Object.keys(went).length > 0
  }

  // Who the key's owner is: a task sent while syncing only theirs is assigned
  // to them, or it would not be in the next list.
  const sends = planned.actions.some(action => action.kind === 'create-remote')
  const me = api && settings.onlyMine && sends && !isDryRun ? await api.me() : undefined
  const failed = new Set<string>()
  for (const action of planned.actions) {
    if (action.kind === 'create-local') {
      const { key, fields, parentKey } = action
      const label = isStructured ? labelOf(action.type) : undefined
      if (isStructured && parentKey && failed.has(parentKey)) {
        failed.add(key)
        fail(t.parentFailed(key, parentKey))
        continue
      }
      const parentTask = isStructured && parentKey ? links[parentKey]?.taskId : undefined
      const parent = parentTask && byId.has(parentTask) ? parentTask : undefined
      const under = isStructured && parentKey && (parent || (isDryRun && byKey.has(parentKey))) ? ` ↳ ${parent ?? `#${parentKey}`}` : ''
      let id = ''
      if (!isDryRun) {
        // Options first, then "--": a title may start with a dash.
        const [task, create, title, ...rest] = args.createFrom(fields, action.url, { label, parent }) as [string, string, string]
        const run = await backlog([task, create, ...(rest as string[]), '--', title])
        const made = run.ok ? createdId(run.stdout) : undefined
        if (!made) {
          failed.add(key)
          fail(shared.localFailed(`#${key}`, errorLine(run.stderr, '?')))
          continue
        }
        id = `${made} `
        links[key] = { taskId: made, base: fields, ...(label ? { type: label } : {}) }
        byId.set(made, { title: fields.title } as TaskSummary)
        local.set(made, { id: made, references: [action.url], fields: { ...fields } })
      }
      result.created++
      say(`+ #${key} ${id}${fields.title} [${fields.status}] ${t.created}${under}`)
    } else if (action.kind === 'update-local') {
      if (!isDryRun && !(await updateLocal(action.key, action.taskId, action.change))) continue
      if (isDryRun) take(action.taskId, action.change)
      result.updated++
      say(`~ #${action.key} ${action.taskId} ${t.updated}: ${names(action.change)}`)
    } else if (action.kind === 'update-remote') {
      if (!isDryRun && !(await updateRemote(action.key, action.taskId, action.change))) continue
      result.sent++
      say(`→ #${action.key} ${action.taskId} ${t.sent}: ${names(action.change)}`)
    } else if (api && base) {
      const { taskId } = action
      if (isDryRun) {
        result.sent++
        say(`→ ${taskId} ${t.sent}: ${action.fields.title}`)
        continue
      }
      if (settings.onlyMine && me === undefined) {
        fail(shared.noMe(taskId))
        continue
      }
      const run = await backlog(args.view(taskId))
      const detail = run.ok ? readTaskView(json(run.stdout)) : undefined
      if (!detail) {
        fail(t.notRead(taskId))
        continue
      }
      const fields: Fields = { ...action.fields, description: detail.description ?? '' }
      let id: number
      try {
        id = await api.create({ ...issueBody(textile(fields), source.maps, lists).issue, ...(me === undefined ? {} : { assigned_to_id: me }) })
      } catch (error) {
        fail(shared.refused(taskId, (error as Error).message))
        continue
      }
      const linked = await backlog(args.addRef(taskId, issueUrl(base, id)))
      links[String(id)] = { taskId, base: fields, ...(linked.ok ? {} : { needsRef: true }) }
      result.sent++
      say(`→ #${id} ${taskId} ${t.sent}: ${fields.title}`)
    }
  }

  if (isStructured && !isDryRun) {
    for (const item of items) {
      const label = labelOf(item.type)
      const link = links[item.key]
      if (!label || !link?.taskId || link.type === label) continue
      if (!byId.get(link.taskId)?.labels?.includes(label)) {
        const run = await backlog(args.swapLabel(link.taskId, link.type, label))
        if (!run.ok) {
          fail(shared.localFailed(link.taskId, errorLine(run.stderr, '?')))
          continue
        }
        say(`~ #${item.key} ${link.taskId} ${t.label}: ${label}`)
      }
      link.type = label
    }
  }

  // The conflicts, one by one. Keeping Backlog.md's in read only agrees on
  // Redmine's: it counts as a local change until Redmine changes it again.
  const conflicts: Conflict[] = []
  for (const conflict of planned.conflicts) {
    const { key, taskId, field } = conflict
    const side = isDryRun ? null : await input.ask(conflict, byId.get(taskId)?.title ?? '')
    let isSettled = false
    if (side === 'remote') isSettled = await updateLocal(key, taskId, { [field]: conflict.remote ?? '' })
    else if (side === 'local' && mode === 'read') {
      agree(key, { [field]: conflict.remote })
      isSettled = true
    } else if (side === 'local') isSettled = await updateRemote(key, taskId, { [field]: conflict.local ?? '' })
    if (!isSettled) conflicts.push(conflict)
    else if (side === 'remote') result.updated++
    else if (mode === 'both') result.sent++
  }

  // Where Backlog.md stands apart from Redmine.
  const differs: string[] = []
  const dirty = new Set(state.dirty.filter(key => !byKey.has(key)))
  for (const item of items) {
    const link = links[item.key]
    const mine = link && local.get(link.taskId)
    if (!link || !mine) continue
    for (const field of FIELDS) {
      if (item.skip?.includes(field) || (field === 'priority' && item.fields.priority === null)) continue
      const value = mine.fields[field]
      // A description not read has not changed.
      if (value === undefined || same(value, item.fields[field])) continue
      if (field === 'description') dirty.add(item.key)
      if (mode === 'both' || conflicts.some(one => one.key === item.key && one.field === field)) continue
      differs.push(`#${item.key}: ${describe(field, value, item, link.taskId)}`)
    }
  }

  function describe(field: Field, value: string | null, item: RemoteItem, taskId: string): string {
    if (field === 'title') return `${shared.fieldNames.title} «${item.fields.title}» → «${value}»`
    if (field === 'description') return t.descriptionDiffers(taskId)
    // In Redmine's own words: the names that land where the task is now.
    const kind = field === 'status' ? 'status' : 'priority'
    const meta = source.meta[item.key]
    const list: { id: number | string; name: string }[] = field === 'status' ? source.statuses : source.priorities
    const from = list.find(one => one.id === (field === 'status' ? meta?.statusId : meta?.priorityId))?.name ?? item.fields[field] ?? ''
    const to = Object.entries(source.names[kind]).filter(([, target]) => target.toLowerCase() === value?.toLowerCase())
    const change = `${from} → ${to.length > 0 ? to.map(([name]) => name).join(' / ') : (value ?? shared.empty)}`
    return `${field === 'status' ? '' : `${shared.fieldNames.priority} `}${change} · ${taskId} ${byId.get(taskId)?.title ?? ''}`
  }

  if (!isDryRun) {
    state.dirty = [...dirty]
    state.lastSync = startedAt
  }
  return { ...result, conflicts, differs, warnings, isPartial }
}
