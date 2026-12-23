import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { project } from './helpers.mjs'

const ok = async (p, ...argv) => {
  const { code, out } = await p.sync(argv, { PATH: '' })
  assert.equal(code, 0, out)
  return out
}

test('the nearest config counts, and its own statuses', async t => {
  const p = project(t)
  const root = path.join(p.root, 'new')
  mkdirSync(root)
  writeFileSync(path.join(root, 'backlog.config.yml'), 'statuses: [Nueva, "En curso", Hecha]\n')
  assert.match(await ok({ sync: (argv, env) => p.sync(argv, env, root) }, 'board'), /Nueva \(0\)/)
})

test('init, and every command on a task; Backlog.md reads the same', async t => {
  const p = project(t, { isBare: true })
  assert.equal((await p.sync(['board'])).code, 1)
  assert.match(await ok(p, 'init'), /Listo/)
  assert.match(await ok(p, 'init'), /ya guarda/)
  await ok(p, 'new', "Título: con 'comillas' y #almohadilla", '--text=- uno\n\n```\n\n\nx\n```', '--priority', 'high', '--label', 'Épica')
  await ok(p, 'new', 'Hija', '--parent', '1')
  await ok(p, 'new', '2024')
  await ok(p, 'move', '1', 'in', 'progress')
  await ok(p, 'edit', '1.1', '--title', 'yes', '--status', 'Done', '--label', 'a, b')
  const [one, child, two] = p.tasks()
  assert.deepEqual([one.id, one.title, one.status, one.priority, one.labels], ['TASK-1', "Título: con 'comillas' y #almohadilla", 'In Progress', 'high', ['Épica']])
  assert.deepEqual([child.id, child.title, child.status, child.parentTaskId, child.labels], ['TASK-1.1', 'yes', 'Done', 'TASK-1', ['a, b']])
  assert.equal(two.title, '2024')
  assert.equal(p.view('TASK-1').description, '- uno\n\n```\n\n\nx\n```')
  assert.match(await ok(p, 'show', '1'), /Subtareas: TASK-1\.1 yes/)
  assert.match(await ok(p, 'board'), /To Do \(1\).*In Progress \(1\).*Done \(1\)/)
  // Archived, not deleted; its number is not used again.
  await ok(p, 'archive', '2')
  assert.equal(readdirSync(path.join(p.root, 'backlog/archive/tasks')).length, 1)
  assert.match(await ok(p, 'new', 'Otra'), /TASK-3 /)
  assert.equal(p.tasks().length, 3)
  for (const argv of [['move', '1', 'Nope'], ['move', '1'], ['show', '99'], ['edit', '2', '--title', 'x'], ['new'], ['show', '../x']]) {
    const { code, out } = await p.sync(argv)
    assert.equal(code, 1, argv.join(' '))
    assert.doesNotMatch(out, /\n\s+at /)
  }
})

test('an edit leaves the rest of a file as it was', async t => {
  const p = project(t)
  const long = 'Una tarea con un título muy largo que pasa de ochenta columnas para que se parta en dos'
  p.backlog('task', 'create', long, '-d', 'hola', '--ac', 'criterio', '--plan', 'plan', '-s', 'In Progress', '-a', '@demo')
  const folder = path.join(p.root, 'backlog/tasks')
  const file = path.join(folder, readdirSync(folder)[0])
  // As Git leaves it on Windows.
  const before = readFileSync(file, 'utf8').replaceAll('\n', '\r\n')
  writeFileSync(file, before)
  writeFileSync(path.join(folder, 'notas.md'), 'no es una tarea')
  assert.match(await ok(p, 'show', '1'), new RegExp(long))
  await ok(p, 'edit', '1', '--text', 'adiós')
  const after = readFileSync(file, 'utf8')
  assert.equal(after.replace(/updated_date: .*\r\n/, ''), before.replace('hola', 'adiós').replace(/updated_date: .*\r\n/, ''))
  const task = p.view('TASK-1')
  assert.deepEqual([task.title, task.description, task.implementationPlan, task.acceptanceCriteria.length], [long, 'adiós', 'plan', 1])
  await ok(p, 'edit', '1', '--text', '')
  assert.equal(p.view('TASK-1').description, null)
  assert.match(await ok(p, 'board'), /no se tocan: notas\.md/)
})
