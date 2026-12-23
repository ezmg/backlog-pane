import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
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
  const again = await p.sync([], { REDMINE_API_KEY: 'clave-de-prueba' })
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
