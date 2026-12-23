// The tasks, as Markdown files in the project, with no other program: one
// file each in backlog/tasks, in the format Backlog.md uses, so either can
// open what the other wrote. Only what changes is rewritten: any other field
// or section of a file is left as it was. Nothing is ever deleted;
// archiving moves the file to backlog/archive/tasks.
//
// `engine` answers the same command lines as the backlog CLI (hooks/cli.ts
// builds them), so the sync runs the same on either.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { DEFAULT_STATUSES } from '../hooks/cli'
import type { Run } from './backlog'

export type Task = {
  id: string
  title: string
  status: string
  priority: string | null
  labels: string[]
  parentTaskId: string | null
  references: string[]
  createdAt: string | null
  updatedAt: string | null
  description: string | null
  ordinal: number
  archived: boolean
  file: string
}

export type Edit = {
  title?: string
  status?: string
  priority?: string
  description?: string
  addLabels?: string[]
  removeLabels?: string[]
  addRefs?: string[]
}

export type Refusal =
  | { kind: 'status' | 'priority'; value: string; list: string[] }
  | { kind: 'task'; value: string }
  | { kind: 'archived'; value: string }
  | { kind: 'title' }
  | { kind: 'file'; value: string }

/** Something asked for that cannot be done; `reason` says what, to be told in the person's language. */
export class Refused extends Error {
  constructor(readonly reason: Refusal) {
    super(reason.kind === 'task' ? `Task ${reason.value} not found.` : `${reason.kind}: ${'value' in reason ? reason.value : ''}`)
  }
}

// ---- The YAML these files use: top-level keys holding a text or a list.

type Block = { key: string; lines: string[] }

/** The top-level keys, each with its lines as written. */
function blocksOf(yaml: string): Block[] {
  const blocks: Block[] = []
  for (const line of yaml.split('\n')) {
    const key = /^([\w-]+):(?:\s|$)/.exec(line)?.[1]
    if (key) blocks.push({ key, lines: [line] })
    else if (blocks.length > 0) blocks[blocks.length - 1]?.lines.push(line)
    else blocks.push({ key: '', lines: [line] })
  }
  return blocks
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', e: '\x1b' }

/** One scalar: plain, quoted either way; null when empty. */
function scalar(raw: string): string | null {
  const text = raw.trim()
  if (text.startsWith("'")) return text.slice(1, text.lastIndexOf("'")).replace(/''/g, "'")
  if (text.startsWith('"')) {
    return text
      .slice(1, text.lastIndexOf('"'))
      .replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|(.))/gi, (_, x, u, long, one) =>
        one === undefined ? String.fromCodePoint(parseInt(x ?? u ?? long, 16)) : (ESCAPES[one] ?? one),
      )
  }
  const plain = text.replace(/\s+#.*$/, '')
  return plain === '' || plain === 'null' || plain === '~' ? null : plain
}

/** Lines of one value folded as YAML does: a line break is a space, an empty line a break. */
const folded = (lines: string[]) =>
  lines
    .map(line => line.trim())
    .join('\n')
    .replace(/\n+/g, breaks => (breaks.length === 1 ? ' ' : '\n'.repeat(breaks.length - 1)))

function value(lines: string[]): string | null {
  const [first = '', ...rest] = lines
  const block = /^([>|])[+-]?\s*$/.exec(first.trim())
  if (!block) return scalar(folded(lines).trim())
  if (block[1] === '>') return folded(rest).trim()
  const indent = Math.min(...rest.filter(line => line.trim()).map(line => line.length - line.trimStart().length))
  return rest.map(line => line.slice(indent)).join('\n').trimEnd()
}

const inline = (block: Block) => [(block.lines[0] ?? '').slice(block.key.length + 1), ...block.lines.slice(1)]

const textOf = (blocks: Block[], key: string): string | null => {
  const block = blocks.find(one => one.key === key)
  return block ? value(inline(block)) : null
}

function listOf(blocks: Block[], key: string): string[] {
  const block = blocks.find(one => one.key === key)
  if (!block) return []
  const [first = '', ...rest] = inline(block)
  const flow = [first, ...rest].join(' ').trim()
  if (flow.startsWith('[')) {
    const inside = flow.slice(1, flow.lastIndexOf(']'))
    return (inside.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,\s][^,]*/g) ?? []).map(scalar).filter(one => one !== null)
  }
  const items: string[][] = []
  for (const line of rest) {
    const item = /^\s*- ?(.*)$/.exec(line)
    if (item) items.push([item[1] ?? ''])
    else if (line.trim()) items[items.length - 1]?.push(line)
  }
  if (items.length === 0 && first.trim()) return (value([first]) ?? '').split(',').map(one => one.trim()).filter(Boolean)
  return items.map(value).filter(one => one !== null)
}

/** A text any YAML reader takes back the same: plain when it is plainly safe, else quoted. */
function written(text: string): string {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return JSON.stringify(text).replace(/[\u007f-\u009f\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const isPlain = /^[\p{L}(¿¡][\p{L}\p{N} _./()¿?¡!,;+-]*$/u.test(text) && !text.endsWith(' ') && !/^(true|false|null|yes|no|on|off|y|n|nan|inf)$/i.test(text)
  return isPlain ? text : `'${text.replace(/'/g, "''")}'`
}

function put(blocks: Block[], key: string, next: string | string[], before = 'ordinal') {
  const lines = Array.isArray(next)
    ? next.length === 0
      ? [`${key}: []`]
      : [`${key}:`, ...next.map(one => `  - ${written(one)}`)]
    : [`${key}: ${written(next)}`]
  const at = blocks.findIndex(one => one.key === key)
  if (at >= 0) blocks[at] = { key, lines }
  else {
    const place = blocks.findIndex(one => one.key === before)
    blocks.splice(place < 0 ? blocks.length : place, 0, { key, lines })
  }
}

// ---- A task's file: the fields between two "---", then the Markdown.

type Doc = { blocks: Block[]; body: string; eol: string }

function readDoc(file: string): Doc | undefined {
  const raw = readFileSync(file, 'utf8').replace(/^\ufeff/, '')
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(raw.replace(/\r\n/g, '\n'))
  return match ? { blocks: blocksOf(match[1] ?? ''), body: match[2] ?? '', eol: raw.includes('\r\n') ? '\r\n' : '\n' } : undefined
}

function writeDoc(file: string, doc: Doc, isNew = false) {
  const text = `---\n${doc.blocks.flatMap(one => one.lines).join('\n')}\n---\n${doc.body}`.replace(/\n/g, doc.eol)
  if (isNew) return writeFileSync(file, text, { flag: 'wx' })
  // Whole or not at all, should the run be cut short.
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, text)
  renameSync(temp, file)
}

const BEGIN = '<!-- SECTION:DESCRIPTION:BEGIN -->'
const END = '<!-- SECTION:DESCRIPTION:END -->'

/** Where the description stands in the body, with its heading; its text apart. */
function descriptionIn(body: string): { start: number; end: number; text: string } | undefined {
  const marked = /(?:^|\n)## Description[ \t]*\n\s*<!-- SECTION:DESCRIPTION:BEGIN -->\n?([\s\S]*?)\n?<!-- SECTION:DESCRIPTION:END -->/.exec(body)
  const match = marked ?? /(?:^|\n)## Description[ \t]*\n([\s\S]*?)(?=\n## |$)/.exec(body)
  if (!match) return undefined
  const start = match.index + (match[0].startsWith('\n') ? 1 : 0)
  return { start, end: match.index + match[0].length, text: (match[1] ?? '').trim() }
}

function withDescription(body: string, text: string): string {
  const clean = text.replace(/\r\n?/g, '\n').replaceAll(BEGIN, '').replaceAll(END, '').trim()
  const section = clean ? `## Description\n\n${BEGIN}\n${clean}\n${END}` : ''
  const now = descriptionIn(body)
  const before = now ? body.slice(0, now.start).trimEnd() : ''
  const after = (now ? body.slice(now.end) : body).trim()
  const parts = [before, section, after].filter(Boolean)
  return parts.length > 0 ? `\n${parts.join('\n\n')}\n` : '\n'
}

/** Backlog.md's dates: "2026-01-02T10:20:30Z", or the older "2026-01-02 10:20". */
function dateOf(text: string | null): string | null {
  if (!text) return null
  const old = /^(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d))?$/.exec(text)
  return old ? `${old[1]}T${old[2] ?? '00:00'}:00Z` : text
}

const now = () => `${new Date().toISOString().slice(0, 19)}Z`
const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
const partsOf = (id: string) => (id.match(/\d+/g) ?? []).map(Number)

/** By number: TASK-2, TASK-2.1, TASK-10. */
export function byId(a: string, b: string): number {
  const [x, y] = [partsOf(a), partsOf(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1)
  return 0
}

export function openStore(config: string) {
  const settings = blocksOf(readFileSync(config, 'utf8').replace(/\r\n/g, '\n'))
  const own = textOf(settings, 'backlog_directory')
  const folder = /^backlog\.config\./.test(path.basename(config)) ? path.join(path.dirname(config), own ?? 'backlog') : path.dirname(config)
  const listed = listOf(settings, 'statuses')
  const statuses = listed.length > 0 ? listed : DEFAULT_STATUSES
  const levels = listOf(settings, 'priorities')
  const priorities = levels.length > 0 ? levels : ['High', 'Medium', 'Low']
  const prefix = textOf(settings, 'task_prefix') ?? 'task'
  const board = path.join(folder, 'tasks')
  const archive = path.join(folder, 'archive', 'tasks')
  const completed = path.join(folder, 'completed')
  const files = (at: string) => (existsSync(at) ? readdirSync(at).filter(name => name.endsWith('.md')).map(name => path.join(at, name)) : [])

  /** Files that are not a task (or are broken): told once, never touched. */
  const unread = new Set<string>()

  function read(file: string, archived: boolean): Task | undefined {
    const doc = readDoc(file)
    const id = doc && textOf(doc.blocks, 'id')
    if (!doc || !id) {
      unread.add(path.basename(file))
      return undefined
    }
    const { blocks } = doc
    return {
      id,
      title: textOf(blocks, 'title') ?? '',
      status: textOf(blocks, 'status') ?? statuses[0] ?? '',
      priority: textOf(blocks, 'priority'),
      labels: listOf(blocks, 'labels'),
      parentTaskId: textOf(blocks, 'parent_task_id'),
      references: listOf(blocks, 'references'),
      createdAt: dateOf(textOf(blocks, 'created_date')),
      updatedAt: dateOf(textOf(blocks, 'updated_date')),
      description: descriptionIn(doc.body)?.text || null,
      ordinal: Number(textOf(blocks, 'ordinal') ?? Infinity),
      archived,
      file,
    }
  }

  const list = () =>
    files(board)
      .flatMap(file => read(file, false) ?? [])
      .sort((a, b) => byId(a.id, b.id))
  const away = () => [...files(archive), ...files(completed)].flatMap(file => read(file, true) ?? [])

  // Where each task's file is, so finding one does not read them all again.
  let known: Map<string, Task> | undefined
  const index = () => (known ??= new Map([...away(), ...list()].map(task => [task.id.toLowerCase(), task])))

  /** A task by its id, or by its number alone ("3", "3.1"), as its file is now. */
  function find(id: string): Task {
    const key = (/^\d/.test(id) ? `${prefix}-${id}` : id).toLowerCase()
    let task = index().get(key)
    if (!task || !existsSync(task.file)) {
      known = undefined
      task = index().get(key)
    }
    const fresh = task && read(task.file, task.archived)
    if (!fresh) throw new Refused({ kind: 'task', value: id })
    return fresh
  }

  const named = (kind: 'status' | 'priority', name: string) => {
    const from = kind === 'status' ? statuses : priorities
    const found = from.find(one => one.toLowerCase() === name.trim().toLowerCase())
    if (found === undefined) throw new Refused({ kind, value: name, list: from })
    return found
  }

  function create(input: { title: string; status?: string; priority?: string; description?: string; labels?: string[]; references?: string[]; parent?: string }): Task {
    const title = oneLine(input.title)
    if (!title) throw new Refused({ kind: 'title' })
    const status = named('status', input.status ?? textOf(settings, 'default_status') ?? statuses[0] ?? '')
    const priority = input.priority ? named('priority', input.priority).toLowerCase() : undefined
    const parent = input.parent ? find(input.parent) : undefined
    if (parent?.archived) throw new Refused({ kind: 'archived', value: parent.id })
    // The next number, archived and completed ones counted: an id is never used twice.
    known = undefined
    const all = [...index().values()]
    const above = parent ? partsOf(parent.id) : []
    const taken = all.map(one => partsOf(one.id)).filter(one => one.length > above.length && above.every((n, i) => one[i] === n))
    const id = `${parent ? `${parent.id}.` : `${prefix.toUpperCase()}-`}${Math.max(0, ...taken.map(one => one[above.length] ?? 0)) + 1}`
    const ordinal = Math.max(0, ...all.map(one => one.ordinal).filter(Number.isFinite)) + 1000
    const blocks: Block[] = [{ key: 'ordinal', lines: [`ordinal: ${ordinal}`] }]
    put(blocks, 'id', id)
    put(blocks, 'title', title)
    put(blocks, 'status', status)
    put(blocks, 'assignee', [])
    put(blocks, 'created_date', now())
    put(blocks, 'labels', input.labels ?? [])
    put(blocks, 'dependencies', [])
    if (input.references?.length) put(blocks, 'references', input.references)
    if (parent) put(blocks, 'parent_task_id', parent.id)
    if (priority) put(blocks, 'priority', priority)
    // What no file system takes, or Windows alone, stays out of the name.
    const name = title.replace(/[^\p{L}\p{N}_.]+/gu, '-').replace(/^[-.]+/, '').slice(0, 80).replace(/[-.]+$/, '')
    mkdirSync(board, { recursive: true })
    const file = path.join(board, `${id.toLowerCase()} - ${name || 'task'}.md`)
    writeDoc(file, { blocks, body: withDescription('', input.description ?? ''), eol: '\n' }, true)
    const made = read(file, false) as Task
    index().set(id.toLowerCase(), made)
    return made
  }

  function edit(id: string, change: Edit): Task {
    const task = find(id)
    if (task.archived) throw new Refused({ kind: 'archived', value: task.id })
    const doc = readDoc(task.file) as Doc
    const { blocks } = doc
    const before = JSON.stringify([blocks, doc.body])
    if (change.title !== undefined) {
      const title = oneLine(change.title)
      if (!title) throw new Refused({ kind: 'title' })
      if (title !== task.title) put(blocks, 'title', title)
    }
    if (change.status !== undefined) {
      const status = named('status', change.status)
      if (status !== task.status) put(blocks, 'status', status)
    }
    if (change.priority) {
      const priority = named('priority', change.priority).toLowerCase()
      if (priority !== task.priority) put(blocks, 'priority', priority)
    }
    if (change.addLabels || change.removeLabels) {
      const labels = [...new Set([...task.labels.filter(one => !change.removeLabels?.includes(one)), ...(change.addLabels ?? [])])]
      if (labels.join('\n') !== task.labels.join('\n')) put(blocks, 'labels', labels)
    }
    const refs = [...new Set([...task.references, ...(change.addRefs ?? [])])]
    if (refs.length !== task.references.length) put(blocks, 'references', refs)
    if (change.description !== undefined && change.description.trim() !== (task.description ?? '')) doc.body = withDescription(doc.body, change.description)
    if (JSON.stringify([blocks, doc.body]) === before) return task
    put(blocks, 'updated_date', now(), 'labels')
    writeDoc(task.file, doc)
    return find(task.id)
  }

  function archiveTask(id: string): Task {
    const task = find(id)
    if (task.archived) throw new Refused({ kind: 'archived', value: task.id })
    mkdirSync(archive, { recursive: true })
    const to = path.join(archive, path.basename(task.file))
    if (existsSync(to)) throw new Refused({ kind: 'file', value: to })
    renameSync(task.file, to)
    known = undefined
    return find(task.id)
  }

  return { statuses, priorities, unread, list, find, create, edit, archive: archiveTask }
}

export type Store = ReturnType<typeof openStore>

/** A new project's config, with no more than what Backlog.md needs to open it too. */
export function initProject(folder: string, statuses: string[]): string {
  const config = path.join(folder, 'backlog', 'config.yml')
  mkdirSync(path.join(folder, 'backlog', 'tasks'), { recursive: true })
  const quoted = (text: string) => JSON.stringify(text)
  writeFileSync(
    config,
    [
      `project_name: ${quoted(path.basename(folder) || 'project')}`,
      `default_status: ${quoted(statuses[0] ?? '')}`,
      `statuses: [${statuses.map(quoted).join(', ')}]`,
      'labels: []',
      'date_format: yyyy-mm-dd',
      'remote_operations: false',
      'auto_commit: false',
      'task_prefix: "task"',
      '',
    ].join('\n'),
    { flag: 'wx' },
  )
  return config
}

/** The store behind the backlog CLI's command lines: those hooks/cli.ts builds for the sync. */
export function engine(store: Store) {
  const answer = (argv: string[]): string => {
    const [area, verb, ...rest] = argv
    if (area === 'config') return (rest[0] === 'priorities' ? store.priorities : store.statuses).join(', ')
    if (verb === 'list') return JSON.stringify({ kind: 'task-list', tasks: store.list() })
    if (verb === 'view') return JSON.stringify({ kind: 'task-view', task: store.find(rest[0] ?? '') })
    const given = new Map<string, string[]>()
    const words: string[] = []
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i] as string
      if (word === '--') {
        words.push(...rest.slice(i + 1))
        break
      }
      if (word.startsWith('-')) given.set(word, [...(given.get(word) ?? []), rest[++i] ?? ''])
      else words.push(word)
    }
    const one = (...names: string[]) => names.map(name => given.get(name)?.[0]).find(value => value !== undefined)
    const [status, priority, description] = [one('-s', '--status'), one('--priority'), one('-d')]
    if (verb === 'create') {
      const made = store.create({ title: words[0] ?? '', status, priority, description, labels: given.get('-l'), references: given.get('--ref'), parent: one('-p') })
      return `Created task ${made.id}`
    }
    if (verb !== 'edit') throw new Error(`Unknown command: ${argv.join(' ')}`)
    store.edit(words[0] ?? '', {
      title: one('-t'),
      status,
      priority,
      description,
      addLabels: given.get('--add-label'),
      removeLabels: given.get('--remove-label'),
      addRefs: given.get('--add-ref'),
    })
    return ''
  }
  return async (argv: string[]): Promise<Run> => {
    try {
      return { ok: true, stdout: answer(argv), stderr: '' }
    } catch (error) {
      return { ok: false, stdout: '', stderr: (error as Error).message }
    }
  }
}
