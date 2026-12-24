// backlog-pane: a live Backlog.md board in a side pane.
//
// `/backlog` opens the pane and starts one `backlog task list --json --watch`
// child, whose full-list replacements are read into $.state; the pane draws
// from there. Every write goes through a `backlog` command, never the files.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BoardProps, Phase, Prefs, SyncConflict, SyncData, SyncLink, SyncSettings, SyncView, TaskDetail, TaskSummary } from '../types'
import {
  JsonDocumentReader,
  args,
  candidates,
  classify,
  configCandidates,
  createdId,
  editorFile,
  errorLine,
  groupTasks,
  isAtLeast,
  isHighPriority,
  isPaletteColor,
  isRecord,
  neighbours,
  PALETTE,
  parseClosed,
  parsePriorities,
  parseStatuses,
  pickEditor,
  readPrefs,
  readTaskList,
  readTaskView,
  rewriteCriteria,
  rewriteStatuses,
  sameStatuses,
  statusProblem,
  summarize,
} from './cli'
import { detectLanguage, strings, wordsFor } from './i18n'
import * as jira from './jira'
import { markdownToTextile, textileToMarkdown } from './textile'
import {
  PAGE,
  defaultPriorityMap,
  defaultStatusMap,
  headers as redmineHeaders,
  issueBody,
  issueUrl,
  normalizeUrl,
  readCreated,
  readCurrentUser,
  issueIdOf,
  readError,
  readIssues,
  readPriorities,
  readStatuses,
  redmineStatusFor,
  toRemoteItem,
  urls as redmineUrls,
} from './redmine'
import type { RedminePriority, RedmineStatus } from './redmine'
import { EMPTY_SYNC, isDescriptionNew, needsRead, othersTasks, plan, readSyncStore, settle } from './sync'
import type { Action, Change, LocalItem, RemoteItem } from './sync'
import { decodeText, fromBase64, prioritiesOf, readExport, refFor, statusesOf, toRemoteRow } from './csv'
import type { Language, Strings } from './i18n'

type Engine = EngineInterface

const PANE = 'backlog'
const COMMAND = 'backlog'
const MAX_ATTEMPTS = 5
// The release whose Input took `rows`. An older engine does not draw it (or
// refuses the tree that names it), so the external editor stands in there.
const MULTILINE_SINCE = '2.1.301'
// How long the external editor may stay open: $.process.run's longest.
const EDITOR_TIMEOUT_MS = 600_000

type LongField = 'description' | 'plan'

const phase = atom({ plugin: 'backlog-pane', key: 'phase' } as const, { kind: 'idle' } as Phase)
const tasks = atom({ plugin: 'backlog-pane', key: 'tasks' } as const, [] as TaskSummary[])
const statuses = atom({ plugin: 'backlog-pane', key: 'statuses' } as const, [] as string[])
const priorities = atom({ plugin: 'backlog-pane', key: 'priorities' } as const, [] as string[])
const selectedId = atom({ plugin: 'backlog-pane', key: 'selectedId' } as const, null as string | null)
const detail = atom({ plugin: 'backlog-pane', key: 'detail' } as const, null as TaskDetail | null)
// The folded groups of the list (the final status, the closed ones) that are unfolded.
const openGroups = atom({ plugin: 'backlog-pane', key: 'openGroups' } as const, [] as string[])
const notice = atom({ plugin: 'backlog-pane', key: 'notice' } as const, null as string | null)
// What the task view is editing: `description`, `plan`, a criterion
// (`criterion:<index>`), or the criterion awaiting a delete (`remove:<index>`).
const editing = atom({ plugin: 'backlog-pane', key: 'editing' } as const, null as string | null)
const isCreating = atom({ plugin: 'backlog-pane', key: 'isCreating' } as const, false)
// Set when the board's Client failed on a surface: the list stands in.
const isBoardFailed = atom({ plugin: 'backlog-pane', key: 'isBoardFailed' } as const, false)
// The statuses view, and where a new status goes in it (null: before the final one).
const isManagingStatuses = atom({ plugin: 'backlog-pane', key: 'isManagingStatuses' } as const, false)
const newStatusAt = atom({ plugin: 'backlog-pane', key: 'newStatusAt' } as const, null as number | null)
// This project's colours and closed statuses, and the $.store key they are kept under.
const prefs = atom({ plugin: 'backlog-pane', key: 'prefs' } as const, { colors: {} } as Prefs)
const prefsKey = atom({ plugin: 'backlog-pane', key: 'prefsKey' } as const, null as string | null)
// This project's sync with an outside tracker, and whether its view is open.
const sync = atom(
  { plugin: 'backlog-pane', key: 'sync' } as const,
  { settings: null, data: EMPTY_SYNC, isSyncing: false } as SyncView,
)
const isManagingSync = atom({ plugin: 'backlog-pane', key: 'isManagingSync' } as const, false)
const isSyncHelpOpen = atom({ plugin: 'backlog-pane', key: 'isSyncHelpOpen' } as const, false)

type Run = { ok: true; stdout: string } | { ok: false; stderr: string }

// Read from the plugin's options each time the module loads.
let configured = ''
let doneLimit = 5
// The closedStatuses option: the closed statuses of a project whose own are not set yet.
let closedOption: string[] = []
// The redmineApiKey option (secure storage), sent in the X-Redmine-API-Key header only.
let redmineKey = ''
let jiraEmail = ''
let jiraToken = ''
// The automatic sync while the pane is open, and whether a sync runs now.
let syncTimer: { cancel: () => void } | null = null
let isSyncRunning = false
// Whether this watch has started the sync (once its first list is in).
let isSyncArmed = false
// The session's working folder, from session.start: where the config is looked for from.
let cwd = ''
let languageOption: unknown = 'auto'
// The language shown, detected once per load.
let language: Language | null = null
// Whether this engine's Input takes `rows`, asked once per load.
let multiline: boolean | null = null
// The executable that answered `--version`; found again after a reload.
let bin: string | null = null
// The watch loop in progress, if any.
let active: { isStopped: boolean; stop: () => void } | null = null

/**
 * The strings in the language the `language` option names, or for `auto`
 * the one Claude Code's `language` setting, the locale variables or the
 * runtime's locale say, in that order.
 */
async function text($: Engine): Promise<Strings> {
  if (!language) {
    let setting: unknown
    try {
      const value = await $.settings.read({ key: 'language' })
      // Earlier releases (2.1.296 among them) answer a read of one key with
      // the whole settings object.
      setting = isRecord(value) ? value.language : value
    } catch {
      // No settings to read here; the locale decides.
    }
    let intl: string | undefined
    try {
      intl = new Intl.DateTimeFormat().resolvedOptions().locale
    } catch {
      // No Intl in this runtime.
    }
    language = detectLanguage({
      option: languageOption,
      setting,
      lcAll: await $.env.get('LC_ALL'),
      lcMessages: await $.env.get('LC_MESSAGES'),
      lang: await $.env.get('LANG'),
      intl,
    })
  }
  return strings(language)
}

async function hasMultiline($: Engine): Promise<boolean> {
  if (multiline === null) {
    try {
      const engine = await $.session.version()
      multiline = isAtLeast(engine.base ?? engine.version, MULTILINE_SINCE)
    } catch {
      multiline = false
    }
  }
  return multiline
}

async function findBin($: Engine): Promise<string | null> {
  if (bin) return bin
  const list = candidates({
    configured,
    os: await $.env.get('OS'),
    appData: await $.env.get('APPDATA'),
    userProfile: await $.env.get('USERPROFILE'),
  })
  for (const candidate of list) {
    try {
      const probe = await $.process.run([candidate, ...args.version()], { timeoutMs: 15_000 })
      if (probe.exitCode === 0) return (bin = candidate)
    } catch {
      // Not startable under this name; try the next.
    }
  }
  return null
}

async function backlog($: Engine, argv: string[]): Promise<Run> {
  const exe = await findBin($)
  if (!exe) return { ok: false, stderr: (await text($)).cliNotFound }
  try {
    const done = await $.process.run([exe, ...argv], { timeoutMs: 60_000 })
    return done.exitCode === 0
      ? { ok: true, stdout: done.stdout }
      : { ok: false, stderr: done.stderr || done.stdout }
  } catch (error) {
    return { ok: false, stderr: String(error) }
  }
}

async function loadStatuses($: Engine) {
  const run = await backlog($, args.statuses())
  if (run.ok) await update($, statuses, () => parseStatuses(run.stdout))
  const listed = await backlog($, args.priorities())
  await update($, priorities, () => parsePriorities(listed.ok ? listed.stdout : ''))
  await loadPrefs($)
}

/** This project's prefs, kept in $.store under its config's path (else its folder). */
async function loadPrefs($: Engine) {
  const key = `project:${(await findConfig($)) ?? cwd}`
  let stored: unknown
  try {
    stored = await $.store.get(key)
  } catch {
    // Nothing kept yet.
  }
  await update($, prefsKey, () => key)
  await update($, prefs, () => readPrefs(stored))
  await loadSync($)
}

/** The $.store key of the project's sync, beside its prefs'. */
const syncKeyOf = (key: string) => key.replace(/^project:/, 'sync:')

async function loadSync($: Engine) {
  const key = await read($, prefsKey)
  if (!key) return
  let stored: unknown
  try {
    stored = await $.store.get(syncKeyOf(key))
  } catch {
    // Nothing kept yet.
  }
  const kept = readSyncStore(stored)
  await update($, sync, now => ({ ...kept, isSyncing: now.isSyncing }))
}

async function saveSync($: Engine, change: (now: SyncView) => { settings: SyncSettings | null; data: SyncData }) {
  const next = await update($, sync, now => ({ ...change(now), isSyncing: now.isSyncing }))
  const key = await read($, prefsKey)
  if (!key) return
  try {
    await $.store.set(syncKeyOf(key), { settings: next.settings, data: next.data })
  } catch (error) {
    await update($, notice, () => String(error))
  }
}

type Http = { ok: boolean; status: number; text: string }

/** One request to Redmine with the key; a request that cannot go out is status 0. */
async function redmineCall($: Engine, method: string, url: string, body?: unknown): Promise<Http> {
  try {
    const answer = await $.http.fetch(url, {
      method,
      headers: redmineHeaders(redmineKey, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { ok: answer.ok, status: answer.status, text: answer.text }
  } catch (error) {
    return { ok: false, status: 0, text: String(error) }
  }
}

function problemOf(t: Strings, answer: Http, project: string): string {
  if (answer.status === 0) return t.unreachable(errorLine(answer.text, '?'))
  if (answer.status === 401) return t.unauthorized
  if (answer.status === 403) return t.forbidden
  if (answer.status === 404) return t.noProject(project)
  return t.unexpected(readError(answer.status, answer.text))
}

/** Runs one sync now, unless one runs already; what it did is the notice. */
async function runSync($: Engine) {
  const view = await read($, sync)
  const settings = view.settings
  if (!settings || isSyncRunning) return
  const t = wordsFor(await text($), settings.provider)
  const base = normalizeUrl(settings.url)
  const isCsv = settings.provider === 'csv'
  const isJira = settings.provider === 'jira'
  const problem = isCsv
    ? !settings.file.trim()
      ? t.badFile
      : null
    : !base
      ? t.badUrl
      : !settings.project.trim()
        ? t.badProject
        : !(isJira ? jiraToken : redmineKey)
          ? t.apiKeyMissing
          : isJira && jira.isCloud(base) && !jiraEmail
            ? t.emailMissing
            : null
  if (problem || (!isCsv && !base)) {
    await update($, notice, () => problem ?? t.badUrl)
    return
  }
  isSyncRunning = true
  await update($, sync, now => ({ ...now, isSyncing: true }))
  try {
    const failed = isCsv
      ? await syncCsv($, settings, base, t)
      : isJira
        ? await syncJira($, settings, base ?? '', t)
        : await syncOnce($, settings, base ?? '', t)
    if (failed) {
      await saveSync($, now => ({ settings: now.settings, data: { ...now.data, lastError: failed } }))
      await update($, notice, () => failed)
    }
  } finally {
    isSyncRunning = false
    await update($, sync, now => ({ ...now, isSyncing: false }))
  }
}

/**
 * The Backlog.md side of a sync: every task, with the description of the
 * linked ones (or those naming an issue) that changed since the last sync,
 * or whose issue's did. With it, the tracker's items to sync: all but those
 * whose task's description was needed and could not be read, left for the next
 * time. A string: the list failed, and why.
 */
async function readLocal(
  $: Engine,
  data: SyncData,
  remote: RemoteItem[],
  t: Strings,
): Promise<{ local: LocalItem[]; remote: RemoteItem[]; unread: string[] } | string> {
  const listed = await backlog($, args.list())
  const tasksNow = listed.ok ? readTaskList(safeParse(listed.stdout)) : undefined
  if (!tasksNow) return errorLine(listed.ok ? '' : listed.stderr, '')
  const issueRefs = new Set(remote.map(item => item.url))
  const linked = new Set(Object.values(data.links).map(link => link.taskId))
  const itemOf = new Map(remote.flatMap(item => (data.links[item.key]?.taskId ? [[data.links[item.key]?.taskId, item] as const] : [])))
  const skipped = new Set<string>()
  const unread: string[] = []
  const local: LocalItem[] = []
  for (const task of tasksNow) {
    const fields: LocalItem['fields'] = { title: task.title, status: task.status, priority: task.priority?.toLowerCase() ?? null }
    const isLinked = linked.has(task.id) || task.references.some(ref => issueRefs.has(ref))
    const item = itemOf.get(task.id)
    const link = item && data.links[item.key]
    const isNew = item !== undefined && isDescriptionNew(item, link)
    if (isLinked && (isNew || needsRead(task.updatedAt, data.lastSync))) {
      const run = await backlog($, args.view(task.id))
      const detail = run.ok ? readTaskView(safeParse(run.stdout)) : undefined
      if (detail) fields.description = settle(detail.description ?? '', item?.fields.description, link?.base.description)
      else if (item && isNew) {
        skipped.add(item.key)
        unread.push(t.localFailed(task.id, errorLine(run.ok ? '' : run.stderr, '?')))
      }
    }
    local.push({ id: task.id, references: task.references, fields })
  }
  return { local, remote: remote.filter(item => !skipped.has(item.key)), unread }
}

/** A tracker's type as a Backlog.md label: no commas, which separate labels. */
const labelOf = (type: string | undefined) => type?.replace(/,/g, ' ').trim() || undefined

/**
 * Runs a create or edit in Backlog.md; on a failure the link stays as it
 * was, to try again. With `isStructured`, a new task carries its type as a
 * label and is created under its parent's task, when that one is linked
 * (the plan creates parents first). Backlog.md sets a parent only at
 * creation, so a task made before keeps its place.
 */
async function applyLocal(
  $: Engine,
  action: Extract<Action, { kind: 'create-local' | 'update-local' }>,
  links: Record<string, SyncLink>,
  data: SyncData,
  warnings: string[],
  t: Strings,
  isStructured = false,
): Promise<boolean> {
  if (action.kind === 'create-local') {
    const label = isStructured ? labelOf(action.type) : undefined
    const parent = isStructured && action.parentKey ? links[action.parentKey]?.taskId || undefined : undefined
    const run = await backlog($, args.createFrom(action.fields, action.url, { label, parent }))
    const id = run.ok ? createdId(run.stdout) : undefined
    if (id) {
      links[action.key] = { taskId: id, base: action.fields, ...(label ? { type: label } : {}) }
      return true
    }
    delete links[action.key]
    warnings.push(t.localFailed(`#${action.key}`, errorLine(run.ok ? '' : run.stderr, '?')))
    return false
  }
  const run = await backlog($, args.editFields(action.taskId, action.change))
  if (run.ok) return true
  // Tried again next time: the old base still differs.
  const old = data.links[action.key]
  if (old) links[action.key] = old
  warnings.push(t.localFailed(action.taskId, errorLine(run.stderr, '?')))
  return false
}

/** A description as Backlog.md keeps it (Markdown), from Redmine's format, and back. */
const fromRedmineText = (settings: SyncSettings, text: string) => (settings.textFormat === 'markdown' ? text : textileToMarkdown(text))
const toRedmineText = (settings: SyncSettings, change: Change): Change =>
  change.description === undefined || change.description === null || settings.textFormat === 'markdown'
    ? change
    : { ...change, description: markdownToTextile(change.description) }

/** One request to Jira with the token; a request that cannot go out is status 0. */
async function jiraCall($: Engine, base: string, method: string, url: string, body?: unknown): Promise<Http> {
  try {
    const answer = await $.http.fetch(url, {
      method,
      headers: jira.headers(base, jiraEmail, jiraToken, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { ok: answer.ok, status: answer.status, text: answer.text }
  } catch (error) {
    return { ok: false, status: 0, text: String(error) }
  }
}

function jiraProblem(t: Strings, answer: Http, project: string): string {
  if (answer.status === 0) return t.unreachable(errorLine(answer.text, '?'))
  if (answer.status === 401) return t.unauthorized
  if (answer.status === 403) return t.forbidden
  if (answer.status === 404) return t.noProject(project)
  return t.unexpected(jira.readError(answer.status, answer.text))
}

/**
 * Sends a change to a Jira issue: its fields by a PUT, its status by the
 * workflow's transition to it, if one is open from where the issue is.
 * Answers whether anything was sent, and what could not be.
 */
async function pushJira(
  $: Engine,
  base: string,
  key: string,
  taskId: string,
  change: Change,
  maps: { status: Record<string, string>; priority: Record<string, string> },
  lists: { statuses: RedmineStatus[]; priorities: RedminePriority[] },
  current: { statusId?: number | string; priorityId?: number | string | null } | undefined,
  t: Strings,
): Promise<{ isSent: boolean; failed: string[]; warnings: string[] }> {
  const failed: string[] = []
  const warnings: string[] = []
  let isSent = false
  const body = jira.fieldsBody(change, maps.priority, lists.priorities, current?.priorityId === undefined ? undefined : String(current.priorityId))
  for (const field of body.skipped) {
    failed.push(field)
    warnings.push(t.priorityNotSent(taskId, change.priority ?? ''))
  }
  if (Object.keys(body.fields).length > 0) {
    const answer = await jiraCall($, base, 'PUT', jira.urls.issue(base, key), { fields: body.fields })
    if (answer.ok) isSent = true
    else {
      failed.push(...Object.keys(change).filter(field => field !== 'status'))
      warnings.push(t.refused(key, answer.status === 0 ? errorLine(answer.text, '?') : jira.readError(answer.status, answer.text)))
    }
  }
  if (change.status !== undefined) {
    const target = redmineStatusFor(change.status, maps.status, lists.statuses, current?.statusId)
    if (target === undefined) {
      failed.push('status')
      warnings.push(t.statusNotSent(taskId, change.status))
    } else if (String(target) !== String(current?.statusId)) {
      const open = await jiraCall($, base, 'GET', jira.urls.transitions(base, key))
      const transition = open.ok ? jira.readTransitions(open.text).find(one => one.to === String(target)) : undefined
      if (!transition) {
        failed.push('status')
        warnings.push(t.noTransition(taskId, change.status))
      } else {
        const moved = await jiraCall($, base, 'POST', jira.urls.transitions(base, key), { transition: { id: transition.id } })
        if (moved.ok) isSent = true
        else {
          failed.push('status')
          warnings.push(t.refused(key, moved.status === 0 ? errorLine(moved.text, '?') : jira.readError(moved.status, moved.text)))
        }
      }
    }
  }
  return { isSent, failed, warnings }
}

/** One sync with Jira; answers what went wrong, if it could not run. */
async function syncJira($: Engine, settings: SyncSettings, base: string, t: Strings): Promise<string | undefined> {
  const project = jira.projectKey(settings.project)
  const found = await jiraCall($, base, 'GET', jira.urls.project(base, project))
  if (!found.ok) return jiraProblem(t, found, project)
  const types = jira.readIssueTypes(found.text) ?? []
  const statusAnswer = await jiraCall($, base, 'GET', jira.urls.statuses(base, project))
  const remoteStatuses = statusAnswer.ok ? jira.readStatuses(statusAnswer.text) : undefined
  if (!remoteStatuses) return statusAnswer.ok ? t.unexpected('statuses') : jiraProblem(t, statusAnswer, project)
  const priorityAnswer = await jiraCall($, base, 'GET', jira.urls.priorities(base))
  const remotePriorities = (priorityAnswer.ok ? jira.readPriorities(priorityAnswer.text) : undefined) ?? []
  const issues: jira.JiraIssue[] = []
  const query = jira.jql(project, settings.onlyMine)
  for (let page: jira.Page | undefined = {}; page; ) {
    const answer = await jiraCall($, base, 'GET', jira.urls.search(base, query, page))
    const read = answer.ok ? jira.readSearch(answer.text) : undefined
    if (!read) return answer.ok ? t.unexpected('search') : jiraProblem(t, answer, project)
    issues.push(...read.issues)
    page = read.next
  }

  const order = await read($, statuses)
  const levels = await read($, priorities)
  const statusMap = { ...defaultStatusMap(remoteStatuses, order), ...settings.statusMap }
  const priorityMap = { ...defaultPriorityMap(remotePriorities, levels), ...settings.priorityMap }

  const data = (await read($, sync)).data
  const remote = issues.map(issue => jira.toRemoteIssue(base, issue, statusMap, priorityMap, order[0] ?? ''))
  const sides = await readLocal($, data, remote, t)
  if (typeof sides === 'string') return sides || t.listFailed
  const planned = plan({
    remote: sides.remote,
    local: sides.local,
    links: data.links,
    conflicts: data.conflicts,
    mode: settings.mode,
    excluded: settings.excluded,
    createsRemote: true,
    ownsRef: ref => jira.issueKeyOf(base, ref) !== undefined,
  })

  const myself = await jiraCall($, base, 'GET', jira.urls.myself(base))
  const me = myself.ok ? jira.readMyself(myself.text) : undefined
  const meta = Object.fromEntries(
    issues.map(issue => [issue.key, { statusId: issue.statusId, priorityId: issue.priorityId, assigneeId: issue.assigneeId }]),
  )
  const maps = { status: statusMap, priority: priorityMap }
  const lists = { statuses: remoteStatuses, priorities: remotePriorities }
  const links = { ...planned.links }
  const warnings = [...sides.unread]
  let fromRemote = 0
  let toRemote = 0
  for (const action of planned.actions) {
    if (action.kind === 'create-local' || action.kind === 'update-local') {
      if (await applyLocal($, action, links, data, warnings, t, settings.structure !== false)) fromRemote++
    } else if (action.kind === 'update-remote') {
      const old = data.links[action.key]?.base
      const link = links[action.key]
      const pushed = await pushJira($, base, action.key, action.taskId, action.change, maps, lists, meta[action.key], t)
      warnings.push(...pushed.warnings)
      // What did not go keeps the old base, so it is tried again next time.
      if (old && link) for (const field of pushed.failed) link.base = { ...link.base, [field]: old[field as keyof typeof old] }
      if (pushed.isSent) toRemote++
    } else {
      if (settings.onlyMine && me === undefined) {
        warnings.push(t.noMe(action.taskId))
        continue
      }
      const type = jira.issueTypeFor(types, settings.issueType)
      const run = await backlog($, args.view(action.taskId))
      const detail = run.ok ? readTaskView(safeParse(run.stdout)) : undefined
      const fields = { ...action.fields, description: detail?.description ?? '' }
      const body = jira.fieldsBody({ title: fields.title, description: fields.description, priority: fields.priority }, priorityMap, remotePriorities)
      const answer = await jiraCall($, base, 'POST', jira.urls.create(base), {
        fields: {
          project: { key: project },
          ...(type ? { issuetype: { id: type.id } } : {}),
          ...body.fields,
          ...(settings.onlyMine && me !== undefined ? { assignee: jira.assigneeField(base, me) } : {}),
        },
      })
      const key = answer.ok ? jira.readCreated(answer.text) : undefined
      if (key === undefined) {
        warnings.push(t.refused(action.taskId, answer.status === 0 ? errorLine(answer.text, '?') : jira.readError(answer.status, answer.text)))
        continue
      }
      await backlog($, args.addRef(action.taskId, jira.browseUrl(base, key)))
      // A new issue starts in its workflow's first status: move it on to the task's.
      const created = await jiraCall($, base, 'GET', jira.urls.issueStatus(base, key))
      const statusId = created.ok ? jira.readIssueStatus(created.text) : undefined
      const moved = await pushJira($, base, key, action.taskId, { status: fields.status }, maps, lists, { statusId }, t)
      warnings.push(...moved.warnings)
      links[key] = { taskId: action.taskId, base: moved.failed.includes('status') && statusId ? { ...fields, status: statusMap[statusId] ?? fields.status } : fields }
      meta[key] = { statusId: statusId ?? '', priorityId: null, assigneeId: settings.onlyMine ? (me ?? null) : null }
      toRemote++
    }
  }

  await applyTypes($, remote, links, settings.structure !== false, warnings, t)
  const now = new Date(await $.clock.now()).toISOString()
  await saveSync($, current => ({
    settings: current.settings ? { ...current.settings, statusMap, priorityMap } : current.settings,
    data: {
      links,
      conflicts: planned.conflicts,
      meta,
      me: me === undefined ? data.me : [me],
      issueTypes: types,
      statuses: remoteStatuses,
      priorities: remotePriorities,
      lastSync: now,
      warnings,
    },
  }))
  await update($, notice, () => t.syncDone({ fromRemote, toRemote, conflicts: planned.conflicts.length }))
  return undefined
}

/** The CSV's path as $.fs takes it: `~` is the home folder. */
async function filePath($: Engine, file: string): Promise<string> {
  const path = file.trim().replace(/^"(.*)"$/, '$1')
  if (!/^~[\\/]/.test(path)) return path
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? ''
  return home ? `${home}${path.slice(1)}` : path
}

/**
 * One read of a CSV Redmine exported: read only, a field changed on both
 * sides is a conflict. Answers what went wrong, if it could not run.
 */
async function syncCsv($: Engine, settings: SyncSettings, base: string | undefined, t: Strings): Promise<string | undefined> {
  const path = await filePath($, settings.file)
  let bytes: Uint8Array
  try {
    const { base64 } = (await $.fs.read(path, { as: 'bytes' })) as { base64: string }
    bytes = fromBase64(base64)
  } catch (error) {
    return t.fileUnreadable(path, errorLine(String(error), '?'))
  }
  const file = readExport(decodeText(bytes))
  if (!('rows' in file)) return t.csvColumns(file.headers.filter(Boolean).slice(0, 12).join(', '))

  const remoteStatuses = statusesOf(file.rows)
  const remotePriorities = prioritiesOf(file.rows)
  const order = await read($, statuses)
  const levels = await read($, priorities)
  const statusMap = { ...defaultStatusMap(remoteStatuses, order), ...settings.statusMap }
  const priorityMap = { ...defaultPriorityMap(remotePriorities, levels), ...settings.priorityMap }

  const data = (await read($, sync)).data
  const remote = file.rows.map(row =>
    toRemoteRow(base, { ...row, description: fromRedmineText(settings, row.description) }, file.skip, statusMap, priorityMap, order[0] ?? ''),
  )
  const sides = await readLocal($, data, remote, t)
  if (typeof sides === 'string') return sides || t.listFailed
  const planned = plan({
    remote: sides.remote,
    local: sides.local,
    links: data.links,
    conflicts: data.conflicts,
    mode: 'read',
    excluded: [],
    createsRemote: false,
    askOnClash: true,
  })

  const links = { ...planned.links }
  const warnings = [...(file.skip.length > 0 ? [t.csvMissing(file.skip.map(field => t.fieldNames[field] ?? field).join(', '))] : []), ...sides.unread]
  let fromRemote = 0
  for (const action of planned.actions) {
    if (action.kind !== 'create-local' && action.kind !== 'update-local') continue
    if (await applyLocal($, action, links, data, warnings, t, settings.structure !== false)) fromRemote++
  }

  await applyTypes($, remote, links, settings.structure !== false, warnings, t)
  const now = new Date(await $.clock.now()).toISOString()
  await saveSync($, current => ({
    settings: current.settings ? { ...current.settings, statusMap, priorityMap } : current.settings,
    data: {
      links,
      conflicts: planned.conflicts,
      meta: {},
      statuses: remoteStatuses,
      priorities: remotePriorities,
      lastSync: now,
      warnings,
    },
  }))
  await update($, notice, () => t.csvDone(file.rows.length, fromRemote, planned.conflicts.length))
  return undefined
}

/**
 * Keeps each linked task's type label in step with its issue's type: the
 * old one swapped for the new, the task's other labels left be. Read only:
 * a label changed in Backlog.md is not sent.
 */
async function applyTypes(
  $: Engine,
  remote: RemoteItem[],
  links: Record<string, SyncLink>,
  isStructured: boolean,
  warnings: string[],
  t: Strings,
) {
  if (!isStructured) return
  for (const item of remote) {
    const label = labelOf(item.type)
    const link = links[item.key]
    if (!label || !link?.taskId || link.type === label) continue
    const run = await backlog($, args.swapLabel(link.taskId, link.type, label))
    if (run.ok) links[item.key] = { ...link, type: label }
    else warnings.push(t.localFailed(link.taskId, errorLine(run.stderr, '?')))
  }
}

/** One sync with Redmine; answers what went wrong, if it could not run. */
async function syncOnce($: Engine, settings: SyncSettings, base: string, t: Strings): Promise<string | undefined> {
  const project = settings.project.trim()
  const found = await redmineCall($, 'GET', redmineUrls.project(base, project))
  if (!found.ok) return problemOf(t, found, project)
  const statusAnswer = await redmineCall($, 'GET', redmineUrls.statuses(base))
  const remoteStatuses = statusAnswer.ok ? readStatuses(statusAnswer.text) : undefined
  if (!remoteStatuses) return statusAnswer.ok ? t.unexpected('issue_statuses') : problemOf(t, statusAnswer, project)
  const priorityAnswer = await redmineCall($, 'GET', redmineUrls.priorities(base))
  const remotePriorities = (priorityAnswer.ok ? readPriorities(priorityAnswer.text) : undefined) ?? []
  const issues = []
  for (let offset = 0; ; offset += PAGE) {
    const answer = await redmineCall($, 'GET', redmineUrls.issues(base, project, offset, settings.onlyMine))
    const page = answer.ok ? readIssues(answer.text) : undefined
    if (!page) return answer.ok ? t.unexpected('issues') : problemOf(t, answer, project)
    issues.push(...page.issues)
    if (page.issues.length < PAGE || issues.length >= page.total) break
  }

  // The maps: the person's choices over the defaults for what is new.
  const order = await read($, statuses)
  const levels = await read($, priorities)
  const statusMap = { ...defaultStatusMap(remoteStatuses, order), ...settings.statusMap }
  const priorityMap = { ...defaultPriorityMap(remotePriorities, levels), ...settings.priorityMap }

  const data = (await read($, sync)).data
  const fallback = order[0] ?? ''
  const remote = issues.map(issue =>
    toRemoteItem(base, { ...issue, description: fromRedmineText(settings, issue.description) }, statusMap, priorityMap, fallback),
  )
  const sides = await readLocal($, data, remote, t)
  if (typeof sides === 'string') return sides || t.listFailed
  const planned = plan({
    remote: sides.remote,
    local: sides.local,
    links: data.links,
    conflicts: data.conflicts,
    mode: settings.mode,
    excluded: settings.excluded,
    createsRemote: true,
    ownsRef: ref => issueIdOf(base, ref) !== undefined,
  })

  // Who the key's owner is, for the "only mine" view; and, syncing only
  // theirs, a task sent to Redmine is assigned to them, or it would fall
  // out of the list on the next sync.
  const userAnswer = await redmineCall($, 'GET', redmineUrls.currentUser(base))
  const mine = userAnswer.ok ? readCurrentUser(userAnswer.text) : undefined
  const me = mine?.[0]

  const meta = Object.fromEntries(
    issues.map(issue => [String(issue.id), { statusId: issue.statusId, priorityId: issue.priorityId, assigneeId: issue.assigneeId }]),
  )
  const maps = { status: statusMap, priority: priorityMap }
  const lists = { statuses: remoteStatuses, priorities: remotePriorities }
  const links = { ...planned.links }
  const warnings = [...sides.unread]
  let fromRemote = 0
  let toRemote = 0
  for (const action of planned.actions) {
    if (action.kind === 'create-local' || action.kind === 'update-local') {
      if (await applyLocal($, action, links, data, warnings, t, settings.structure !== false)) fromRemote++
    } else if (action.kind === 'update-remote') {
      const body = issueBody(toRedmineText(settings, action.change), maps, lists, meta[action.key])
      const old = data.links[action.key]?.base
      const link = links[action.key]
      for (const field of body.skipped) {
        const value = field === 'status' ? action.change.status : action.change.priority
        warnings.push(field === 'status' ? t.statusNotSent(action.taskId, value ?? '') : t.priorityNotSent(action.taskId, value ?? ''))
        if (old && link) link.base = { ...link.base, [field]: old[field as 'status' | 'priority'] }
      }
      if (Object.keys(body.issue).length === 0) continue
      const answer = await redmineCall($, 'PUT', redmineUrls.issue(base, action.key), { issue: body.issue })
      if (answer.ok) toRemote++
      else {
        if (old && link) link.base = old
        warnings.push(t.refused(action.key, answer.status === 0 ? errorLine(answer.text, '?') : readError(answer.status, answer.text)))
      }
    } else {
      if (settings.onlyMine && me === undefined) {
        warnings.push(t.noMe(action.taskId))
        continue
      }
      const run = await backlog($, args.view(action.taskId))
      const detail = run.ok ? readTaskView(safeParse(run.stdout)) : undefined
      const fields = { ...action.fields, description: detail?.description ?? '' }
      const body = issueBody(toRedmineText(settings, fields), maps, lists)
      const answer = await redmineCall($, 'POST', redmineUrls.create(base), {
        issue: { project_id: project, ...body.issue, ...(settings.onlyMine && me !== undefined ? { assigned_to_id: me } : {}) },
      })
      const id = answer.ok ? readCreated(answer.text) : undefined
      if (id === undefined) {
        warnings.push(t.refused(action.taskId, answer.status === 0 ? errorLine(answer.text, '?') : readError(answer.status, answer.text)))
        continue
      }
      await backlog($, args.addRef(action.taskId, issueUrl(base, id)))
      links[String(id)] = { taskId: action.taskId, base: fields }
      toRemote++
    }
  }

  await applyTypes($, remote, links, settings.structure !== false, warnings, t)
  const now = new Date(await $.clock.now()).toISOString()
  await saveSync($, current => ({
    settings: current.settings ? { ...current.settings, statusMap, priorityMap } : current.settings,
    data: {
      links,
      conflicts: planned.conflicts,
      meta,
      statuses: remoteStatuses,
      priorities: remotePriorities,
      me: mine ?? data.me,
      lastSync: now,
      warnings,
    },
  }))
  await update($, notice, () => t.syncDone({ fromRemote, toRemote, conflicts: planned.conflicts.length }))
  return undefined
}

/** Starts a sync in the background; it ends with the module like the watch. */
function startSync($: Engine) {
  runSync($).catch(() => {
    // Aborted by an unload or a reload.
  })
}

/** The automatic sync, every `intervalMin` minutes while the pane is open. */
async function startSyncTimer($: Engine) {
  stopSyncTimer()
  const settings = (await read($, sync)).settings
  if (!settings || settings.intervalMin <= 0) return
  syncTimer = $.clock.every(settings.intervalMin * 60_000, () => startSync($))
}

function stopSyncTimer() {
  syncTimer?.cancel()
  syncTimer = null
}

/** Settles one conflict: the side picked gives its value to the other. */
async function resolveConflict($: Engine, conflict: SyncConflict, side: 'remote' | 'local') {
  const view = await read($, sync)
  const settings = view.settings
  const t = wordsFor(await text($), settings?.provider)
  const base = settings ? normalizeUrl(settings.url) : undefined
  const isCsv = settings?.provider === 'csv'
  if (!settings || (!base && !isCsv)) return
  const value = side === 'remote' ? conflict.remote : conflict.local
  if (side === 'remote') {
    const run = await backlog($, args.editFields(conflict.taskId, { [conflict.field]: value ?? '' }))
    if (!run.ok) {
      await update($, notice, () => t.localFailed(conflict.taskId, errorLine(run.stderr, '?')))
      return
    }
  } else if (settings.provider === 'jira' && base) {
    const pushed = await pushJira(
      $,
      base,
      conflict.key,
      conflict.taskId,
      { [conflict.field]: value ?? '' },
      { status: settings.statusMap, priority: settings.priorityMap },
      { statuses: view.data.statuses, priorities: view.data.priorities },
      view.data.meta[conflict.key],
      t,
    )
    if (pushed.failed.length > 0) {
      await update($, notice, () => pushed.warnings[0] ?? null)
      return
    }
  } else if (!isCsv && base) {
    const body = issueBody(
      toRedmineText(settings, { [conflict.field]: value ?? '' }),
      { status: settings.statusMap, priority: settings.priorityMap },
      { statuses: view.data.statuses, priorities: view.data.priorities },
      view.data.meta[conflict.key],
    )
    if (body.skipped.length > 0) {
      await update($, notice, () =>
        conflict.field === 'status' ? t.statusNotSent(conflict.taskId, value ?? '') : t.priorityNotSent(conflict.taskId, value ?? ''),
      )
      return
    }
    const answer = await redmineCall($, 'PUT', redmineUrls.issue(base, conflict.key), { issue: body.issue })
    if (!answer.ok) {
      await update($, notice, () => t.refused(conflict.key, answer.status === 0 ? errorLine(answer.text, '?') : readError(answer.status, answer.text)))
      return
    }
  }
  // The file is read only: either way its value is the one agreed, so keeping
  // Backlog.md's counts as a local change, kept until the file changes again.
  const agreed = isCsv ? conflict.remote : value
  await saveSync($, now => {
    const link = now.data.links[conflict.key]
    const links = link ? { ...now.data.links, [conflict.key]: { ...link, base: { ...link.base, [conflict.field]: agreed ?? '' } } } : now.data.links
    const conflicts = now.data.conflicts.filter(one => !(one.key === conflict.key && one.field === conflict.field))
    return { settings: now.settings, data: { ...now.data, links, conflicts } }
  })
  await update($, notice, () => null)
}

/**
 * Picks the tracker. Redmine and Jira start read only, every 5 minutes, the
 * tasks there now kept out; a CSV is read only, read with the button.
 * Switching keeps no mappings (Redmine's go by id, a CSV's by name), and
 * keeps the links only between Redmine and its CSV, which both name issues
 * by number; the tasks there now are kept out of the new tracker.
 */
async function setTracker($: Engine, value: string) {
  if (value !== 'redmine' && value !== 'jira' && value !== 'csv') {
    stopSyncTimer()
    const t = await text($)
    await saveSync($, now => ({ settings: null, data: now.data }))
    await update($, notice, () => t.disconnected)
    return
  }
  const existing = (await read($, tasks)).map(task => task.id)
  await saveSync($, now => {
    if (now.settings?.provider === value) return { settings: now.settings, data: now.data }
    const isCsv = value === 'csv'
    return {
      settings: {
        provider: value,
        url: now.settings?.url ?? '',
        project: now.settings?.project ?? '',
        file: now.settings?.file ?? '',
        mode: 'read',
        onlyMine: false,
        view: 'all',
        intervalMin: isCsv ? 0 : 5,
        statusMap: {},
        priorityMap: {},
        excluded: existing,
      },
      data: {
        ...now.data,
        links: (now.settings?.provider === 'jira') === (value === 'jira') ? now.data.links : {},
        conflicts: [],
        meta: {},
        me: undefined,
        statuses: [],
        priorities: [],
        warnings: [],
        lastError: undefined,
      },
    }
  })
  // A CSV has no timer; Redmine's starts with the pane's watch, or now if it runs.
  if (active) await startSyncTimer($)
}

async function setSyncSettings($: Engine, change: Partial<SyncSettings>) {
  const t = await text($)
  const isCsv = (await read($, sync)).settings?.provider === 'csv'
  if (change.url !== undefined && !normalizeUrl(change.url) && !(isCsv && change.url.trim() === '')) {
    await update($, notice, () => t.badUrl)
    return
  }
  await saveSync($, now => ({
    settings: now.settings ? { ...now.settings, ...change, url: change.url !== undefined ? (normalizeUrl(change.url) ?? '') : now.settings.url } : null,
    data: now.data,
  }))
  await update($, notice, () => null)
  if (change.intervalMin !== undefined && active) await startSyncTimer($)
}

async function openSync($: Engine) {
  await update($, isManagingSync, () => true)
  await update($, isManagingStatuses, () => false)
  await update($, isCreating, () => false)
  await update($, notice, () => null)
  await loadSync($)
}

/** The project's closed statuses: its own, else the closedStatuses option's. */
const closedOf = (kept: Prefs) => kept.closed ?? closedOption

async function savePrefs($: Engine, change: (kept: Prefs) => Prefs) {
  const next = await update($, prefs, change)
  const key = await read($, prefsKey)
  if (!key) return
  try {
    await $.store.set(key, next)
  } catch (error) {
    await update($, notice, () => String(error))
  }
}

/** Gives a status a colour of the palette, or `auto` for the one it would have. */
async function setStatusColor($: Engine, status: string, color: string) {
  await savePrefs($, kept => {
    const colors = { ...kept.colors }
    if (isPaletteColor(color)) colors[status] = color
    else delete colors[status]
    return { ...kept, colors }
  })
}

async function toggleClosed($: Engine, status: string) {
  await savePrefs($, kept => {
    const now = closedOf(kept)
    const isClosed = now.some(one => one.toLowerCase() === status.toLowerCase())
    const next = isClosed ? now.filter(one => one.toLowerCase() !== status.toLowerCase()) : [...now, status]
    return { ...kept, closed: next }
  })
}

async function loadDetail($: Engine, id: string) {
  const run = await backlog($, args.view(id))
  if ((await read($, selectedId)) !== id) return
  if (!run.ok) {
    const t = await text($)
    await update($, notice, () => errorLine(run.stderr, t.couldNotRead(id)))
    return
  }
  const task = readTaskView(safeParse(run.stdout))
  await update($, detail, () => task ?? null)
}

async function receive($: Engine, list: TaskSummary[]) {
  await update($, tasks, () => list)
  await update($, phase, () => ({ kind: 'ready' }) as Phase)
  // The first list of this watch: sync once now, then on the timer.
  const kept = (await read($, sync)).settings
  if (!isSyncArmed && kept && kept.provider !== 'csv') {
    isSyncArmed = true
    startSync($)
    await startSyncTimer($)
  }
  const id = await read($, selectedId)
  if (!id) return
  const shown = await read($, detail)
  const now = list.find(task => task.id === id)
  if (now && (!shown || shown.updatedAt !== now.updatedAt || shown.status !== now.status)) {
    await loadDetail($, id)
  }
}

async function watch($: Engine) {
  if (active) return
  const run = { isStopped: false, stop: () => {} }
  active = run
  try {
    if ((await read($, phase)).kind !== 'ready') await update($, phase, () => ({ kind: 'loading' }) as Phase)
    let failures = 0
    while (!run.isStopped) {
      const exe = await findBin($)
      if (!exe) {
        await update($, phase, () => ({ kind: 'not-installed' }) as Phase)
        return
      }
      await loadStatuses($)
      let stderr = ''
      let isListed = false
      const reader = new JsonDocumentReader()
      try {
        const stream = $.process.spawn({ argv: [exe, ...args.watch()] })
        run.stop = () => void stream.return(undefined as never)
        for await (const chunk of stream) {
          if (run.isStopped) break
          if (chunk.stream === 'stderr') {
            stderr = (stderr + chunk.text).slice(-4000)
            continue
          }
          for (const document of reader.push(chunk.text)) {
            const list = readTaskList(document)
            if (!list) continue
            isListed = true
            await receive($, list)
          }
        }
      } catch (error) {
        stderr ||= String(error)
      }
      if (run.isStopped) return
      if (classify(stderr) === 'not-initialized') {
        await update($, phase, () => ({ kind: 'not-initialized', message: errorLine(stderr, '') }) as Phase)
        return
      }
      // A watch that delivered lists and then ended starts the count over.
      failures = isListed ? 1 : failures + 1
      if (failures >= MAX_ATTEMPTS) {
        const message = errorLine(stderr, (await text($)).watchStopping)
        await update($, phase, () => ({ kind: 'failed', message }) as Phase)
        return
      }
      await $.clock.sleep(1000 * 2 ** (failures - 1))
    }
  } finally {
    if (active === run) active = null
  }
}

/** Starts the watch in the background; it ends with the pane or the module. */
function startWatch($: Engine) {
  watch($).catch(() => {
    // Aborted by an unload or a reload: the next load starts it again.
  })
}

function stopWatch() {
  stopSyncTimer()
  isSyncArmed = false
  if (!active) return
  active.isStopped = true
  active.stop()
  active = null
}

async function retry($: Engine) {
  stopWatch()
  bin = null
  await update($, notice, () => null)
  await update($, phase, () => ({ kind: 'loading' }) as Phase)
  startWatch($)
}

async function select($: Engine, id: string | null) {
  await update($, selectedId, () => id)
  await update($, detail, () => null)
  await update($, notice, () => null)
  await update($, editing, () => null)
  if (id) await loadDetail($, id)
}

/**
 * Runs `task edit` commands for `id` one after another, stopping at the
 * first that fails; then says how it went and reads the task again.
 */
async function edit($: Engine, id: string, commands: string[][]): Promise<boolean> {
  const t = await text($)
  for (const argv of commands) {
    const run = await backlog($, argv)
    if (!run.ok) {
      await update($, notice, () => errorLine(run.stderr, t.couldNotUpdate(id)))
      return false
    }
  }
  await update($, notice, () => t.updated(id))
  await update($, editing, () => null)
  if ((await read($, selectedId)) === id) await loadDetail($, id)
  return true
}

async function rename($: Engine, id: string, title: string) {
  const name = title.trim()
  const shown = (await read($, detail))?.title
  if (!name || name === shown) return
  if (await edit($, id, [args.setTitle(id, name)])) {
    await update($, tasks, list => list.map(task => (task.id === id ? { ...task, title: name } : task)))
  }
}

async function setPriority($: Engine, id: string, priority: string) {
  const shown = (await read($, detail))?.priority
  if (!priority || priority.toLowerCase() === shown?.toLowerCase()) return
  if (await edit($, id, [args.setPriority(id, priority)])) {
    await update($, tasks, list => list.map(task => (task.id === id ? { ...task, priority } : task)))
  }
}

/** Saves a description or plan typed in the inline field. */
async function saveLong($: Engine, id: string, field: LongField, value: string) {
  const task = await read($, detail)
  const before = (field === 'description' ? task?.description : task?.implementationPlan) ?? ''
  if (value.trimEnd() === before.trimEnd()) {
    const t = await text($)
    await update($, notice, () => t.noChange)
    await update($, editing, () => null)
    return
  }
  await edit($, id, [field === 'description' ? args.setDescription(id, value) : args.setPlan(id, value)])
}

async function findEditor($: Engine): Promise<string[] | undefined> {
  const run = await backlog($, args.defaultEditor())
  return pickEditor({
    configured: run.ok ? run.stdout : undefined,
    visual: await $.env.get('VISUAL'),
    editor: await $.env.get('EDITOR'),
    os: await $.env.get('OS'),
  })
}

/**
 * Hands a description or plan to the person's own editor: writes it to a
 * temp file, runs the editor on it and waits for it to exit (so the editor
 * must block, as `code --wait` does), then reads it back and saves it.
 */
async function openInEditor($: Engine, id: string, field: LongField) {
  const t = await text($)
  const editor = await findEditor($)
  if (!editor) {
    await update($, notice, () => t.noEditor)
    return
  }
  const task = await read($, detail)
  const before = (field === 'description' ? task?.description : task?.implementationPlan) ?? ''
  const path = editorFile(
    {
      tmpdir: await $.env.get('TMPDIR'),
      temp: await $.env.get('TEMP'),
      tmp: await $.env.get('TMP'),
      userProfile: await $.env.get('USERPROFILE'),
      os: await $.env.get('OS'),
    },
    id,
    field,
  )
  let after: string
  try {
    await $.fs.write(path, before)
    await update($, notice, () => t.editorWaiting)
    const done = await $.process.run([...editor, path], { timeoutMs: EDITOR_TIMEOUT_MS })
    if (done.exitCode !== 0) {
      await update($, notice, () => t.editorFailed(errorLine(done.stderr, `exit code ${done.exitCode}`)))
      return
    }
    after = (await $.fs.read(path)).replace(/\r\n/g, '\n')
  } catch (error) {
    await update($, notice, () => t.editorFailed(String(error)))
    return
  }
  if (after.trimEnd() === before.trimEnd()) {
    await update($, notice, () => t.noChange)
    return
  }
  const value = after.replace(/\n+$/, '')
  await edit($, id, [field === 'description' ? args.setDescription(id, value) : args.setPlan(id, value)])
}

async function toggleCriterion($: Engine, id: string, index: number, isChecked: boolean) {
  await edit($, id, [isChecked ? args.uncheckCriterion(id, index) : args.checkCriterion(id, index)])
}

async function addCriterion($: Engine, id: string, value: string) {
  const criterion = value.trim()
  if (criterion) await edit($, id, [args.addCriterion(id, criterion)])
}

async function removeCriterion($: Engine, id: string, index: number) {
  await edit($, id, [args.removeCriterion(id, index)])
}

/**
 * Edits one criterion by writing the whole list again, in order: the CLI
 * keeps the ticks of the texts that did not change, so a ticked criterion
 * whose text changed is ticked again by a second command.
 */
async function rewriteCriterion($: Engine, id: string, index: number, value: string) {
  const criteria = (await read($, detail))?.acceptanceCriteria ?? []
  const texts = rewriteCriteria(criteria, index, value)
  if (!texts) {
    await update($, editing, () => null)
    return
  }
  const position = criteria.findIndex(item => item.index === index) + 1
  const wasChecked = criteria[position - 1]?.checked === true
  const commands = [args.setCriteria(id, texts)]
  if (wasChecked) commands.push(args.checkCriterion(id, position))
  await edit($, id, commands)
}

async function setStatus($: Engine, id: string, status: string) {
  const run = await backlog($, args.setStatus(id, status))
  const t = await text($)
  await update($, notice, () => (run.ok ? t.moved(id, status) : errorLine(run.stderr, t.couldNotMove(id))))
  if (!run.ok) return
  // Shown at once; the watch's next list confirms it.
  await update($, tasks, list => list.map(task => (task.id === id ? { ...task, status } : task)))
  if ((await read($, selectedId)) === id) await loadDetail($, id)
}

async function create($: Engine, title: string) {
  const name = title.trim()
  if (!name) return
  const run = await backlog($, args.create(name))
  const t = await text($)
  await update($, notice, () =>
    run.ok ? t.created(createdId(run.stdout) ?? t.theTask) : errorLine(run.stderr, t.couldNotCreate),
  )
  if (run.ok) await update($, isCreating, () => false)
}

async function openStatuses($: Engine) {
  await update($, isManagingStatuses, () => true)
  await update($, isCreating, () => false)
  await update($, editing, () => null)
  await update($, notice, () => null)
  // Read them again: they may have changed since the watch started.
  await loadStatuses($)
}

async function closeStatuses($: Engine) {
  await update($, isManagingStatuses, () => false)
  await update($, editing, () => null)
  await update($, newStatusAt, () => null)
}

/** The config file Backlog.md reads, nearest first, as it looks for it. */
async function findConfig($: Engine): Promise<string | undefined> {
  for (const path of configCandidates(cwd)) {
    try {
      if (await $.fs.exists(path)) return path
    } catch {
      // A path the host will not look at: try the next.
    }
  }
  return undefined
}

/**
 * Writes `next` as the project's statuses. Backlog.md has no command for
 * it, so this rewrites only the `statuses` line of its config, then asks
 * `backlog config get statuses` and puts the file back as it was when
 * Backlog.md does not read exactly `next`. The one write outside the CLI.
 */
async function writeStatuses($: Engine, next: string[]): Promise<boolean> {
  const t = await text($)
  const path = await findConfig($)
  if (!path) {
    await update($, notice, () => t.configNotFound)
    return false
  }
  let before: string
  try {
    before = await $.fs.read(path)
  } catch (error) {
    await update($, notice, () => String(error))
    return false
  }
  const after = rewriteStatuses(before, next)
  if (after === undefined) {
    await update($, notice, () => t.configUnreadable)
    return false
  }
  try {
    await $.fs.write(path, after)
  } catch (error) {
    await update($, notice, () => String(error))
    return false
  }
  const run = await backlog($, args.statuses())
  if (!run.ok || !sameStatuses(parseStatuses(run.stdout), next)) {
    try {
      await $.fs.write(path, before)
    } catch {
      // Nothing more to do: the notice says the change did not take.
    }
    await update($, notice, () => t.configMismatch)
    return false
  }
  await update($, statuses, () => next)
  return true
}

/** Adds a status where the position picker says (by default, before the final one). */
async function addStatus($: Engine, name: string) {
  const t = await text($)
  const order = await read($, statuses)
  const position = (await read($, newStatusAt)) ?? Math.max(0, order.length - 1)
  const problem = statusProblem(name, order)
  if (problem) {
    await update($, notice, () => t.statusProblem[problem] ?? problem)
    return
  }
  const status = name.trim()
  const at = Math.max(0, Math.min(order.length, position))
  const next = [...order.slice(0, at), status, ...order.slice(at)]
  if (await writeStatuses($, next)) {
    await update($, notice, () => t.statusAdded(status))
    await update($, newStatusAt, () => null)
  }
}

/**
 * Deletes a status no task is in. One that tasks are in, the one new tasks
 * start in, and either of the last two are kept.
 */
async function removeStatus($: Engine, status: string) {
  const t = await text($)
  const order = await read($, statuses)
  const inUse = (await read($, tasks)).some(task => task.status === status)
  if (inUse || !order.includes(status)) return
  if (order.length <= 2) {
    await update($, notice, () => t.cannotRemoveLast)
    return
  }
  const fallback = await backlog($, args.defaultStatus())
  if (fallback.ok && fallback.stdout.trim().toLowerCase() === status.toLowerCase()) {
    await update($, notice, () => t.cannotRemoveDefault(status))
    return
  }
  if (await writeStatuses($, order.filter(one => one !== status))) {
    await update($, notice, () => t.statusRemoved(status))
    await update($, editing, () => null)
    // A status of the same name added later starts afresh.
    const kept = await read($, prefs)
    if (status in kept.colors || kept.closed?.includes(status)) {
      await savePrefs($, now => {
        const colors = { ...now.colors }
        delete colors[status]
        return now.closed ? { colors, closed: now.closed.filter(one => one !== status) } : { colors }
      })
    }
  }
}

/**
 * What the board's surface module posted: a card moved to another column,
 * or opened. It came from code, so it is checked against the tasks shown.
 */
async function onBoardMessage($: Engine, data: unknown) {
  if (!isRecord(data) || typeof data.id !== 'string') return
  const id = data.id
  const list = await read($, tasks)
  const task = list.find(one => one.id === id)
  if (!task) return
  if (data.type === 'open') {
    await select($, id)
    return
  }
  if (data.type !== 'move' || typeof data.status !== 'string' || data.status === task.status) return
  const shown = groupTasks(list, await read($, statuses), 0).map(group => group.status)
  if (shown.includes(data.status)) await setStatus($, id, data.status)
}

async function work($: Engine, id: string) {
  const t = await text($)
  const draft = t.workPrompt(id)
  const box = await $.prompt.read()
  const filled =
    box.text.trim() === ''
      ? await $.prompt.fill({ text: draft, mode: 'replace' })
      : await $.prompt.fill({ text: `\n\n${draft}`, mode: 'append' })
  await update($, notice, () => (filled.isFilled ? t.draftReady(id) : t.draftRejected(draft)))
}

/**
 * Starts a request to Claude about the task: `Update <ID>: ` in the prompt
 * box, the caret after it, never sent. An empty box is replaced; text
 * already there is kept and the request starts on a new line below it.
 */
async function editWithClaude($: Engine, id: string) {
  const t = await text($)
  const draft = t.editPrompt(id)
  const box = await $.prompt.read()
  const filled =
    box.text.trim() === ''
      ? await $.prompt.fill({ text: draft, mode: 'replace' })
      : await $.prompt.fill({ text: `\n${draft}`, mode: 'append' })
  await update($, notice, () => (filled.isFilled ? t.editReady(id) : t.draftRejected(draft)))
}

export const register: Register = (on, options) => {
  configured = typeof options.backlogPath === 'string' ? options.backlogPath : ''
  doneLimit = typeof options.doneLimit === 'number' ? options.doneLimit : 5
  closedOption = parseClosed(options.closedStatuses)
  redmineKey = typeof options.redmineApiKey === 'string' ? options.redmineApiKey.trim() : ''
  jiraEmail = typeof options.jiraEmail === 'string' ? options.jiraEmail.trim() : ''
  jiraToken = typeof options.jiraApiToken === 'string' ? options.jiraApiToken.trim() : ''
  languageOption = options.language
  language = null

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    cwd = e.cwd
    // A reload gives the board another try.
    await update($, isBoardFailed, () => false)
    await $.command.register({
      name: COMMAND,
      description: (await text($)).commandDescription,
    })
    // After a reload the pane may still be up: pick its watch up again.
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) startWatch($)
    return started
  })

  on('command.run', { command: COMMAND }, async $ => {
    const t = await text($)
    if ((await $.session.surfaces()).length === 0) {
      const run = await backlog($, args.list())
      if (!run.ok) {
        if (!(await findBin($))) return { text: t.cliMissingText }
        return {
          text: classify(run.stderr) === 'not-initialized' ? t.noProjectText : errorLine(run.stderr, t.listFailed),
        }
      }
      await loadStatuses($)
      return { text: summarize(readTaskList(safeParse(run.stdout)) ?? [], await read($, statuses), t) }
    }
    const opened = await $.ui.open({ id: PANE, title: t.paneTitle })
    startWatch($)
    return { text: opened.isPlaced ? t.opened : t.waitingForRoom(opened.reason) }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    stopWatch()
    await update($, phase, () => ({ kind: 'idle' }) as Phase)
    return next(e)
  })

  on('ui.message', { element: 'board' }, async ($, e, next) => {
    await onBoardMessage($, e.data)
    return next(e)
  })

  on('ui.fault', { element: 'board' }, async ($, e, next) => {
    await update($, isBoardFailed, () => true)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button, Markdown } = ui
    // Fields and pickers only where the surface's table has them (not mobile).
    const hasForms = e.surface === 'terminal' || e.surface === 'desktop' || e.surface === 'vscode'
    const Input = hasForms && 'Input' in ui ? ui.Input : undefined
    const Select = hasForms && 'Select' in ui ? ui.Select : undefined
    // The board where a Client draws (terminal, desktop); the list elsewhere.
    const isBoardSurface = e.surface === 'terminal' || e.surface === 'desktop'
    const Client = isBoardSurface && 'Client' in ui ? ui.Client : undefined
    const t = await text($)
    const now = await read($, phase)
    const message = await read($, notice)

    const isMultiline = Input ? await hasMultiline($) : false
    const shownBody = (body: string | null) =>
      body?.trim() ? <Markdown text={body} /> : <Text dimColor>{t.noneYet}</Text>
    // A section's title, set apart by a rule.
    const ruled = (text: string) => (
      <Text>
        <Text dimColor>── </Text>
        <Text bold>{text}</Text>
      </Text>
    )
    // A description or plan, with a way to edit it where the surface has
    // fields: inline from 2.1.301, else in the person's editor.
    const section = (title: string, body: string | null, id: string, field: LongField, now: string | null) => {
      if (!Input) {
        return (
          <Box flexDirection="column">
            {ruled(title)}
            {shownBody(body)}
          </Box>
        )
      }
      if (!isMultiline) {
        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1}>
              {ruled(title)}
              <Button key={`editor-${field}`} plain dimColor label={t.openInEditor} onPress={() => openInEditor($, id, field)} />
            </Box>
            {shownBody(body)}
          </Box>
        )
      }
      if (now === field) {
        return (
          <Box flexDirection="column">
            {ruled(title)}
            <Input
              key={`${field}-input`}
              rows={8}
              autoFocus
              value={body ?? ''}
              submitLabel={t.save}
              onSubmit={value => saveLong($, id, field, value)}
            />
            <Box flexDirection="row" gap={1}>
              <Text dimColor>{t.multilineHint}</Text>
              <Button key={`${field}-cancel`} label={t.cancel} onPress={() => update($, editing, () => null)} />
            </Box>
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          <Box flexDirection="row" gap={1}>
            {ruled(title)}
            <Button key={`edit-${field}`} plain dimColor label={t.edit} onPress={() => update($, editing, () => field)} />
          </Box>
          {shownBody(body)}
        </Box>
      )
    }
    const retryButton = <Button key="retry" variant="primary" label={t.retry} onPress={() => retry($)} />
    const footer = message ? <Text dimColor>{message}</Text> : null

    if (now.kind === 'not-installed') {
      return (
        <Box flexDirection="column" gap={1}>
          <Text bold>{t.notInstalledTitle}</Text>
          <Markdown text={t.notInstalledHelp} />
          {retryButton}
        </Box>
      )
    }
    if (now.kind === 'not-initialized') {
      return (
        <Box flexDirection="column" gap={1}>
          <Text bold>{t.notInitializedTitle}</Text>
          <Markdown text={t.notInitializedHelp} />
          {retryButton}
        </Box>
      )
    }
    if (now.kind === 'failed') {
      return (
        <Box flexDirection="column" gap={1}>
          <Text bold color="error">{t.failedTitle}</Text>
          <Text>{now.message}</Text>
          {retryButton}
        </Box>
      )
    }
    if (now.kind !== 'ready') {
      return <Text dimColor>{t.loadingTasks}</Text>
    }

    const id = await read($, selectedId)
    const order = await read($, statuses)
    const kept = await read($, prefs)
    const closed = closedOf(kept)

    const synced = await read($, sync)
    const syncTime = synced.data.lastSync ? clockTime(synced.data.lastSync, language ?? 'en') : null

    if (await read($, isManagingSync)) {
      const settings = synced.settings
      const data = synced.data
      const levels = await read($, priorities)
      const close = () => update($, isManagingSync, () => false)
      const isCsv = settings?.provider === 'csv'
      const isJira = settings?.provider === 'jira'
      const w = wordsFor(t, settings?.provider)
      const needsEmail = isJira && !!settings && jira.isCloud(settings.url) && !jiraEmail
      const hasKey = isJira ? !!jiraToken && !needsEmail : !!redmineKey
      const trackerName = (provider: string | undefined) =>
        provider === 'csv' ? t.trackerCsv : provider === 'jira' ? t.trackerJira : provider === 'redmine' ? t.trackerRedmine : t.noTracker
      const isHelpOpen = await read($, isSyncHelpOpen)
      // A section's title, and a setting's one-line explanation under it.
      const heading = (text: string) => (
        <Text>
          <Text dimColor>── </Text>
          <Text bold>{text}</Text>
        </Text>
      )
      const hint = (text: string) => (
        <Box paddingLeft={2}>
          <Text dimColor>{text}</Text>
        </Box>
      )
      // The file by its name alone: its whole path is in its field below.
      const where = settings
        ? isCsv
          ? settings.file.split(/[\\/]/).pop() || '—'
          : [settings.url || '—', settings.project || '—'].join(' · ')
        : ''
      const how = settings
        ? isCsv
          ? [t.readOnlyShort, t.manualOnly]
          : [
              settings.mode === 'both' ? t.bothShort : t.readOnlyShort,
              settings.intervalMin > 0 ? t.everyMinutes(settings.intervalMin) : t.manualOnly,
              ...(settings.onlyMine ? [t.mineShort] : []),
            ]
        : []
      const formatSelect = settings && Select && !isJira ? (
        <Box flexDirection="column">
          <Select
            key="sync-format"
            label={t.textFormat}
            value={settings.textFormat ?? 'textile'}
            options={[
              { value: 'textile', label: 'Textile' },
              { value: 'markdown', label: 'Markdown' },
            ]}
            onSelect={value => setSyncSettings($, { textFormat: value === 'markdown' ? 'markdown' : 'textile' })}
          />
          {hint(t.textFormatHint)}
        </Box>
      ) : null
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <Button key="sync-back" plain label={t.back} onPress={close} />
            <Text bold>{t.integrationTitle}</Text>
          </Box>
          {footer}
          {settings ? (
            // Where it syncs with, how it went, and the button to sync now.
            <Box flexDirection="column">
              <Text>
                <Text bold>{trackerName(settings.provider)}</Text>
                <Text dimColor> · {where}</Text>
              </Text>
              <Text dimColor>{[...how, syncTime ? t.lastSync(syncTime) : t.notSynced].join(' · ')}</Text>
              {!isCsv && !hasKey ? (
                <Text color="warning">{needsEmail && jiraToken ? t.emailMissing : w.apiKeyMissing}</Text>
              ) : null}
              {data.lastError ? <Text color="error">{data.lastError}</Text> : null}
              {data.warnings.map(warning => (
                <Text color="warning">{warning}</Text>
              ))}
              <Box flexDirection="row" flexWrap="wrap" gap={1} marginTop={1}>
                <Button
                  key="sync-now"
                  variant="primary"
                  label={synced.isSyncing ? t.syncing : t.syncNow}
                  onPress={() => runSync($)}
                />
              </Box>
            </Box>
          ) : (
            <Text dimColor>{t.noTrackerIntro}</Text>
          )}
          {settings && data.conflicts.length > 0 ? (
            <Box flexDirection="column">
              {heading(t.conflictsTitle)}
              {data.conflicts.map((conflict, i) => (
                <Box flexDirection="column">
                  <Text>{t.conflictLine(conflict.taskId, t.fieldNames[conflict.field] ?? conflict.field)}</Text>
                  <Text dimColor>
                    {isCsv ? t.inFile : w.inRedmine}: {conflict.remote?.trim() ? conflict.remote : t.empty}
                  </Text>
                  <Text dimColor>
                    {t.inBacklog}: {conflict.local?.trim() ? conflict.local : t.empty}
                  </Text>
                  <Box flexDirection="row" flexWrap="wrap" gap={1}>
                    <Button key={`conflict-remote-${i}`} label={isCsv ? t.useFile : w.useRemote} onPress={() => resolveConflict($, conflict, 'remote')} />
                    <Button key={`conflict-local-${i}`} label={t.useLocal} onPress={() => resolveConflict($, conflict, 'local')} />
                  </Box>
                </Box>
              ))}
            </Box>
          ) : null}
          <Box flexDirection="column">
            {heading(t.sectionSource)}
            {Select ? (
              <Select
                key="sync-tracker"
                label={t.tracker}
                value={settings?.provider ?? 'none'}
                options={[
                  { value: 'none', label: t.noTracker },
                  { value: 'redmine', label: t.trackerRedmine },
                  { value: 'jira', label: t.trackerJira },
                  { value: 'csv', label: t.trackerCsv },
                ]}
                onSelect={value => setTracker($, value)}
              />
            ) : (
              <Text>
                {t.tracker}: {trackerName(settings?.provider)}
              </Text>
            )}
            {settings && Input && isCsv ? (
              <Box flexDirection="column">
                <Input
                  key="sync-file"
                  label={t.csvFile}
                  placeholder={t.csvPlaceholder}
                  value={settings.file}
                  submitLabel={t.save}
                  onSubmit={value => setSyncSettings($, { file: value.trim() })}
                />
                {hint(t.csvHow)}
                <Input
                  key="sync-url"
                  label={t.csvUrl}
                  value={settings.url}
                  submitLabel={t.save}
                  onSubmit={value => setSyncSettings($, { url: value })}
                />
                {hint(t.csvUrlHint)}
              </Box>
            ) : null}
            {settings && Input && !isCsv ? (
              <Box flexDirection="column">
                <Input
                  key="sync-url"
                  label={w.redmineUrl}
                  placeholder={w.urlPlaceholder}
                  value={settings.url}
                  submitLabel={t.save}
                  onSubmit={value => setSyncSettings($, { url: value })}
                />
                <Input
                  key="sync-project"
                  label={w.redmineProject}
                  placeholder={w.projectPlaceholder}
                  value={settings.project}
                  submitLabel={t.save}
                  onSubmit={value => setSyncSettings($, { project: isJira ? jira.projectKey(value) : value.trim() })}
                />
              </Box>
            ) : null}
            {settings && !isCsv && hasKey ? <Text dimColor>{w.apiKeySet}</Text> : null}
          </Box>
          {settings && Select ? (
            <Box flexDirection="column">
              {heading(t.sectionHow)}
              {isCsv ? hint(t.csvReadOnly) : null}
              {!isCsv ? (
                <Box flexDirection="column">
                  <Select
                    key="sync-mode"
                    label={t.mode}
                    value={settings.mode}
                    options={[
                      { value: 'read', label: w.modeRead },
                      { value: 'both', label: t.modeBoth },
                    ]}
                    onSelect={value => setSyncSettings($, { mode: value === 'both' ? 'both' : 'read' })}
                  />
                  {hint(settings.mode === 'both' ? w.modeBothHint : w.modeReadHint)}
                  <Select
                    key="sync-scope"
                    label={t.scope}
                    value={settings.onlyMine ? 'mine' : 'all'}
                    options={[
                      { value: 'all', label: t.scopeAll },
                      { value: 'mine', label: t.scopeMine },
                    ]}
                    onSelect={value => setSyncSettings($, { onlyMine: value === 'mine' })}
                  />
                  <Select
                    key="sync-interval"
                    label={t.every}
                    value={String(settings.intervalMin)}
                    options={[
                      { value: '0', label: t.manualOnly },
                      ...[5, 15, 30, 60].map(n => ({ value: String(n), label: t.everyMinutes(n) })),
                    ]}
                    onSelect={value => setSyncSettings($, { intervalMin: Number(value) })}
                  />
                  {hint(t.intervalHint)}
                </Box>
              ) : null}
              {formatSelect}
              <Select
                key="sync-structure"
                label={t.structure}
                value={settings.structure === false ? 'off' : 'on'}
                options={[
                  { value: 'on', label: t.structureOn },
                  { value: 'off', label: t.structureOff },
                ]}
                onSelect={value => setSyncSettings($, { structure: value === 'on' })}
              />
              {hint(t.structureHint)}
              {isJira && settings.mode === 'both' && (data.issueTypes ?? []).length > 0 ? (
                <Select
                  key="sync-issue-type"
                  label={t.issueType}
                  value={settings.issueType ?? ''}
                  options={[
                    { value: '', label: t.issueTypeAuto },
                    ...(data.issueTypes ?? []).map(type => ({ value: type.id, label: type.name })),
                  ]}
                  onSelect={value => setSyncSettings($, { issueType: value })}
                />
              ) : null}
              {settings.mode === 'both' && settings.excluded.length > 0 ? (
                <Box flexDirection="row" flexWrap="wrap" gap={1}>
                  <Text dimColor>{w.excludedNote(settings.excluded.length)}</Text>
                  <Button key="sync-include-old" plain label={t.includeOld} onPress={() => setSyncSettings($, { excluded: [] })} />
                </Box>
              ) : null}
            </Box>
          ) : null}
          {settings && Select && data.statuses.length > 0 ? (
            <Box flexDirection="column">
              {heading(isCsv ? t.statusMappingCsv : w.statusMapping)}
              {data.statuses.map(status => (
                <Select
                  key={`sync-status-${status.id}`}
                  label={status.name}
                  value={settings.statusMap[String(status.id)] ?? order[0] ?? ''}
                  options={order.map(one => ({ value: one, label: one }))}
                  onSelect={value => setSyncSettings($, { statusMap: { ...settings.statusMap, [String(status.id)]: value } })}
                />
              ))}
            </Box>
          ) : null}
          {settings && Select && data.priorities.length > 0 ? (
            <Box flexDirection="column">
              {heading(isCsv ? t.priorityMappingCsv : w.priorityMapping)}
              {data.priorities.map(priority => (
                <Select
                  key={`sync-priority-${priority.id}`}
                  label={priority.name}
                  value={settings.priorityMap[String(priority.id)] ?? ''}
                  options={[
                    { value: '', label: t.leaveAlone },
                    ...levels.map(one => ({ value: one, label: t.priorityName[one.toLowerCase()] ?? one })),
                  ]}
                  onSelect={value => setSyncSettings($, { priorityMap: { ...settings.priorityMap, [String(priority.id)]: value } })}
                />
              ))}
            </Box>
          ) : null}
          {settings && data.statuses.length === 0 ? <Text dimColor>{t.mappingLater}</Text> : null}
          {settings ? (
            <Box flexDirection="column">
              <Button
                key="sync-help"
                plain
                dimColor
                label={`${isHelpOpen ? '▾' : '▸'} ${t.howItWorks}`}
                onPress={() => update($, isSyncHelpOpen, now => !now)}
              />
              {isHelpOpen ? <Text dimColor>{isCsv ? t.csvNote : w.syncNote}</Text> : null}
            </Box>
          ) : null}
          {settings ? (
            <Box flexDirection="row">
              <Button key="sync-remove" label={t.disconnect} onPress={() => setTracker($, 'none')} />
            </Box>
          ) : null}
        </Box>
      )
    }

    if (await read($, isManagingStatuses)) {
      const all = await read($, tasks)
      const now = await read($, editing)
      const shown = groupTasks(all, order, 0, closed, kept.colors)
      const final = order[order.length - 1]
      const at = (await read($, newStatusAt)) ?? Math.max(0, order.length - 1)
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <Button key="statuses-back" plain label={t.back} onPress={() => closeStatuses($)} />
            <Text bold>{t.statusesTitle}</Text>
          </Box>
          {footer}
          <Box flexDirection="column">
            {order.map((status, i) => {
              const count = all.filter(task => task.status === status).length
              const group = shown.find(one => one.status === status)
              // Closed shows on its checkbox.
              const tags = status === final ? [t.finalTag] : []
              if (now === `remove-status:${status}`) {
                return (
                  <Box flexDirection="row" flexWrap="wrap" gap={1}>
                    <Text>{t.confirmRemoveStatus(status)}</Text>
                    <Button
                      key={`status-remove-yes-${i}`}
                      variant="primary"
                      label={t.remove}
                      onPress={() => removeStatus($, status)}
                    />
                    <Button key="status-remove-no" label={t.keep} onPress={() => update($, editing, () => null)} />
                  </Box>
                )
              }
              const picked = kept.colors[status]
              const colourOptions = [
                { value: 'auto', label: t.autoColour },
                ...PALETTE.map(key => ({ value: key, label: t.colourNames[key] ?? key })),
              ]
              const shownColour = isPaletteColor(picked) ? picked : 'auto'
              const nextColour = () => {
                const at = colourOptions.findIndex(option => option.value === shownColour)
                return colourOptions[(at + 1) % colourOptions.length]?.value ?? 'auto'
              }
              return (
                <Box flexDirection="row" flexWrap="wrap" gap={1}>
                  <Text color={group?.color}>■</Text>
                  <Text bold={!group?.isClosed} dimColor={group?.isClosed}>
                    {status}
                  </Text>
                  <Text dimColor>
                    {t.taskCount(count)}
                    {tags.length > 0 ? ` · ${tags.join(' · ')}` : ''}
                  </Text>
                  {Select ? (
                    <Select
                      key={`status-colour-${i}`}
                      label={t.colour}
                      value={shownColour}
                      options={colourOptions}
                      onSelect={value => setStatusColor($, status, value)}
                    />
                  ) : (
                    <Button
                      key={`status-colour-${i}`}
                      plain
                      label={`${t.colour}: ${colourOptions.find(option => option.value === shownColour)?.label ?? ''}`}
                      onPress={() => setStatusColor($, status, nextColour())}
                    />
                  )}
                  {status !== final ? (
                    <Button
                      key={`status-closed-${i}`}
                      plain
                      label={`${group?.isClosed ? '[x]' : '[ ]'} ${t.closedCheck}`}
                      onPress={() => toggleClosed($, status)}
                    />
                  ) : null}
                  {count === 0 ? (
                    <Button
                      key={`status-remove-${i}`}
                      plain
                      dimColor
                      label={t.remove}
                      onPress={() => update($, editing, () => `remove-status:${status}`)}
                    />
                  ) : null}
                </Box>
              )
            })}
          </Box>
          {Input && Select ? (
            <Box flexDirection="column">
              <Select
                key="status-position"
                label={t.position}
                value={String(at)}
                options={[
                  { value: '0', label: t.atStart },
                  ...order.map((status, i) => ({ value: String(i + 1), label: t.after(status) })),
                ]}
                onSelect={value => update($, newStatusAt, () => Number(value))}
              />
              <Input
                key="status-new"
                placeholder={t.newStatus}
                submitLabel={t.add}
                value=""
                onSubmit={value => addStatus($, value)}
              />
            </Box>
          ) : null}
          <Text dimColor>{t.closedHint}</Text>
          <Text dimColor>{t.statusesNote}</Text>
        </Box>
      )
    }

    if (id) {
      const task = await read($, detail)
      const summary = (await read($, tasks)).find(one => one.id === id)
      const status = task?.status ?? summary?.status ?? ''
      const choices = order.includes(status) || !status ? order : [...order, status]
      const color = groupTasks([], choices, 0, closed, kept.colors).find(group => group.status === status)?.color
      const title = task?.title ?? summary?.title ?? id
      const priority = task?.priority ?? summary?.priority ?? null
      const isHigh = isHighPriority(priority)
      const around = neighbours(choices, status, closed)
      const now = await read($, editing)
      const stopEditing = () => update($, editing, () => null)

      // Where the task comes from: its issue, its type and its parent task.
      const all = await read($, tasks)
      const linked = synced.settings ? Object.entries(synced.data.links).find(([, link]) => link.taskId === id) : undefined
      const provider = synced.settings?.provider
      const trackerLabel = provider === 'jira' ? 'Jira' : 'Redmine'
      const parentId = summary?.parentTaskId ?? null
      const parentTitle = parentId ? all.find(one => one.id === parentId)?.title : undefined
      const origin = [
        ...(linked ? [`${trackerLabel} ${provider === 'jira' ? linked[0] : `#${linked[0]}`}`] : []),
        ...(linked?.[1].type ? [linked[1].type] : []),
        ...(parentId ? [t.insideOf(parentId, parentTitle)] : []),
      ]
      const isReadOnly = provider === 'csv' || synced.settings?.mode !== 'both'
      const otherLabels = (summary?.labels ?? []).filter(label => label !== linked?.[1].type)

      // Priorities: the configured ones, the task's own if the config lacks
      // it. A priority once set cannot be cleared through the CLI, so "None"
      // is offered only while the task has none.
      const levels = await read($, priorities)
      const current = levels.find(one => one.toLowerCase() === priority?.toLowerCase()) ?? priority
      const priorityOptions = [
        ...(current ? [] : [{ value: '', label: t.noPriority }]),
        ...(current && !levels.includes(current) ? [current] : []).concat(levels).map(one => ({
          value: one,
          label: t.priorityName[one.toLowerCase()] ?? one,
        })),
      ]

      const criteria = task ? (
        <Box flexDirection="column">
          {ruled(t.criteria)}
          {task.acceptanceCriteria.length === 0 ? <Text dimColor>{t.noneYet}</Text> : null}
          {task.acceptanceCriteria.map(item => {
            if (Input && now === `criterion:${item.index}`) {
              return (
                <Box flexDirection="row" gap={1}>
                  <Input
                    key={`criterion-text-${item.index}`}
                    autoFocus
                    value={item.text}
                    submitLabel={t.save}
                    onSubmit={value => rewriteCriterion($, id, item.index, value)}
                  />
                  <Button key="criterion-cancel" label={t.cancel} onPress={stopEditing} />
                </Box>
              )
            }
            if (now === `remove:${item.index}`) {
              return (
                <Box flexDirection="row" flexWrap="wrap" gap={1}>
                  <Text>{t.confirmRemove(item.index)}</Text>
                  <Button
                    key={`criterion-remove-yes-${item.index}`}
                    variant="primary"
                    label={t.remove}
                    onPress={() => removeCriterion($, id, item.index)}
                  />
                  <Button key="criterion-remove-no" label={t.keep} onPress={stopEditing} />
                </Box>
              )
            }
            return (
              <Box flexDirection="row" flexWrap="wrap" gap={1}>
                <Button
                  key={`criterion-check-${item.index}`}
                  plain
                  dimColor={item.checked}
                  onPress={() => toggleCriterion($, id, item.index, item.checked)}
                >
                  {item.checked ? '[x]' : '[ ]'} {item.index}. {item.text}
                </Button>
                {Input ? (
                  <Button
                    key={`criterion-edit-${item.index}`}
                    plain
                    dimColor
                    label={t.edit}
                    onPress={() => update($, editing, () => `criterion:${item.index}`)}
                  />
                ) : null}
                <Button
                  key={`criterion-remove-${item.index}`}
                  plain
                  dimColor
                  label={t.remove}
                  onPress={() => update($, editing, () => `remove:${item.index}`)}
                />
              </Box>
            )
          })}
          {Input && now === 'criterion:new' ? (
            <Box flexDirection="row" gap={1}>
              <Input
                key="criterion-new"
                autoFocus
                placeholder={t.newCriterion}
                submitLabel={t.add}
                value=""
                onSubmit={value => addCriterion($, id, value)}
              />
              <Button key="criterion-new-cancel" label={t.cancel} onPress={stopEditing} />
            </Box>
          ) : Input ? (
            <Box flexDirection="row">
              <Button key="criterion-add" plain label={t.addCriterion} onPress={() => update($, editing, () => 'criterion:new')} />
            </Box>
          ) : null}
        </Box>
      ) : null

      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="row" gap={1}>
            <Button key="back" plain label={t.back} onPress={() => select($, null)} />
            <Text dimColor>{id}</Text>
            <Text color={color}>{status}</Text>
          </Box>
          {origin.length > 0 || otherLabels.length > 0 ? (
            <Box flexDirection="column">
              {origin.length > 0 ? <Text dimColor>{origin.join(' · ')}</Text> : null}
              {otherLabels.length > 0 ? <Text dimColor>{t.labelsLine(otherLabels.join(', '))}</Text> : null}
              {linked ? <Text dimColor>{isReadOnly ? t.readOnlyHint(trackerLabel) : t.bothWaysHint(trackerLabel)}</Text> : null}
            </Box>
          ) : null}
          {Input ? (
            <Input key="title" label={t.title} value={title} submitLabel={t.save} onSubmit={value => rename($, id, value)} />
          ) : (
            <Text bold>
              {isHigh ? <Text color="error">! </Text> : ''}
              {title}
            </Text>
          )}
          {Select ? (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              {around.previous ? (
                <Button
                  key="status-prev"
                  hotkey="h"
                  label={`◀ ${around.previous}`}
                  onPress={() => setStatus($, id, around.previous ?? status)}
                />
              ) : null}
              <Select
                key="status"
                label={t.status}
                value={status}
                options={choices.map(one => ({ value: one, label: one }))}
                onSelect={value => (value !== status ? setStatus($, id, value) : undefined)}
              />
              {around.next ? (
                <Button key="status-next" hotkey="l" label={`${around.next} ▶`} onPress={() => setStatus($, id, around.next ?? status)} />
              ) : null}
            </Box>
          ) : (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              {choices.map((one, i) => (
                <Button key={`status-${i}`} label={one} variant={one === status ? 'primary' : 'secondary'} onPress={() => (one !== status ? setStatus($, id, one) : undefined)} />
              ))}
            </Box>
          )}
          {!Select && (around.previous || around.next) ? (
            <Box flexDirection="row" gap={1}>
              {around.previous ? (
                <Button
                  key="status-prev"
                  hotkey="h"
                  label={`◀ ${around.previous}`}
                  onPress={() => setStatus($, id, around.previous ?? status)}
                />
              ) : null}
              {around.next ? (
                <Button
                  key="status-next"
                  hotkey="l"
                  label={`${around.next} ▶`}
                  onPress={() => setStatus($, id, around.next ?? status)}
                />
              ) : null}
            </Box>
          ) : null}
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {Select ? (
              <Select
                key="priority"
                label={t.priority}
                value={current ?? ''}
                options={priorityOptions}
                onSelect={value => setPriority($, id, value)}
              />
            ) : (
              <Box flexDirection="row" flexWrap="wrap" gap={1}>
                <Text>{t.priority}:</Text>
                {priorityOptions
                  .filter(option => option.value !== '')
                  .map((option, i) => (
                    <Button
                      key={`priority-${i}`}
                      label={option.label}
                      variant={option.value === current ? 'primary' : 'secondary'}
                      onPress={() => setPriority($, id, option.value)}
                    />
                  ))}
              </Box>
            )}
            {isHigh ? <Text color="error">! {t.highPriority}</Text> : null}
          </Box>
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Button key="work" variant="primary" label={t.work} onPress={() => work($, id)} />
            <Button key="edit-with-claude" label={t.editWithClaude} onPress={() => editWithClaude($, id)} />
          </Box>
          {footer}
          {!task ? <Text dimColor>{t.loadingDetails}</Text> : null}
          {task ? section(t.description, task.description, id, 'description', now) : null}
          {criteria}
          {task ? section(t.plan, task.implementationPlan, id, 'plan', now) : null}
          {task && Input && !isMultiline ? <Markdown text={t.editorHint} /> : null}
        </Box>
      )
    }

    const all = await read($, tasks)
    // The "only mine" view: hides the tasks of issues assigned to others.
    const me = synced.settings ? synced.data.me : undefined
    const isMineView = synced.settings?.view === 'mine' && me !== undefined
    const others = isMineView ? othersTasks(synced.data.links, synced.data.meta, me) : new Set<string>()
    const list = all.filter(task => !others.has(task.id))
    const hiddenCount = all.length - list.length
    const unfolded = await read($, openGroups)
    const groups = groupTasks(list, order, doneLimit, closed, kept.colors)
    const creating = await read($, isCreating)
    const hasBoard = list.length > 0 && Client !== undefined && !(await read($, isBoardFailed))
    return (
      <Box flexDirection="column" gap={1}>
        {Input && creating ? (
          <Box flexDirection="row" gap={1}>
            <Input
              key="new-task"
              autoFocus
              placeholder={t.newTaskPlaceholder}
              submitLabel={t.create}
              onSubmit={value => create($, value)}
            />
            <Button key="new-task-cancel" label={t.cancel} onPress={() => update($, isCreating, () => false)} />
          </Box>
        ) : null}
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {Input && !creating ? (
            <Button key="new-task-open" label={t.newTask} onPress={() => update($, isCreating, () => true)} />
          ) : null}
          <Button key="statuses-open" label={t.manageStatuses} onPress={() => openStatuses($)} />
          <Button key="sync-open" label={t.integration} onPress={() => openSync($)} />
        </Box>
        {synced.settings ? (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            <Text dimColor color={synced.data.conflicts.length > 0 || synced.data.lastError ? 'warning' : undefined}>
              {t.syncLine(
                synced.settings.provider === 'csv' ? 'CSV' : synced.settings.provider === 'jira' ? 'Jira' : 'Redmine',
                synced.settings.mode === 'both' ? t.bothShort : t.readOnlyShort,
                syncTime,
                synced.data.conflicts.length,
              )}
            </Text>
            <Button
              key="sync-now-board"
              plain
              dimColor
              label={synced.isSyncing ? t.syncing : t.syncNow}
              onPress={() => runSync($)}
            />
            {me !== undefined ? (
              <Button
                key="sync-view"
                plain
                dimColor
                label={isMineView ? t.viewMine(hiddenCount) : t.viewAll}
                onPress={() => setSyncSettings($, { view: isMineView ? 'all' : 'mine' })}
              />
            ) : null}
          </Box>
        ) : null}
        {footer}
        {list.length === 0 ? <Text dimColor>{hiddenCount > 0 ? t.allHidden : t.noTasks}</Text> : null}
        {hasBoard && Client ? (
          <Client key="board" module="./board.tsx" width="100%" props={board(groups, e.props.bodyColumns, t)} />
        ) : null}
        {hasBoard
          ? null
          : groups.map(group => {
              const rows = group.tasks.map(task => (
                <Button key={`task:${task.id}`} plain onPress={() => select($, task.id)}>
                  {isHighPriority(task.priority) ? <Text color="error">! </Text> : ''}
                  {task.id} {task.title}
                  {task.acceptanceCriteriaCount > 0 ? (
                    <Text dimColor>
                      {' '}
                      {task.acceptanceCriteriaCompleted}/{task.acceptanceCriteriaCount}
                    </Text>
                  ) : (
                    ''
                  )}
                </Button>
              ))
              if (group.isFinal || group.isClosed) {
                const isOpen = unfolded.includes(group.status)
                const toggle = () =>
                  update($, openGroups, now =>
                    now.includes(group.status) ? now.filter(one => one !== group.status) : [...now, group.status],
                  )
                return (
                  <Box key={`group:${group.status}`} flexDirection="column">
                    <Button key={`toggle:${group.status}`} plain dimColor={group.isClosed} onPress={toggle}>
                      {isOpen ? '▾' : '▸'} <Text color={group.color}>{group.status}</Text>{' '}
                      <Text dimColor>({group.total})</Text>
                    </Button>
                    {isOpen ? rows : null}
                    {isOpen && group.total > group.tasks.length ? (
                      <Text dimColor>{t.mostRecent(group.tasks.length, group.total)}</Text>
                    ) : null}
                  </Box>
                )
              }
              return (
                <Box key={`group:${group.status}`} flexDirection="column">
                  <Text bold color={group.color}>
                    {group.status} <Text dimColor>({group.total})</Text>
                  </Text>
                  {rows}
                </Box>
              )
            })}
      </Box>
    )
  })
}

/** The board's props: every status shown, its colour and its cards. */
function board(groups: ReturnType<typeof groupTasks>, width: number, t: Strings): BoardProps {
  return {
    columns: groups.map(group => ({
      status: group.status,
      color: group.color,
      total: group.total,
      isClosed: group.isClosed,
      cards: group.tasks.map(task => ({
        id: task.id,
        title: task.title,
        isHigh: isHighPriority(task.priority),
        criteria:
          task.acceptanceCriteriaCount > 0
            ? `${task.acceptanceCriteriaCompleted}/${task.acceptanceCriteriaCount}`
            : null,
      })),
    })),
    width,
    hint: t.boardHint,
  }
}

/** A sync's time as the person reads it: hours and minutes, in the pane's language. */
function clockTime(iso: string, lang: string): string {
  try {
    return new Date(iso).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso.slice(11, 16)
  }
}

function safeParse(stdout: string): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}
