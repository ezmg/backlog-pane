// backlog-sync: what the pane's "Sync now" does, from any terminal.

import { existsSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { version } from '../package.json'
import { args, candidates, classify, configCandidates, errorLine, parsePriorities, parseStatuses } from '../hooks/cli'
import { detectLanguage, strings } from '../hooks/i18n'
import type { Language } from '../hooks/i18n'
import { normalizeUrl } from '../hooks/redmine'
import type { Conflict } from '../hooks/sync'
import type { SyncSettings } from '../types'
import { run, startsFor } from './backlog'
import { Problem, readApi, readCsv } from './source'
import type { Maps } from './source'
import { loadState, saveState, stateFile } from './state'
import { texts } from './strings'
import { listTasks, sync } from './sync'
import type { Backlog, Side } from './sync'

/** Text from outside, without the control codes a terminal would obey. */
const plain = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
const say = (text = '') => process.stdout.write(`${plain(text)}\n`)
const complain = (text: string) => process.stderr.write(`${plain(text)}\n`)

const OPTIONS = {
  url: { type: 'string' },
  project: { type: 'string' },
  mode: { type: 'string' },
  assigned: { type: 'string' },
  format: { type: 'string' },
  types: { type: 'string' },
  status: { type: 'string', multiple: true },
  priority: { type: 'string', multiple: true },
  'dry-run': { type: 'boolean' },
  config: { type: 'boolean' },
  backlog: { type: 'string' },
  lang: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const

type Options = ReturnType<typeof parse>['values']
const parse = () => parseArgs({ options: OPTIONS, allowPositionals: true })

function languageOf(option?: string): Language {
  const { LC_ALL, LC_MESSAGES, LANG } = process.env
  return detectLanguage({ option, lcAll: LC_ALL, lcMessages: LC_MESSAGES, lang: LANG, intl: Intl.DateTimeFormat().resolvedOptions().locale })
}

/** The project's folder: the one that holds Backlog.md's config, here or above. */
function findRoot(): string | undefined {
  const config = configCandidates(process.cwd(), 64).find(file => existsSync(file))
  if (!config) return undefined
  const folder = path.dirname(config)
  return /^\.?backlog$/.test(path.basename(folder)) && /^config\./.test(path.basename(config)) ? path.dirname(folder) : folder
}

/** The settings with this run's options over them. */
function change(settings: SyncSettings, options: Options, order: string[], levels: string[], t: ReturnType<typeof texts>): SyncSettings {
  const next: SyncSettings = { ...settings, statusMap: { ...settings.statusMap }, priorityMap: { ...settings.priorityMap } }
  const pick = <T>(name: 'mode' | 'assigned' | 'format' | 'types', values: Record<string, T>): T | undefined => {
    const value = options[name]
    if (value === undefined) return undefined
    if (!Object.hasOwn(values, value)) throw new Problem(t.badOption(`--${name}`, value))
    return values[value]
  }
  if (options.url !== undefined) {
    const url = normalizeUrl(options.url)
    // A user and password in the URL would be kept with it.
    if (options.url.trim() !== '' && (!url || new URL(url).username || new URL(url).password)) throw new Problem(t.badOption('--url', options.url))
    next.url = url ?? ''
  }
  if (options.project !== undefined) next.project = options.project.trim()
  next.mode = pick('mode', { read: 'read', both: 'both' } as const) ?? next.mode
  next.onlyMine = pick('assigned', { all: false, me: true }) ?? next.onlyMine
  next.textFormat = pick('format', { textile: 'textile', markdown: 'markdown' } as const) ?? next.textFormat
  next.structure = pick('types', { on: true, off: false }) ?? next.structure
  const setMap = (name: 'status' | 'priority', map: Record<string, string>, targets: string[]) => {
    for (const pair of options[name] ?? []) {
      const at = pair.lastIndexOf('=')
      const from = pair.slice(0, at).trim()
      const to = pair.slice(at + 1).trim()
      if (at < 0 || !from) throw new Problem(t.badOption(`--${name}`, pair))
      const target = targets.find(one => one.toLowerCase() === to.toLowerCase())
      if (target === undefined && !(name === 'priority' && to === '')) throw new Problem(t.noSuchStatus(to, targets.join(', ')))
      map[from] = target ?? ''
    }
  }
  setMap('status', next.statusMap, order)
  setMap('priority', next.priorityMap, levels)
  return next
}

function mappingLines(maps: Maps, t: ReturnType<typeof texts>): string[] {
  const line = (title: string, map: Record<string, string>) =>
    Object.keys(map).length === 0 ? [] : [`${title}: ${Object.entries(map).map(([from, to]) => `${from} → ${to || t.leftAlone}`).join(' · ')}`]
  return [...line(t.mapStatus, maps.status), ...line(t.mapPriority, maps.priority)]
}

/** The lines where two texts part, a few of each. */
function excerpt(text: string | null, other: string | null, empty: string): string {
  if (!text) return empty
  const mine = text.split('\n')
  const theirs = (other ?? '').split('\n')
  let start = 0
  while (start < mine.length - 1 && mine[start] === theirs[start]) start++
  const lines = mine.slice(start, start + 8)
  return [...(start > 0 ? ['…'] : []), ...lines, ...(start + 8 < mine.length ? ['…'] : [])].join('\n               ')
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse()
  } catch (error) {
    complain((error as Error).message)
    return 1
  }
  const { values: options, positionals } = parsed
  const language = languageOf(options.lang)
  const t = texts(language)
  const shared = strings(language)
  if (options.help || (positionals.length === 1 && positionals[0] === 'help')) return say(t.help), 0
  if (options.version) return say(version), 0

  if (options.lang !== undefined && !['en', 'es'].includes(options.lang)) throw new Problem(t.badOption('--lang', options.lang))
  if (positionals.length > 1) throw new Problem(t.oneFile)
  const file = positionals[0]
  if (file !== undefined && options.mode === 'both') throw new Problem(t.csvBoth)

  const root = findRoot()
  if (!root) throw new Problem(t.noProjectHere)
  const { OS, APPDATA, USERPROFILE } = process.env
  let start: string[] | undefined
  for (const one of startsFor(options.backlog, candidates({ os: OS, appData: APPDATA, userProfile: USERPROFILE }))) {
    if ((await run([...one, ...args.version()], 30_000)).ok) {
      start = one
      break
    }
  }
  if (!start) throw new Problem(t.noBacklog)
  const command = start
  const backlog: Backlog = argv => run([...command, ...argv])
  const listed = await backlog(args.statuses())
  if (!listed.ok) throw new Problem(classify(listed.stderr) === 'not-initialized' ? t.noProjectHere : t.noList(errorLine(listed.stderr, '?')))
  const order = parseStatuses(listed.stdout)
  const levels = parsePriorities((await backlog(args.priorities())).stdout)

  const kept = stateFile(root)
  let state: ReturnType<typeof loadState>
  try {
    state = loadState(kept)
  } catch (error) {
    throw new Problem(t.badState(kept, (error as Error).message))
  }
  const wasBoth = state.settings.mode === 'both'
  state.settings = change(state.settings, options, order, levels, t)
  if (state.settings.mode === 'both' && !wasBoth) {
    // Turning it on never uploads what was there already.
    const linked = new Set(Object.values(state.links).map(link => link.taskId))
    const own = (await listTasks(backlog, t)).filter(task => !linked.has(task.id)).map(task => task.id)
    state.settings.excluded = [...new Set([...state.settings.excluded, ...own])]
    say(t.bothOn(own.length))
  }
  const isDryRun = options['dry-run'] === true
  if (!isDryRun) saveState(kept, root, state)

  if (options.config) {
    const { url, project, mode, onlyMine, textFormat, structure, statusMap, priorityMap } = state.settings
    say(`${t.settings}:`)
    for (const [name, value] of Object.entries({
      url,
      project,
      mode,
      assigned: onlyMine ? 'me' : 'all',
      format: textFormat,
      types: structure === false ? 'off' : 'on',
      REDMINE_API_KEY: process.env.REDMINE_API_KEY ? t.keySet : t.keyMissing,
    }))
      say(`  ${name}: ${value || '-'}`)
    for (const line of mappingLines({ status: statusMap, priority: priorityMap }, t)) say(`  ${line}`)
    say(`${t.keptIn}: ${kept}`)
    return 0
  }

  const source =
    file !== undefined
      ? readCsv(file, state.settings, order, levels, shared)
      : await readApi(state.settings, (process.env.REDMINE_API_KEY ?? '').trim(), order, levels, t, shared)
  for (const pair of options.status ?? []) checkName(pair, source.statuses)
  for (const pair of options.priority ?? []) checkName(pair, source.priorities)
  function checkName(pair: string, list: { name: string }[]) {
    const name = pair.slice(0, pair.lastIndexOf('=')).trim()
    if (!list.some(one => one.name === name)) source.warnings.push(t.notInRedmine(name))
  }
  const fresh = mappingLines(source.fresh, t)
  if (fresh.length > 0) for (const line of [...fresh, t.mapHint, '']) say(line)
  state.settings.statusMap = source.names.status
  state.settings.priorityMap = source.names.priority

  const terminal = process.stdin.isTTY && process.stdout.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : undefined
  let isClosed = false
  const closed = new Promise<null>(done => {
    terminal?.once('close', () => {
      isClosed = true
      done(null)
    })
  })
  async function ask(conflict: Conflict, title: string): Promise<Side> {
    if (!terminal || isClosed) return null
    say()
    say(`${t.conflict(conflict.key, `${conflict.taskId} ${title}`, shared.fieldNames[conflict.field] ?? conflict.field)}`)
    say(`  Redmine:     ${excerpt(conflict.remote, conflict.local, shared.empty)}`)
    say(`  Backlog.md:  ${excerpt(conflict.local, conflict.remote, shared.empty)}`)
    for (;;) {
      const answer = (await Promise.race([terminal.question(t.ask), closed]))?.trim().toLowerCase()
      if (!answer) return null
      if (answer === t.remoteAnswer) return 'remote'
      if (answer === t.localAnswer) return 'local'
    }
  }

  let result: Awaited<ReturnType<typeof sync>>
  try {
    result = await sync({ source, state, backlog, isDryRun, t, shared, say, ask })
  } finally {
    terminal?.close()
    // Whatever went through is remembered, even when the rest did not.
    if (!isDryRun) saveState(kept, root, state)
  }

  if (result.conflicts.length > 0) {
    say()
    say(t.pending)
    for (const one of result.conflicts) {
      const values = one.field === 'description' ? '' : `: Redmine «${one.remote ?? ''}» · Backlog.md «${one.local ?? ''}»`
      say(`  #${one.key} (${one.taskId}) ${shared.fieldNames[one.field]}${values}`)
    }
    if (!terminal) say(`  ${t.pendingHint}`)
  }
  if (result.differs.length > 0) {
    say()
    say(t.differs)
    for (const line of result.differs) say(`  ${line}`)
  }
  say()
  for (const line of result.warnings) complain(`! ${line}`)
  say(t.done({ read: source.items.length, ...result, conflicts: result.conflicts.length }))
  if (isDryRun) say(t.dryRun)
  return result.isPartial ? 1 : 0
}

main()
  .catch(error => {
    complain(error instanceof Problem ? error.message : String((error as Error)?.stack ?? error))
    return 1
  })
  .then(code => {
    process.exitCode = code
  })
