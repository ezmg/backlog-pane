import assert from 'node:assert/strict'
import { test } from 'node:test'

import { project, redmine } from './helpers.mjs'

const KEY = { REDMINE_API_KEY: 'clave-de-prueba' }
const many = () => Array.from({ length: 101 }, (_, i) => ({ id: i + 1, subject: `Petición ${i + 1}`, status: 1, ...(i === 100 ? { parent: { id: 1 } } : {}) }))

test('the API, read only: every page, the key only in its header', async t => {
  const p = project(t)
  const server = await redmine(t, many())
  const wrong = await p.sync(['--url', server.url, '--project', 'demo'], { REDMINE_API_KEY: 'mala' })
  assert.equal(wrong.code, 1)
  assert.match(wrong.out, /401/)
  const first = await p.sync([], KEY)
  assert.match(first.out, /101 tareas creadas/)
  assert.equal(p.task('/issues/101').parentTaskId, p.task('/issues/1').id)
  p.backlog('task', 'edit', p.task('/issues/1').id, '-s', 'Done')
  const again = await p.sync([], KEY)
  assert.match(again.out, /#1: Nueva → Cerrada/)
  assert.deepEqual(server.writes, [])
  assert.doesNotMatch(first.out + again.out + JSON.stringify(p.kept()), /clave-de-prueba/)
})

test('both ways: changes and new tasks go out, those there before do not', async t => {
  const p = project(t)
  const server = await redmine(t, [
    { id: 1, subject: 'Uno', status: 1, description: 'h1. Hola' },
    { id: 2, subject: 'Dos', status: 1 },
  ])
  p.backlog('task', 'create', 'De antes')
  await p.sync(['--url', server.url, '--project', 'demo', '--mode', 'both'], KEY)
  assert.deepEqual(server.writes, [])
  p.backlog('task', 'edit', p.task('/issues/1').id, '-s', 'Done', '-d', '# Hola\n\n**ya**')
  p.backlog('task', 'create', 'Nueva mía')
  const sent = await p.sync([], KEY)
  assert.equal(sent.code, 0, sent.out)
  assert.deepEqual(server.writes, [{ id: 1, description: 'h1. Hola\n\n*ya*', status_id: 5 }, { created: 'Nueva mía' }])
  // Redmine's own priority and type for the new issue come back once.
  assert.match((await p.sync([], KEY)).out, /0 tareas creadas · 1 actualizadas · 0 conflictos/)
  assert.match((await p.sync([], KEY)).out, /0 tareas creadas · 0 actualizadas · 0 conflictos/)
  assert.equal(server.writes.length, 2)
  // A workflow that drops the change without a word.
  server.frozen = true
  p.backlog('task', 'edit', p.task('/issues/2').id, '-s', 'Done')
  const refused = await p.sync([], KEY)
  assert.equal(refused.code, 1)
  assert.match(refused.out, /no aceptó el estado «Done» para #2/)
  await p.sync([], KEY)
  assert.equal(p.task('/issues/2').status, 'Done')
})
