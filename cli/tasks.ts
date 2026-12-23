// The commands on the tasks themselves: the board, and what one does with a
// task without Redmine.

import type { Store, Task } from './store'
import { Refused, byId } from './store'
import type { texts } from './strings'

type Texts = ReturnType<typeof texts>
export type TaskOptions = { title?: string; text?: string; parent?: string; status?: string; priority?: string; label?: string[]; 'remove-label'?: string[]; all?: boolean }

export const COMMANDS = ['board', 'show', 'new', 'edit', 'move', 'archive'] as const
export type Command = (typeof COMMANDS)[number]

/** The columns a text takes in a terminal, near enough: wide letters and emoji take two. */
const widthOf = (text: string) =>
  [...text].reduce((n, c) => n + (/\p{M}|\u200d|\ufe0f/u.test(c) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u.test(c) ? 2 : 1), 0)
const pad = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - widthOf(text)))

/** A text in lines of `width`, broken at spaces, `most` at the most. */
function wrap(text: string, width: number, most: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    let rest = word
    if (line && widthOf(`${line} ${rest}`) <= width) {
      line += ` ${rest}`
      continue
    }
    if (line) lines.push(line)
    while (widthOf(rest) > width) {
      let part = ''
      for (const c of rest) {
        if (widthOf(part + c) > width) break
        part += c
      }
      if (!part) break
      lines.push(part)
      rest = rest.slice(part.length)
    }
    line = rest
  }
  if (line) lines.push(line)
  if (lines.length <= most) return lines
  const last = [...(lines[most - 1] ?? '')]
  while (widthOf(last.join('')) >= width) last.pop()
  return [...lines.slice(0, most - 1), `${last.join('')}…`]
}

/** How many finished tasks the board shows, the last ones, unless asked for all. */
const DONE = 10

/** The board in columns, or one status under another where they do not fit. */
export function board(tasks: Task[], statuses: string[], width: number, t: Texts, isAll = false): string {
  // A task may be in a status the config no longer has: shown, not hidden.
  const all = [...new Set([...statuses, ...tasks.map(one => one.status)])]
  const groups = all.map(status => ({ status, tasks: tasks.filter(one => one.status === status).sort((a, b) => a.ordinal - b.ordinal || byId(a.id, b.id)) }))
  const final = groups.find(one => one.status === statuses.at(-1))
  const hidden = final && !isAll ? Math.max(0, final.tasks.length - DONE) : 0
  const total = new Map(groups.map(group => [group, group.tasks.length]))
  if (final && hidden > 0) final.tasks = final.tasks.slice(hidden)
  const more = (group: (typeof groups)[number]) => (group === final && hidden > 0 ? [t.more(hidden)] : [])
  const mark = (task: Task) => `${task.id}${task.priority ? ` · ${task.priority}` : ''}`
  const head = (group: (typeof groups)[number]) => `${group.status} (${total.get(group)})`
  const column = Math.min(44, Math.floor((width - 3 * (all.length - 1)) / all.length))
  if (column < 20) {
    return groups
      .map(group => [head(group), ...more(group).map(line => `  ${line}`), ...group.tasks.map(task => `  ${mark(task)}  ${task.title}`), ...(group.tasks.length === 0 ? [`  ${t.none}`] : [])].join('\n'))
      .join('\n\n')
  }
  const columns = groups.map(group => [
    ...wrap(head(group), column, 1),
    '─'.repeat(column),
    ...more(group).flatMap(line => [...wrap(line, column, 2), '']),
    ...group.tasks.flatMap(task => [
      ...wrap(mark(task), column, 1),
      ...wrap(task.title, column, 2),
      ...(task.labels.length > 0 ? wrap(`[${task.labels.join(', ')}]`, column, 1) : []),
      '',
    ]),
  ])
  const height = Math.max(...columns.map(one => one.length))
  return Array.from({ length: height }, (_, i) => columns.map(one => pad(one[i] ?? '', column)).join(' │ ').trimEnd())
    .join('\n')
    .replace(/[\s│]+$/, '')
}

function show(task: Task, all: Task[], t: Texts): string {
  const children = all.filter(one => one.parentTaskId === task.id)
  const lines: [string, string | null][] = [
    [t.fieldStatus, task.status + (task.archived ? ` (${t.isArchived})` : '')],
    [t.fieldPriority, task.priority],
    [t.fieldLabels, task.labels.join(', ')],
    [t.fieldParent, task.parentTaskId],
    [t.fieldChildren, children.map(one => `${one.id} ${one.title}`).join(' · ')],
    [t.fieldRefs, task.references.join(', ')],
    [t.fieldFile, task.file],
  ]
  return [`${task.id} ${task.title}`, ...lines.filter(([, text]) => text).map(([name, text]) => `  ${name}: ${text}`), ...(task.description ? ['', task.description] : [])].join('\n')
}

/** Runs one, and answers what to print. */
export function runCommand(command: Command, words: string[], options: TaskOptions, store: Store, width: number, t: Texts): string {
  const [first = '', ...rest] = words
  if (command === 'board') return board(store.list(), store.statuses, width, t, options.all)
  if (!first) throw new Refused(command === 'new' ? { kind: 'title' } : { kind: 'task', value: '' })
  if (command === 'show') return show(store.find(first), store.list(), t)
  if (command === 'new') {
    const { status, priority, text, label, parent } = options
    const made = store.create({ title: words.join(' '), status, priority, description: text, labels: label, parent })
    return `+ ${made.id} ${made.title} [${made.status}]`
  }
  if (command === 'archive') {
    const task = store.archive(first)
    return `${task.id} ${task.title}: ${t.isArchived}`
  }
  // `move 3 In Progress` needs no quotes.
  const status = command === 'move' ? rest.join(' ') : options.status
  const task = store.edit(first, {
    status,
    title: options.title,
    priority: options.priority,
    description: options.text,
    addLabels: options.label,
    removeLabels: options['remove-label'],
  })
  return `~ ${task.id} ${task.title} [${task.status}]`
}
