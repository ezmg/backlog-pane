// The first-time setup: asks, checks each answer against Redmine as it goes,
// and hands back the settings and the API key. Nothing about Redmine is kept
// unless it gets to the end.

import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

import type { Strings } from '../hooks/i18n'
import { normalizeUrl, urls } from '../hooks/redmine'
import type { SyncSettings } from '../types'
import { Problem, connect, readLists } from './source'
import type { texts } from './strings'

type Texts = ReturnType<typeof texts>
type Say = (line?: string) => void

/** Questions in the terminal. Closing it (Ctrl+C, Ctrl+D) ends the setup. */
export function openPrompt(t: Texts, say: Say) {
  let isMuted = false
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!isMuted) process.stdout.write(chunk)
      done()
    },
  })
  const reader = createInterface({ input: process.stdin, output, terminal: true })
  const closed = new Promise<null>(done => reader.once('close', () => done(null)))
  async function line(question: string): Promise<string> {
    const answer = await Promise.race([reader.question(question), closed])
    if (answer === null) {
      process.stdout.write('\n')
      throw new Problem(t.setupLeft)
    }
    return answer.trim()
  }
  async function yes(question: string): Promise<boolean> {
    for (;;) {
      const answer = (await line(`${question} ${t.yesNo} `)).toLowerCase()
      if (!answer || /^(s|si|sí|y|yes)$/.test(answer)) return true
      if (/^(n|no)$/.test(answer)) return false
    }
  }
  /** One of a numbered list; Enter takes `preset`, counted from 1. */
  async function pick(question: string, choices: string[], preset: number): Promise<number> {
    say(question)
    choices.forEach((one, i) => say(`  ${i + 1}) ${one}`))
    for (;;) {
      const answer = await line(`${t.number} [${preset}]: `)
      const n = answer === '' ? preset : Number(answer)
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return n - 1
    }
  }
  /** Typed or pasted without being shown. */
  async function secret(question: string): Promise<string> {
    process.stdout.write(question)
    isMuted = true
    try {
      return await line('')
    } finally {
      isMuted = false
      process.stdout.write('\n')
    }
  }
  return { line, yes, pick, secret, close: () => reader.close() }
}

export type Prompt = ReturnType<typeof openPrompt>

type Project = { identifier: string; name: string }

async function projectsOf(api: ReturnType<typeof connect>, base: string): Promise<Project[]> {
  const found = new Map<string, Project>()
  for (let offset = 0; ; offset += 100) {
    const page = JSON.parse(await api.call('GET', `${base}/projects.json?limit=100&offset=${offset}`)) as { projects?: unknown; total_count?: unknown }
    const list = Array.isArray(page.projects) ? page.projects : []
    for (const one of list) if (typeof one?.identifier === 'string') found.set(one.identifier, { identifier: one.identifier, name: String(one.name ?? '') })
    if (list.length === 0 || offset + 100 >= Number(page.total_count ?? 0)) return [...found.values()]
  }
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

async function pickProject(prompt: Prompt, projects: Project[], preset: string, t: Texts, say: Say): Promise<string> {
  const MOST = 20
  let shown = projects
  for (;;) {
    say(t.whichProject)
    shown.slice(0, MOST).forEach((one, i) => say(`  ${i + 1}) ${one.name} (${one.identifier})`))
    if (shown.length > MOST) say(`  ${t.moreProjects(shown.length - MOST)}`)
    const known = projects.find(one => one.identifier === preset)
    const answer = await prompt.line(`${t.numberOrSearch}${known ? ` [${known.identifier}]` : ''}: `)
    if (!answer && known) return known.identifier
    const exact = projects.find(one => one.identifier === answer)
    if (exact) return exact.identifier
    const at = /^\d+$/.test(answer) ? shown.slice(0, MOST)[Number(answer) - 1] : undefined
    if (at) return at.identifier
    const found = projects.filter(one => fold(`${one.name} ${one.identifier}`).includes(fold(answer)))
    if (found.length === 0) say(t.noneFound(answer))
    shown = found.length > 0 ? found : projects
  }
}

/** Asks everything; the key comes back apart from the settings. No key: they chose the CSV. */
export async function askSetup(
  prompt: Prompt,
  settings: SyncSettings,
  given: { key: string; from: string },
  order: string[],
  levels: string[],
  t: Texts,
  shared: Strings,
  say: Say,
): Promise<{ settings: SyncSettings; key?: string }> {
  const next: SyncSettings = { ...settings, statusMap: { ...settings.statusMap }, priorityMap: { ...settings.priorityMap } }
  const isCsv = (await prompt.pick(t.whichSource, [t.sourceApi, t.sourceCsv], 1)) === 1
  let preset = next.project
  for (;;) {
    say()
    const answer = await prompt.line(`${isCsv ? t.askUrlCsv : t.askUrl}${next.url ? ` [${next.url}]` : ''}: `)
    if (!answer && (next.url || isCsv)) break
    // The address of a project's page, as copied from the browser, says both.
    const page = /^(.*?)\/projects\/([^/?#]+)/.exec(answer)
    const url = normalizeUrl(page?.[1] ?? answer)
    if (!url || new URL(url).username || new URL(url).password || /[?#]/.test(url)) {
      say(shared.badUrl)
      continue
    }
    next.url = url
    if (page?.[2]) preset = decodeURIComponent(page[2])
    break
  }
  if (isCsv) return { settings: next }

  if (next.url.startsWith('http://')) say(`! ${t.plainHttp}`)
  let key = given.key
  let projects: Project[] = []
  for (;;) {
    if (key) say(t.usingKey(given.from))
    else {
      say()
      say(t.whereKey)
      key = await prompt.secret(t.askKey)
    }
    try {
      if (!key) continue
      if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(t.badKey)
      const api = connect(next.url, '', key, t, shared)
      // This one always needs a good key; a public Redmine lists projects without.
      await api.call('GET', urls.currentUser(next.url))
      projects = await projectsOf(api, next.url)
      break
    } catch (error) {
      if (!(error instanceof Problem) && !(error instanceof SyntaxError)) throw error
      const isElsewhere = error instanceof SyntaxError || error.message === shared.noProject('')
      say(`! ${isElsewhere ? t.notRedmine(next.url) : error.message}`)
      if (error instanceof Problem && (error.message === t.wrongKey || error.message === t.badKey)) {
        key = ''
        continue
      }
      // The address, or the network: not something another key puts right.
      throw new Problem(t.setupLeft)
    }
  }
  say(t.keyWorks)
  if (projects.length === 0) throw new Problem(t.noProjects)

  say()
  next.project = await pickProject(prompt, projects, preset, t, say)
  say()
  next.onlyMine = (await prompt.pick(t.whichIssues, [t.issuesAll, t.issuesMine], next.onlyMine ? 2 : 1)) === 1
  say()
  next.textFormat = (await prompt.pick(t.whichFormat, [t.formatTextile, t.formatMarkdown], next.textFormat === 'markdown' ? 2 : 1)) === 1 ? 'markdown' : 'textile'

  const lists = await readLists(connect(next.url, next.project, key, t, shared), next.url, next, order, levels, shared)
  const maps = [
    { title: t.mapStatus, names: lists.statuses.map(one => one.name), map: lists.names.status, targets: order, canSkip: false },
    { title: t.mapPriority, names: lists.priorities.map(one => one.name), map: lists.names.priority, targets: levels, canSkip: true },
  ]
  for (const { title, names, map, targets, canSkip } of maps) {
    if (names.length === 0) continue
    for (;;) {
      say()
      say(`${title} (Redmine → ${t.yours}):`)
      names.forEach((name, i) => say(`  ${i + 1}) ${name} → ${map[name] || t.leftAlone}`))
      const answer = await prompt.line(t.changeOne)
      if (!answer) break
      const name = names[Number(answer) - 1]
      if (name === undefined) continue
      const choices = [...targets, ...(canSkip ? [t.leftAlone] : [])]
      const now = targets.findIndex(one => one === map[name])
      map[name] = targets[await prompt.pick(`${name} →`, choices, now >= 0 ? now + 1 : choices.length)] ?? ''
    }
  }
  next.statusMap = lists.names.status
  next.priorityMap = lists.names.priority
  return { settings: next, key }
}
