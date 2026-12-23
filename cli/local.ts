// What the command puts inside the project, and keeping it out of Git: the
// tasks' folder and the file with the API key, in one block of .gitignore.

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { run } from './backlog'

export const KEY_FILE = '.backlog-sync.env'
const HEADER = '# backlog-sync'

/** The key saved in the project, or ''. */
export function savedKey(root: string): string {
  try {
    const line = /^[ \t]*(?:export[ \t]+)?REDMINE_API_KEY[ \t]*=[ \t]*(.*?)[ \t]*$/m.exec(readFileSync(path.join(root, KEY_FILE), 'utf8').replace(/\r/g, ''))
    return (line?.[1] ?? '').replace(/^(["'])(.*)\1$/, '$2')
  } catch {
    return ''
  }
}

const git = (root: string, ...argv: string[]) => run(['git', '-C', root, ...argv], 15_000)

/** Whether Git already follows something at this path: ignoring it would do nothing. */
const isTracked = async (root: string, name: string) => (await git(root, 'ls-files', '--', name)).stdout.trim() !== ''

/**
 * Adds what is missing to the block of .gitignore, under its own heading, and
 * leaves the rest of the file as it is. Answers the lines added. A tasks'
 * folder that is in Git already is shared on purpose, so it is left out.
 */
export async function ignore(root: string, config: string): Promise<string[]> {
  const folder = path.relative(root, path.dirname(config)).split(path.sep).join('/')
  const wanted = [...(folder && !(await isTracked(root, folder)) ? [`/${folder}/`] : []), `/${KEY_FILE}`]
  const file = path.join(root, '.gitignore')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/)
  // "backlog", "/backlog" and "backlog/" ignore it as well.
  const bare = (line: string) => line.trim().replace(/^\/|\/$/g, '')
  const missing = wanted.filter(one => !lines.some(line => bare(line) === bare(one)))
  if (missing.length === 0) return []
  const at = lines.findIndex(line => line.trim() === HEADER)
  if (at >= 0) {
    let end = at + 1
    while (end < lines.length && lines[end]?.trim()) end++
    lines.splice(end, 0, ...missing)
  } else lines.push(...(lines.length > 0 && lines[lines.length - 1]?.trim() ? [''] : []), HEADER, ...missing)
  writeFileSync(file, lines.join(eol) + eol)
  return missing
}

/** Saves the key, only when Git would not take the file. */
export async function saveKey(root: string, key: string): Promise<boolean> {
  const isRepository = (await git(root, 'rev-parse', '--is-inside-work-tree')).ok
  if (isRepository && ((await isTracked(root, KEY_FILE)) || !(await git(root, 'check-ignore', '-q', '--', KEY_FILE)).ok)) return false
  const file = path.join(root, KEY_FILE)
  writeFileSync(file, `REDMINE_API_KEY=${key}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
  return true
}
