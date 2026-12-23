// A project the real backlog CLI (the devDependency, or BACKLOG_BIN) makes,
// reads and edits, while the built command works in it with its own store: each
// must take the other's files. With ENGINE=cli the command runs that CLI too. All data here is made up.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const COMMAND = path.resolve(here, '../../dist/backlog-sync.mjs')
export const BACKLOG = process.env.BACKLOG_BIN ?? path.resolve(here, '../node_modules/backlog.md/cli.js')

export const ENGINE = process.env.ENGINE === 'cli' ? ['--backlog', BACKLOG] : []

export function project(t, { isBare = false } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'backlog-sync-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = path.join(folder, 'demo')
  const home = path.join(folder, 'home')
  mkdirSync(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  const backlog = (...argv) => execFileSync(process.execPath, [BACKLOG, ...argv], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (!isBare) backlog('init', 'Demo', '--defaults')
  const tasks = () => JSON.parse(backlog('task', 'list', '--json')).tasks
  const env = { ...process.env, BACKLOG_SYNC_HOME: home, REDMINE_API_KEY: '' }
  return {
    root,
    home,
    env,
    backlog,
    tasks,
    task: ref => tasks().find(one => one.references.some(each => each === ref || each.endsWith(ref))),
    view: id => JSON.parse(backlog('task', 'view', id, '--json')).task,
    write: (name, content) => writeFileSync(path.join(root, name), content),
    kept: () => JSON.parse(readFileSync(path.join(home, readdirSync(home)[0]), 'utf8')),
    sync: (argv, extra = {}, cwd = root) =>
      new Promise(done => {
        const child = spawn(process.execPath, [COMMAND, ...ENGINE, '--lang', 'es', ...argv], {
          cwd,
          env: { ...env, ...extra },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let out = ''
        child.stdout.on('data', text => (out += text))
        child.stderr.on('data', text => (out += text))
        child.on('close', code => done({ code, out }))
      }),
  }
}

/** Runs the command in a real terminal; each answer waits for its question. Linux only. */
export function inTerminal(p, argv, answers, extra = {}) {
  const line = [process.execPath, COMMAND, ...ENGINE, '--lang', 'es', ...argv].map(one => `'${one}'`).join(' ')
  const child = spawn('script', ['-qec', line, '/dev/null'], { cwd: p.root, env: { ...p.env, ...extra } })
  const left = [...answers]
  let out = ''
  let from = 0
  child.stdout.on('data', text => {
    out += text
    for (let at; left.length > 0 && (at = out.indexOf(left[0][0], from)) >= 0; ) {
      from = at + left[0][0].length
      child.stdin.write(left.shift()[1])
    }
  })
  // A question that never came would leave it waiting.
  const timer = setTimeout(() => child.kill(), 30_000)
  return new Promise(done =>
    child.on('close', code => {
      clearTimeout(timer)
      done({ code, out, left })
    }),
  )
}

/** A Redmine in memory: enough of its API, and every write it got. */
export async function redmine(t, issues) {
  const writes = []
  const seen = []
  const statuses = [
    { id: 1, name: 'Nueva', is_closed: false },
    { id: 2, name: 'En curso', is_closed: false },
    { id: 5, name: 'Cerrada', is_closed: true },
  ]
  const priorities = [{ id: 4, name: 'Normal', is_default: true }]
  const world = { issues, writes, seen, frozen: false, key: 'clave-de-prueba' }
  const full = one => ({ priority: { id: 4 }, tracker: { name: 'Tarea' }, description: '', ...one, status: { id: one.status } })
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', text => (body += text))
    request.on('end', () => {
      const url = new URL(request.url, 'http://x')
      seen.push(request.headers['x-redmine-api-key'])
      const send = (code, value) => response.writeHead(code, { 'content-type': 'application/json' }).end(value ? JSON.stringify(value) : '')
      if (request.headers['x-redmine-api-key'] !== world.key) return send(401)
      const id = Number(/^\/issues\/(\d+)\.json$/.exec(url.pathname)?.[1])
      if (request.method === 'PUT') {
        const change = JSON.parse(body).issue
        writes.push({ id, ...change })
        const { status_id, ...rest } = change
        Object.assign(world.issues.find(one => one.id === id), rest, status_id && !world.frozen ? { status: status_id } : {})
        return send(204)
      }
      if (request.method === 'POST') {
        const { status_id, subject, description = '' } = JSON.parse(body).issue
        writes.push({ created: subject })
        const made = { id: 900 + writes.length, subject, description, status: status_id }
        world.issues.push(made)
        return send(201, { issue: full(made) })
      }
      if (id) return send(200, { issue: full(world.issues.find(one => one.id === id)) })
      if (url.pathname === '/users/current.json') return send(200, { user: { id: 7 } })
      if (url.pathname === '/projects.json') {
        const list = [{ identifier: 'otro', name: 'Otro' }, { identifier: 'demo', name: 'Aplicación de prueba' }]
        return send(200, { projects: list, total_count: list.length })
      }
      if (url.pathname === '/projects/demo.json') return send(200, { project: { id: 1 } })
      if (url.pathname === '/issue_statuses.json') return send(200, { issue_statuses: statuses })
      if (url.pathname === '/enumerations/issue_priorities.json') return send(200, { issue_priorities: priorities })
      if (url.pathname === '/issues.json') {
        const offset = Number(url.searchParams.get('offset'))
        return send(200, { issues: world.issues.slice(offset, offset + 100).map(full), total_count: world.issues.length })
      }
      send(404)
    })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  world.url = `http://127.0.0.1:${server.address().port}`
  return world
}
