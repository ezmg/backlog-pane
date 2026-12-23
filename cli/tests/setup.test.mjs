import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { inTerminal, project, redmine } from './helpers.mjs'

const LINUX = { skip: process.platform !== 'linux' }

test('the setup, from an empty folder to the tasks', LINUX, async t => {
  const p = project(t, { isBare: true })
  const server = await redmine(t, [
    { id: 1, subject: 'Uno', status: 1 },
    { id: 2, subject: 'Dos', status: 2, parent: { id: 1 } },
  ])
  p.write('.gitignore', '/build/')
  const { code, out, left } = await inTerminal(p, ['setup'], [
    ['[S/n] ', '\r'],
    ['separados por comas', 'Pendiente, En curso, Hecha\r'],
    ['Número [1]: ', '\r'],
    ['Dirección de tu Redmine', `${server.url}/projects/demo/issues?set_filter=1\r`],
    ['Pégala aquí', 'mala\r'],
    ['Pégala aquí', 'clave-de-prueba\r'],
    ['parte del nombre [demo]: ', 'nada\r'],
    ['parte del nombre [demo]: ', 'APLICACION\r'],
    ['parte del nombre [demo]: ', '1\r'],
    ['Número [1]: ', '\r'],
    ['Número [1]: ', '\r'],
    ['quieras cambiar: ', '1\r'],
    ['Número [1]: ', '2\r'],
    ['quieras cambiar: ', '\r'],
    ['quieras cambiar: ', '\r'],
    ['ignorado por Git) [S/n] ', '\r'],
    ['sin cambiar nada? [S/n] ', '\r'],
    ['¿Hacerlo ahora? [S/n] ', 's\r'],
  ])
  assert.deepEqual(left, [], out)
  assert.equal(code, 0, out)
  assert.match(out, /401/)
  assert.match(out, /Ningún proyecto tiene «nada»/)
  assert.match(out, /Simulación/)
  assert.doesNotMatch(out + JSON.stringify(p.kept()), /clave-de-prueba|mala/)
  const { url, project: name, mode } = p.kept().settings
  assert.deepEqual([url, name, mode], [server.url, 'demo', 'read'])
  const [one, two] = p.tasks()
  assert.deepEqual([one.title, one.status, two.title, two.parentTaskId], ['Uno', 'En curso', 'Dos', one.id])
  // The key was saved where Git does not look, and is enough from now on.
  assert.equal(readFileSync(path.join(p.root, '.gitignore'), 'utf8'), '/build/\n\n# backlog-sync\n/backlog/\n/.backlog-sync.env\n')
  assert.equal(statSync(path.join(p.root, '.backlog-sync.env')).mode & 0o777, 0o600)
  assert.equal(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: p.root, encoding: 'utf8' }), '?? .gitignore\n')
  assert.match((await p.sync(['--config'])).out, /REDMINE_API_KEY: puesta \(\.backlog-sync\.env\)/)
  const again = await p.sync([])
  assert.match(again.out, /0 tareas creadas · 0 actualizadas/)
  assert.deepEqual(server.writes, [])
})

test('the setup for a CSV, and leaving it halfway', LINUX, async t => {
  const p = project(t)
  const left = await inTerminal(p, ['setup'], [['Número [1]: ', '\r'], ['Dirección de tu Redmine', '\x03']])
  assert.equal(left.code, 1, left.out)
  assert.match(left.out, /sin terminar/)
  assert.ok(!existsSync(p.home) || p.kept().settings.url === '')
  const { code, out } = await inTerminal(p, ['setup'], [['Número [1]: ', '2\r'], ['Dirección de tu Redmine', 'https://redmine.example.com\r']])
  assert.equal(code, 0, out)
  assert.match(out, /backlog-sync issues\.csv/)
  assert.equal(p.kept().settings.url, 'https://redmine.example.com')
})

test('with no terminal the setup says so', async t => {
  const p = project(t)
  const { code, out } = await p.sync(['setup'])
  assert.equal(code, 1)
  assert.match(out, /terminal interactiva/)
  assert.ok(!existsSync(path.join(p.home)))
})

test('.gitignore: one block, nothing twice, and tasks already in Git stay there', async t => {
  const p = project(t)
  const read = () => readFileSync(path.join(p.root, '.gitignore'), 'utf8')
  p.write('.gitignore', '*.log\r\n\r\n# backlog-sync\r\n/.backlog-sync.env\r\n\r\n/dist/\r\n')
  await p.sync(['init'])
  await p.sync(['init'])
  assert.equal(read(), '*.log\r\n\r\n# backlog-sync\r\n/.backlog-sync.env\r\n/backlog/\r\n\r\n/dist/\r\n')
  p.write('.gitignore', '')
  execFileSync('git', ['add', 'backlog'], { cwd: p.root })
  await p.sync(['init'])
  assert.equal(read(), '# backlog-sync\n/.backlog-sync.env\n')
})

test('the key is not saved where Git would take it', LINUX, async t => {
  const p = project(t)
  const server = await redmine(t, [])
  writeFileSync(path.join(p.root, '.gitignore'), '/.backlog-sync.env\n!/.backlog-sync.env\n')
  const { code, out, left } = await inTerminal(
    p,
    ['setup'],
    [
      ['Número [1]: ', '\r'],
      ['Dirección de tu Redmine', `${server.url}/projects/demo\r`],
      ['parte del nombre [demo]: ', '\r'],
      ['Número [1]: ', '\r'],
      ['Número [1]: ', '\r'],
      ['quieras cambiar: ', '\r'],
      ['quieras cambiar: ', '\r'],
      ['ignorado por Git) [S/n] ', '\r'],
      ['sin cambiar nada? [S/n] ', 'n\r'],
    ],
    { REDMINE_API_KEY: 'clave-de-prueba' },
  )
  assert.deepEqual([code, left], [0, []], out)
  assert.match(out, /no se guardó/)
  assert.ok(!existsSync(path.join(p.root, '.backlog-sync.env')))
})
