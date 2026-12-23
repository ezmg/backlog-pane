import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'

import { shimTarget } from '../backlog.ts'
import { COMMAND, ENGINE, project } from './helpers.mjs'

const HEAD = '#;Tipo;Estado;Prioridad;Asunto;Tarea padre;Descripción\r\n'
const row = (id, { type = 'Tarea', status = 'Nueva', priority = 'Normal', title, parent = '', text = '' }) =>
  `${id};${type};${status};${priority};"${title.replaceAll('"', '""')}";${parent};"${text.replaceAll('"', '""')}"\r\n`
const latin1 = text => Buffer.from(text, 'latin1')
const LOGIN = { title: 'Pantalla de acceso', parent: 10, status: 'En curso', priority: 'Alta', text: 'h2. Qué hacer\r\n\r\n* *uno*\r\n\r\n\r\n\r\n* dos' }
// The child is listed before its parent, as Redmine may.
const csv = (login = {}) =>
  latin1(HEAD + row(12, { title: '--botón "Entrar"', parent: 11 }) + row(11, { ...LOGIN, ...login }) + row(10, { title: 'Acceso', type: 'Épica' }))

test('a CSV: tasks with their hierarchy, and nothing to do the second time', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  const first = await p.sync(['issues.csv'])
  assert.equal(first.code, 0, first.out)
  assert.match(first.out, /3 tareas creadas/)
  const [epic, login, button] = ['#10', '#11', '#12'].map(p.task)
  assert.deepEqual([epic.title, epic.labels, epic.parentTaskId], ['Acceso', ['Épica'], null])
  assert.deepEqual([login.status, login.priority.toLowerCase(), login.parentTaskId], ['In Progress', 'high', epic.id])
  assert.deepEqual([button.title, button.parentTaskId], ['--botón "Entrar"', login.id])
  assert.match(p.view(login.id).description, /^## Qué hacer\n\n- \*\*uno\*\*\n/)

  const before = p.tasks()
  for (let i = 0; i < 2; i++) {
    const again = await p.sync(['issues.csv'])
    assert.match(again.out, /0 tareas creadas · 0 actualizadas · 0 conflictos/)
    assert.doesNotMatch(again.out, /para pasar a mano/)
  }
  assert.deepEqual(p.tasks(), before)
  assert.equal(p.backlog('config', 'get', 'statuses').trim(), 'To Do, In Progress, Done')
})

test('a dry run changes nothing and keeps nothing', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  const { out } = await p.sync(['issues.csv', '--dry-run'])
  assert.match(out, /3 tareas creadas/)
  assert.equal(p.tasks().length, 0)
  assert.throws(() => p.kept())
})

test('local changes are kept and listed in Redmine’s words', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  await p.sync(['issues.csv', '--status', 'Nueva=To Do'])
  const { id } = p.task('#11')
  p.backlog('task', 'edit', id, '-s', 'To Do', '-d', 'mía')
  for (let i = 0; i < 2; i++) {
    const { out } = await p.sync(['issues.csv'])
    assert.match(out, /#11: En curso → Nueva · /)
    assert.match(out, /#11: descripción cambiada/)
  }
  assert.equal(p.view(id).description, 'mía')
})

test('a clash with no terminal is left alone and listed', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  await p.sync(['issues.csv'])
  const { id } = p.task('#11')
  p.backlog('task', 'edit', id, '-t', 'Mi título', '-d', 'mía')
  p.write('issues.csv', csv({ title: 'Otro título', text: 'suya', priority: 'Normal' }))
  for (let i = 0; i < 2; i++) {
    const { out } = await p.sync(['issues.csv'])
    assert.match(out, /2 conflictos pendientes/)
    assert.match(out, /título: Redmine «Otro título» · Tu tarea «Mi título»/)
  }
  const task = p.view(id)
  assert.deepEqual([task.title, task.description, task.priority.toLowerCase()], ['Mi título', 'mía', 'medium'])
})

test('a clash settled in a terminal, each way', { skip: process.platform !== 'linux' }, async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  await p.sync(['issues.csv'])
  const { id } = p.task('#11')
  p.backlog('task', 'edit', id, '-t', 'Mi título', '-s', 'Done')
  p.write('issues.csv', csv({ title: 'Otro título', status: 'Nueva' }))
  const line = [process.execPath, COMMAND, ...ENGINE, '--lang', 'es', 'issues.csv'].map(one => `'${one}'`).join(' ')
  const child = spawn('script', ['-qec', line, '/dev/null'], { cwd: p.root, env: p.env })
  const answers = ['r\r', 't\r']
  let out = ''
  let asked = 0
  child.stdout.on('data', text => {
    out += text
    while (asked < answers.length && out.split('decidir luego: ').length - 1 > asked) child.stdin.write(answers[asked++])
  })
  await new Promise(done => child.on('close', done))
  assert.match(out, /0 conflictos pendientes/)
  assert.deepEqual([p.task('#11').title, p.task('#11').status], ['Otro título', 'Done'])
  const again = await p.sync(['issues.csv'])
  assert.match(again.out, /0 actualizadas · 0 conflictos/)
  assert.match(again.out, /#11: Nueva → /)
})

test('with nothing kept, tasks are found by their reference and not overwritten', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  await p.sync(['issues.csv'])
  p.backlog('task', 'edit', p.task('#11').id, '-t', 'Mi título')
  const { out } = await p.sync(['issues.csv'], { BACKLOG_SYNC_HOME: path.join(p.home, 'other') })
  assert.match(out, /0 tareas creadas · 0 actualizadas · 1 conflictos/)
  assert.equal(p.task('#11').title, 'Mi título')
})

test('archived tasks are not made again, and another task is never taken for one', async t => {
  const p = project(t)
  p.write('issues.csv', latin1(HEAD + row(1, { title: 'Uno' }) + row(2, { title: 'Dos' })))
  await p.sync(['issues.csv'])
  p.backlog('task', 'archive', p.task('#1').id)
  const two = p.task('#2').id
  p.backlog('task', 'edit', two, '-t', 'Ajena', '--remove-ref', '#2')
  const { out } = await p.sync(['issues.csv'])
  assert.match(out, /archivada o completada.*#1/)
  assert.match(out, /1 tareas creadas/)
  assert.equal(p.tasks().find(one => one.id === two).title, 'Ajena')
  assert.equal(p.tasks().length, 2)
})

test('a column the file lacks this time does not lose a local change', async t => {
  const p = project(t)
  p.write('issues.csv', csv())
  await p.sync(['issues.csv'])
  p.backlog('task', 'edit', p.task('#11').id, '-s', 'Done')
  p.write('short.csv', '#,Asunto\n11,Pantalla de acceso\n')
  assert.match((await p.sync(['short.csv'])).out, /no tiene columna/)
  await p.sync(['issues.csv'])
  assert.equal(p.task('#11').status, 'Done')
})

test('help, as a word or an option', async t => {
  const p = project(t)
  const { code, out } = await p.sync(['help'])
  assert.equal(code, 0)
  assert.match(out, /Qué hace la sincronización:/)
  assert.equal((await p.sync(['--help'])).out, out)
})

test('files and options that are not right', async t => {
  const p = project(t)
  p.write('bad.csv', 'a,b\n1,2\n')
  for (const argv of [['bad.csv'], ['none.csv'], ['bad.csv', '--mode', 'both'], ['--mode', 'x'], ['--status', 'A=Nope'], ['--url', 'https://u:p@redmine.example.com'], []]) {
    const { code, out } = await p.sync(argv)
    assert.equal(code, 1, argv.join(' '))
    assert.doesNotMatch(out, /\n\s+at /)
  }
})

test('the script a Windows .cmd shim starts', () => {
  const at = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\backlog.cmd'
  const npm = '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\backlog.md\\cli.js" %*\r\n'
  assert.equal(shimTarget(at, npm, path.win32), 'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\backlog.md\\cli.js')
  const pnpm = '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\node_modules\\backlog.md\\cli.js" %*\r\n)'
  assert.equal(shimTarget(at, pnpm, path.win32), 'C:\\Users\\dev\\AppData\\Roaming\\npm\\global\\5\\node_modules\\backlog.md\\cli.js')
  assert.equal(shimTarget(at, '@echo hello'), undefined)
})
