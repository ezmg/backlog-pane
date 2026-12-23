// backlog-sync: tasks in the project's files, and what the pane's "Sync now"
// does with them, from any terminal. It needs nothing but Node.

import { existsSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { version } from '../package.json'
import { DEFAULT_STATUSES, args, classify, configCandidates, errorLine, parsePriorities, parseStatuses } from '../hooks/cli'
import { detectLanguage, strings } from '../hooks/i18n'
import type { Language } from '../hooks/i18n'
import { normalizeUrl } from '../hooks/redmine'
import type { Conflict } from '../hooks/sync'
import type { SyncSettings } from '../types'
import { run, startsFor } from './backlog'
import { Problem, readApi, readCsv } from './source'
import { KEY_FILE, ignore, saveKey, savedKey } from './local'
import type { Maps } from './source'
import { askSetup, openPrompt } from './setup'
import { loadState, saveState, stateFile } from './state'
import type { State } from './state'
import { Refused, engine, initProject, openStore } from './store'
import { texts } from './strings'
import { listTasks, sync } from './sync'
import type { Backlog, Side } from './sync'
import { COMMANDS, runCommand } from './tasks'
import type { Command } from './tasks'

/** Text from outside, without the control codes a terminal would obey. */
const plain = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
const say = (text = ''): unknown => process.stdout.write(`${plain(text)}\n`)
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
  title: { type: 'string' },
  text: { type: 'string' },
  parent: { type: 'string' },
  label: { type: 'string', multiple: true },
  'remove-label': { type: 'string', multiple: true },
  all: { type: 'boolean' },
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
function rootOf(config: string): string {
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

async function ignoreAll(root: string, config: string, t: ReturnType<typeof texts>) {
  const added = await ignore(root, config)
  if (added.length > 0) say(t.ignored(added.join(' ')))
}

function runOne(command: Command, words: string[], options: Options, store: ReturnType<typeof openStore>, t: ReturnType<typeof texts>): number {
  if ((command === 'board' && words.length > 0) || (['show', 'edit', 'archive'].includes(command) && words.length > 1) || (command === 'move' && words.length === 1)) {
    throw new Problem(t.badWords(command))
  }
  try {
    say(runCommand(command, words, { ...options, status: options.status?.at(-1), priority: options.priority?.at(-1) }, store, process.stdout.columns ?? 100, t))
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    const { reason } = error
    throw new Problem(
      reason.kind === 'status' || reason.kind === 'priority'
        ? t.noSuchStatus(reason.value, reason.list.join(', '))
        : reason.kind === 'task'
          ? t.noTask(reason.value)
          : reason.kind === 'archived'
            ? t.archivedTask(reason.value)
            : reason.kind === 'file'
              ? t.fileThere(reason.value)
              : t.noTitle,
    )
  }
  if (store.unread.size > 0) complain(`! ${t.unread([...store.unread].join(', '))}`)
  return 0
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
  const first = positionals[0]
  const command = COMMANDS.find(one => one === first)
  if (!command && first !== 'init' && positionals.length > 1) throw new Problem(t.oneFile)
  const file = first
  if (file !== undefined && options.mode === 'both') throw new Problem(t.csvBoth)

  let config = configCandidates(process.cwd(), 64).find(one => existsSync(one))
  const isSetup = first === 'setup'
  if (isSetup) {
    if (positionals.length > 1) throw new Problem(t.badWords('setup'))
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Problem(t.needTerminal)
    say(t.setupIntro)
    say()
    if (!config) {
      const prompt = openPrompt(t, say)
      try {
        if (!(await prompt.yes(t.askHere(process.cwd())))) throw new Problem(t.setupLeft)
        const typed = (await prompt.line(`${t.askStatuses} [${DEFAULT_STATUSES.join(', ')}]: `)).split(',').map(one => one.trim()).filter(Boolean)
        config = initProject(process.cwd(), typed.length > 0 ? [...new Set(typed)] : DEFAULT_STATUSES)
      } finally {
        prompt.close()
      }
      say()
    }
  }
  if (first === 'init') {
    if (positionals.length > 1) throw new Problem(t.badWords('init'))
    say(config ? t.already(path.dirname(config)) : t.ready(path.dirname((config = initProject(process.cwd(), DEFAULT_STATUSES)))))
    await ignoreAll(rootOf(config), config, t)
    return 0
  }
  if (!config) throw new Problem(t.noProjectHere)
  const root = rootOf(config)
  const store = openStore(config)
  if (command) return runOne(command, positionals.slice(1), options, store, t)
  // Another program for the tasks, only when asked: the real backlog CLI.
  let backlog: Backlog = engine(store)
  if (options.backlog !== undefined) {
    const start = startsFor(options.backlog)
    if (!start || !(await run([...start, ...args.version()], 30_000)).ok) throw new Problem(t.noBacklog)
    backlog = argv => run([...start, ...argv])
  }
  const listed = await backlog(args.statuses())
  if (!listed.ok) throw new Problem(classify(listed.stderr) === 'not-initialized' ? t.noProjectHere : t.noList(errorLine(listed.stderr, '?')))
  const order = parseStatuses(listed.stdout)
  const levels = parsePriorities((await backlog(args.priorities())).stdout)

  const kept = stateFile(root)
  let state: State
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
  // The variable wins over the file: it is the one given for this terminal.
  const envKey = (process.env.REDMINE_API_KEY ?? '').trim()
  const fileKey = savedKey(root)
  const key = envKey || fileKey
  const isDryRun = options['dry-run'] === true

  if (isSetup) {
    await ignoreAll(root, config, t)
    say()
    const prompt = openPrompt(t, say)
    let answers: Awaited<ReturnType<typeof askSetup>>
    let isPreview = false
    let isKept = false
    try {
      answers = await askSetup(prompt, state.settings, { key, from: envKey ? 'REDMINE_API_KEY' : KEY_FILE }, order, levels, t, shared, say)
      state.settings = answers.settings
      saveState(kept, root, state)
      say()
      say(t.setupSaved(kept))
      if (answers.key !== undefined) {
        isKept = answers.key === fileKey
        if (!isKept && (await prompt.yes(t.askSaveKey(KEY_FILE)))) {
          isKept = await saveKey(root, answers.key)
          say(isKept ? t.keySaved(KEY_FILE) : `! ${t.keyNotSaved(KEY_FILE)}`)
        }
      }
      isPreview = answers.key !== undefined && (await prompt.yes(t.askPreview))
    } finally {
      prompt.close()
    }
    if (answers.key === undefined) return say(t.nextCsv), 0
    const next = isKept || envKey ? t.nextApi : `${process.platform === 'win32' ? t.nextKeyWindows : t.nextKey}\n${t.nextApi}`
    if (isPreview) {
      say()
      // On a copy: the preview works the links out without keeping them.
      await syncNow({ state: structuredClone(state), key: answers.key, isDryRun: true })
      const again = openPrompt(t, say)
      let isGo: boolean
      try {
        say()
        isGo = await again.yes(t.askGo)
      } finally {
        again.close()
      }
      if (isGo) {
        say()
        const code = await syncNow({ state, key: answers.key, isDryRun: false })
        say()
        say(next)
        return code
      }
    }
    say()
    say(next)
    return 0
  }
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
      REDMINE_API_KEY: key ? `${t.keySet} (${envKey ? t.inVariable : KEY_FILE})` : t.keyMissing,
    }))
      say(`  ${name}: ${value || '-'}`)
    for (const line of mappingLines({ status: statusMap, priority: priorityMap }, t)) say(`  ${line}`)
    say(`${t.keptIn}: ${kept}`)
    return 0
  }

  return syncNow({ file, state, key, isDryRun })

  async function syncNow({ file, state, key, isDryRun }: { file?: string; state: State; key: string; isDryRun: boolean }): Promise<number> {
    const source =
      file !== undefined
        ? readCsv(file, state.settings, order, levels, shared)
        : await readApi(state.settings, key, order, levels, t, shared)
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
      say(`  ${`${t.yourTask}:`.padEnd(12)} ${excerpt(conflict.local, conflict.remote, shared.empty)}`)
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
        const values = one.field === 'description' ? '' : `: Redmine «${one.remote ?? ''}» · ${t.yourTask} «${one.local ?? ''}»`
        say(`  #${one.key} (${one.taskId}) ${shared.fieldNames[one.field]}${values}`)
      }
      if (!terminal) say(`  ${t.pendingHint}`)
    }
    if (result.differs.length > 0) {
      say()
      say(t.differs)
      for (const line of result.differs) say(`  ${line}`)
    }
    if (store.unread.size > 0) result.warnings.push(t.unread([...store.unread].join(', ')))
    say()
    for (const line of result.warnings) complain(`! ${line}`)
    say(t.done({ read: source.items.length, ...result, conflicts: result.conflicts.length }))
    if (isDryRun) say(t.dryRun)
    return result.isPartial ? 1 : 0
  }
}

main()
  .catch(error => {
    complain(error instanceof Problem ? error.message : String((error as Error)?.stack ?? error))
    return 1
  })
  .then(code => {
    process.exitCode = code
  })
