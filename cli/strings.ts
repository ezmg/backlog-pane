// The command's own texts; what it shares with the pane comes from hooks/i18n.ts.

import type { Language } from '../hooks/i18n'

const en = {
  help: `backlog-sync: a task board for the terminal, in step with Redmine.

Tasks (Markdown files in the project's backlog folder):
  backlog-sync setup           asks what it needs and sets everything up (start here)
  backlog-sync init            only prepares this folder to hold tasks
  backlog-sync board           shows the board (--all: every finished task)
  backlog-sync show 3          shows a task
  backlog-sync new "Title"     creates one; takes --text --status --priority --label --parent
  backlog-sync edit 3          changes it; takes --title --text --status --priority --label --remove-label
  backlog-sync move 3 Done     moves it to a status
  backlog-sync archive 3       takes it off the board (the file is kept)

Redmine:
  backlog-sync issues.csv      reads a CSV Redmine exported (never writes to Redmine)
  backlog-sync                 reads Redmine's API; needs --url, --project and REDMINE_API_KEY
  backlog-sync help            shows this help

What the sync does:
  - creates a task for each issue, and updates its title, status, priority and description
  - puts the type as a label, and subtasks under their parent
  - asks which side to keep when both changed the same field
  - lists what you changed in your tasks, to copy into Redmine by hand
  - with --mode both, sends your changes and new tasks to Redmine
  - never deletes anything, on either side
Each folder is connected to one Redmine project.

Options when syncing, remembered for the project:
  --url <url>                  Redmine's URL; with a CSV, tasks link to it instead of "#12"
  --project <id>               the project's identifier, as in its URL (API)
  --mode read|both             read: only from Redmine (default); both: also to Redmine (API)
  --assigned all|me            every issue, or only those assigned to you (API)
  --format textile|markdown    how your Redmine writes descriptions (default: textile)
  --types on|off               the type as a label, and subtasks under their parent (default: on)
  --status "Resolved=Done"     which of your statuses a Redmine status goes to; can be repeated
  --priority "Urgent=High"     the same for a priority; "Urgent=" leaves it alone

Only for this run:
  --dry-run                    says what it would do, and changes nothing
  --config                     shows (and saves) the project's settings, without syncing
  --lang en|es                 the language of the messages
  --help, --version

The API key is read from the REDMINE_API_KEY environment variable, or from .backlog-sync.env
in the project, where setup can save it. It is never shown. init and setup add what they
create to .gitignore.`,
  badOption: (name: string, value: string) => `${name}: “${value}” is not valid. See backlog-sync --help.`,
  oneFile: 'Give one CSV file only.',
  csvBoth: 'A CSV is read only: --mode both needs the API.',
  noBacklog: 'The program given with --backlog could not be started.',
  noProjectHere: 'There are no tasks in this folder yet. Go to your project’s folder, or set this one up with: backlog-sync setup',
  badState: (file: string, why: string) => `Could not read what was kept of this project (${file}): ${why}`,
  noList: (why: string) => `The tasks could not be read: ${why}`,
  needUrl: 'Reading the API needs Redmine’s URL: backlog-sync --url https://redmine.example.com --project my-app\nWith no API key, export the issues to CSV and run: backlog-sync issues.csv',
  needProject: 'The project’s identifier is missing: --project my-app (as in its URL).',
  needKey: 'The API key is missing. Run backlog-sync setup to save it, or put it in the REDMINE_API_KEY environment variable (Redmine: My account → API access key).\nWith no key, export the issues to CSV and run: backlog-sync issues.csv',
  badKey: 'The API key holds characters it cannot have.',
  wrongKey: 'Redmine refused the API key (401). Set another with backlog-sync setup, or in REDMINE_API_KEY.',
  redirect: (to: string) => `Redmine answers from another address (${to}). Set that one with --url.`,
  plainHttp: 'Careful: the URL is http://, so the API key travels unencrypted.',
  bothOn: (n: number) => `Both ways: your changes and new tasks will be sent to Redmine. The ${n} tasks with no issue there are now will not.`,
  mapStatus: 'Statuses',
  mapPriority: 'Priorities',
  mapHint: 'Change one with --status "Redmine=yours" or --priority "Redmine=yours".',
  leftAlone: '(left alone)',
  noSuchStatus: (name: string, list: string) => `“${name}” does not exist. There is: ${list}.`,
  notInRedmine: (name: string) => `No issue read has “${name}”: check how it is written in Redmine.`,
  created: 'new',
  updated: 'updated',
  sent: 'to Redmine',
  label: 'label',
  parentFailed: (key: string, parent: string) => `#${key} was not created: its parent #${parent} could not be. Run it again to retry.`,
  notRead: (task: string) => `${task} could not be read, so it was left alone.`,
  away: (keys: string) => `Their task is archived or completed, so it was left alone: ${keys}.`,
  notTaken: (key: string, status: string) => `Redmine did not take the status “${status}” for #${key} (its workflow may not allow it).`,
  conflict: (key: string, task: string, field: string) => `#${key} (${task}): the ${field} changed on both sides`,
  ask: '  [r] use Redmine’s   [t] keep your task’s   [Enter] decide later: ',
  remoteAnswer: 'r',
  localAnswer: 't',
  pending: 'Conflicts left to settle (neither side was changed):',
  pendingHint: 'Run it again in an interactive terminal to choose.',
  differs: 'Changed in your tasks, to copy into Redmine by hand:',
  descriptionDiffers: (task: string) => `description changed (see: backlog-sync show ${task})`,
  done: (n: { read: number; created: number; updated: number; sent: number; conflicts: number }) =>
    `${n.read} issues read · ${n.created} tasks created · ${n.updated} updated${n.sent ? ` · ${n.sent} sent to Redmine` : ''} · ${n.conflicts} conflicts left`,
  dryRun: 'Dry run: nothing was changed.',
  settings: 'Settings',
  keptIn: 'Kept in',
  keySet: 'set',
  keyMissing: 'not set',
  yourTask: 'Your task',
  setupIntro: 'Setup. Enter accepts what is between [brackets]; Ctrl+C leaves.',
  setupLeft: 'Setup left unfinished: the Redmine settings were not changed. Run it again with: backlog-sync setup',
  needTerminal: 'The setup asks questions, so it needs an interactive terminal. Without one, use the options in backlog-sync help.',
  yesNo: '[Y/n]',
  number: 'Number',
  yours: 'yours',
  askHere: (folder: string) => `This folder has no tasks yet: ${folder}\nKeep this project’s tasks here (in a “backlog” folder)?`,
  askStatuses: 'Your statuses, in order and separated by commas',
  whichSource: 'Where do the issues come from?',
  sourceApi: 'Redmine’s API (needs your API key)',
  sourceCsv: 'A CSV file exported from Redmine',
  askUrl: 'Your Redmine’s address (you can paste the project’s page)',
  askUrlCsv: 'Your Redmine’s address, so tasks link to it (optional, Enter to skip)',
  usingKey: (from: string) => `Using the key in ${from}.`,
  inVariable: 'environment variable',
  ignored: (lines: string) => `Added to .gitignore: ${lines}`,
  askSaveKey: (file: string) => `Save the key in this project, in ${file}? (plain text, ignored by Git)`,
  keySaved: (file: string) => `Key saved in ${file}. Any program that can read this folder can read it.`,
  keyNotSaved: (file: string) => `The key was not saved: Git would take ${file}. Check .gitignore, or whether the file is already in Git.`,
  whereKey: 'Your API key is in Redmine: My account → API access key → Show.',
  askKey: 'Paste it here (it is not shown): ',
  notRedmine: (url: string) => `${url} does not answer as Redmine’s API: check the address, or ask whether its REST API is enabled.`,
  keyWorks: 'The key works.',
  noProjects: 'That key can see no project in Redmine.',
  whichProject: 'Which project is connected to this folder?',
  moreProjects: (n: number) => `… and ${n} more: type part of the name to search`,
  numberOrSearch: 'Number, or part of the name',
  noneFound: (text: string) => `No project has “${text}”.`,
  whichIssues: 'Which issues?',
  issuesAll: 'All of the project',
  issuesMine: 'Only those assigned to me',
  whichFormat: 'How does your Redmine write a heading in a description? (If unsure, press Enter)',
  formatTextile: '“h2. Title” (Textile)',
  formatMarkdown: '“## Title” (Markdown)',
  changeOne: 'Enter if they are right, or the number to change: ',
  setupSaved: (file: string) => `Saved in ${file} (without the key).`,
  askPreview: 'See now what it would bring, without changing anything?',
  askGo: 'Do it now?',
  nextCsv: 'Export the issues to CSV and run: backlog-sync issues.csv',
  nextApi: 'To sync: backlog-sync',
  nextKey: 'The key was not saved. In each new terminal, set it first: read -rs REDMINE_API_KEY && export REDMINE_API_KEY',
  nextKeyWindows: 'The key was not saved. In each new terminal (PowerShell), set it first: $env:REDMINE_API_KEY = Read-Host "API key"',
  none: '(none)',
  more: (n: number) => `${n} earlier (board --all)`,
  isArchived: 'archived',
  fieldStatus: 'Status',
  fieldPriority: 'Priority',
  fieldLabels: 'Labels',
  fieldParent: 'Parent',
  fieldChildren: 'Subtasks',
  fieldRefs: 'References',
  fieldFile: 'File',
  ready: (folder: string) => `Ready: tasks will be kept in ${folder}. Next: backlog-sync new "Title", or backlog-sync issues.csv`,
  already: (folder: string) => `This project already keeps tasks in ${folder}.`,
  badWords: (command: string) => `backlog-sync ${command}: that is not how it is used. See backlog-sync help.`,
  noTask: (id: string) => (id ? `There is no task “${id}”.` : 'Say which task, for example: backlog-sync show 3'),
  archivedTask: (id: string) => `${id} is archived, so it cannot be changed.`,
  noTitle: 'A task needs a title.',
  fileThere: (file: string) => `There is already a file ${file}; nothing was changed.`,
  unread: (files: string) => `Not task files, or damaged; left alone: ${files}`,
}

type Texts = typeof en

const es: Texts = {
  help: `backlog-sync: un tablero de tareas en la terminal, al día con Redmine.

Tareas (archivos Markdown en la carpeta backlog del proyecto):
  backlog-sync setup           te pregunta lo necesario y lo deja configurado (empieza por aquí)
  backlog-sync init            solo prepara esta carpeta para guardar tareas
  backlog-sync board           muestra el tablero (--all: todas las terminadas)
  backlog-sync show 3          muestra una tarea
  backlog-sync new "Título"    crea una; admite --text --status --priority --label --parent
  backlog-sync edit 3          la cambia; admite --title --text --status --priority --label --remove-label
  backlog-sync move 3 Done     la mueve a un estado
  backlog-sync archive 3       la quita del tablero (el archivo se conserva)

Redmine:
  backlog-sync issues.csv      lee un CSV exportado por Redmine (nunca escribe en Redmine)
  backlog-sync                 lee la API de Redmine; necesita --url, --project y REDMINE_API_KEY
  backlog-sync help            muestra esta ayuda

Qué hace la sincronización:
  - crea una tarea por petición, y actualiza su título, estado, prioridad y descripción
  - pone el tipo como etiqueta, y las subtareas bajo su padre
  - pregunta con qué lado quedarse si el mismo campo cambió en los dos
  - lista lo que cambiaste en tus tareas, para pasarlo a mano a Redmine
  - con --mode both, envía a Redmine tus cambios y las tareas nuevas
  - nunca borra nada, en ningún lado
Cada carpeta se conecta a un proyecto de Redmine.

Opciones al sincronizar, que se recuerdan para el proyecto:
  --url <url>                  la URL de Redmine; con un CSV, las tareas enlazan a ella en vez de a "#12"
  --project <id>               el identificador del proyecto, como en su URL (API)
  --mode read|both             read: solo desde Redmine (por defecto); both: también hacia Redmine (API)
  --assigned all|me            todas las peticiones, o solo las asignadas a ti (API)
  --format textile|markdown    cómo escribe tu Redmine las descripciones (por defecto: textile)
  --types on|off               el tipo como etiqueta, y las subtareas bajo su padre (por defecto: on)
  --status "Resuelta=Done"     a cuál de tus estados va uno de Redmine; se puede repetir
  --priority "Urgente=High"    lo mismo con una prioridad; "Urgente=" no la toca

Solo para esta vez:
  --dry-run                    dice lo que haría, sin cambiar nada
  --config                     muestra (y guarda) la configuración del proyecto, sin sincronizar
  --lang en|es                 el idioma de los mensajes
  --help, --version

La clave de API se lee de la variable de entorno REDMINE_API_KEY, o del archivo .backlog-sync.env
del proyecto, donde setup puede guardarla. Nunca se muestra. init y setup añaden al .gitignore
lo que crean.`,
  badOption: (name, value) => `${name}: «${value}» no es válido. Mira backlog-sync --help.`,
  oneFile: 'Indica un solo archivo CSV.',
  csvBoth: 'Un CSV es de solo lectura: --mode both necesita la API.',
  noBacklog: 'No se pudo iniciar el programa indicado con --backlog.',
  noProjectHere: 'Esta carpeta aún no tiene tareas. Ve a la de tu proyecto, o configura esta con: backlog-sync setup',
  badState: (file, why) => `No se pudo leer lo guardado de este proyecto (${file}): ${why}`,
  noList: why => `No se pudieron leer las tareas: ${why}`,
  needUrl: 'Para leer la API hace falta la URL de Redmine: backlog-sync --url https://redmine.example.com --project mi-app\nSin clave de API, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv',
  needProject: 'Falta el identificador del proyecto: --project mi-app (como en su URL).',
  needKey: 'Falta la clave de API. Ejecuta backlog-sync setup para guardarla, o ponla en la variable de entorno REDMINE_API_KEY (Redmine: Mi cuenta → Clave de acceso de la API).\nSin clave, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv',
  badKey: 'La clave de API contiene caracteres que no puede tener.',
  wrongKey: 'Redmine rechazó la clave de API (401). Pon otra con backlog-sync setup, o en REDMINE_API_KEY.',
  redirect: to => `Redmine responde desde otra dirección (${to}). Pon esa con --url.`,
  plainHttp: 'Cuidado: la URL es http://, así que la clave de API viaja sin cifrar.',
  bothOn: n => `Bidireccional: tus cambios y las tareas nuevas se enviarán a Redmine. Las ${n} tareas sin petición que hay ahora, no.`,
  mapStatus: 'Estados',
  mapPriority: 'Prioridades',
  mapHint: 'Cambia una con --status "Redmine=tuyo" o --priority "Redmine=tuya".',
  leftAlone: '(no se toca)',
  noSuchStatus: (name, list) => `«${name}» no existe. Hay: ${list}.`,
  notInRedmine: name => `Ninguna petición leída tiene «${name}»: revisa cómo se escribe en Redmine.`,
  created: 'nueva',
  updated: 'actualizada',
  sent: 'a Redmine',
  label: 'etiqueta',
  parentFailed: (key, parent) => `#${key} no se creó: tampoco se pudo crear su padre #${parent}. Vuelve a ejecutarlo para reintentarlo.`,
  notRead: task => `${task} no se pudo leer, así que no se tocó.`,
  away: keys => `Su tarea está archivada o completada, así que no se tocó: ${keys}.`,
  notTaken: (key, status) => `Redmine no aceptó el estado «${status}» para #${key} (puede que su flujo de trabajo no lo permita).`,
  conflict: (key, task, field) => `#${key} (${task}): ${field} cambió en los dos lados`,
  ask: '  [r] usar lo de Redmine   [t] conservar lo de tu tarea   [Intro] decidir luego: ',
  remoteAnswer: 'r',
  localAnswer: 't',
  pending: 'Conflictos sin resolver (no se tocó ninguno de los dos lados):',
  pendingHint: 'Vuelve a ejecutarlo en una terminal interactiva para elegir.',
  differs: 'Cambiado en tus tareas, para pasar a mano a Redmine:',
  descriptionDiffers: task => `descripción cambiada (mira: backlog-sync show ${task})`,
  done: n =>
    `${n.read} peticiones leídas · ${n.created} tareas creadas · ${n.updated} actualizadas${n.sent ? ` · ${n.sent} enviadas a Redmine` : ''} · ${n.conflicts} conflictos pendientes`,
  dryRun: 'Simulación: no se cambió nada.',
  settings: 'Configuración',
  keptIn: 'Guardada en',
  keySet: 'puesta',
  keyMissing: 'sin poner',
  yourTask: 'Tu tarea',
  setupIntro: 'Configuración. Intro acepta lo que va entre [corchetes]; Ctrl+C sale.',
  setupLeft: 'Configuración sin terminar: no se cambió la conexión con Redmine. Vuelve a empezar con: backlog-sync setup',
  needTerminal: 'El configurador hace preguntas, así que necesita una terminal interactiva. Sin ella, usa las opciones de backlog-sync help.',
  yesNo: '[S/n]',
  number: 'Número',
  yours: 'tuyo',
  askHere: folder => `Esta carpeta aún no tiene tareas: ${folder}\n¿Guardar aquí las de este proyecto (en una carpeta «backlog»)?`,
  askStatuses: 'Tus estados, en orden y separados por comas',
  whichSource: '¿De dónde salen las peticiones?',
  sourceApi: 'De la API de Redmine (necesita tu clave de API)',
  sourceCsv: 'De un archivo CSV exportado de Redmine',
  askUrl: 'Dirección de tu Redmine (puedes pegar la página del proyecto)',
  askUrlCsv: 'Dirección de tu Redmine, para enlazar las tareas (opcional, Intro para saltar)',
  usingKey: from => `Se usa la clave de ${from}.`,
  inVariable: 'variable de entorno',
  ignored: lines => `Añadido al .gitignore: ${lines}`,
  askSaveKey: file => `¿Guardar la clave en este proyecto, en ${file}? (texto sin cifrar, ignorado por Git)`,
  keySaved: file => `Clave guardada en ${file}. Cualquier programa que pueda leer esta carpeta puede leerla.`,
  keyNotSaved: file => `La clave no se guardó: Git incluiría ${file}. Revisa el .gitignore, o si el archivo ya está en Git.`,
  whereKey: 'Tu clave de API está en Redmine: Mi cuenta → Clave de acceso de la API → Mostrar.',
  askKey: 'Pégala aquí (no se muestra): ',
  notRedmine: url => `${url} no responde como la API de Redmine: revisa la dirección, o pregunta si su API REST está activada.`,
  keyWorks: 'La clave funciona.',
  noProjects: 'Esa clave no puede ver ningún proyecto en Redmine.',
  whichProject: '¿Qué proyecto se conecta a esta carpeta?',
  moreProjects: n => `… y ${n} más: escribe parte del nombre para buscar`,
  numberOrSearch: 'Número, o parte del nombre',
  noneFound: text => `Ningún proyecto tiene «${text}».`,
  whichIssues: '¿Qué peticiones?',
  issuesAll: 'Todas las del proyecto',
  issuesMine: 'Solo las asignadas a mí',
  whichFormat: '¿Cómo escribe tu Redmine un título dentro de una descripción? (Si no lo sabes, pulsa Intro)',
  formatTextile: '«h2. Título» (Textile)',
  formatMarkdown: '«## Título» (Markdown)',
  changeOne: 'Intro si están bien, o el número que quieras cambiar: ',
  setupSaved: file => `Guardado en ${file} (sin la clave).`,
  askPreview: '¿Ver ahora qué traería, sin cambiar nada?',
  askGo: '¿Hacerlo ahora?',
  nextCsv: 'Exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv',
  nextApi: 'Para sincronizar: backlog-sync',
  nextKey: 'La clave no se ha guardado. En cada terminal nueva, ponla antes: read -rs REDMINE_API_KEY && export REDMINE_API_KEY',
  nextKeyWindows: 'La clave no se ha guardado. En cada terminal nueva (PowerShell), ponla antes: $env:REDMINE_API_KEY = Read-Host "Clave de API"',
  none: '(ninguna)',
  more: n => `${n} anteriores (board --all)`,
  isArchived: 'archivada',
  fieldStatus: 'Estado',
  fieldPriority: 'Prioridad',
  fieldLabels: 'Etiquetas',
  fieldParent: 'Padre',
  fieldChildren: 'Subtareas',
  fieldRefs: 'Referencias',
  fieldFile: 'Archivo',
  ready: folder => `Listo: las tareas se guardarán en ${folder}. Ahora: backlog-sync new "Título", o backlog-sync issues.csv`,
  already: folder => `Este proyecto ya guarda tareas en ${folder}.`,
  badWords: command => `backlog-sync ${command}: así no se usa. Mira backlog-sync help.`,
  noTask: id => (id ? `No hay ninguna tarea «${id}».` : 'Indica qué tarea, por ejemplo: backlog-sync show 3'),
  archivedTask: id => `${id} está archivada, así que no se puede cambiar.`,
  noTitle: 'Una tarea necesita un título.',
  fileThere: file => `Ya existe un archivo ${file}; no se cambió nada.`,
  unread: files => `No son archivos de tareas, o están dañados; no se tocan: ${files}`,
}

export const texts = (language: Language): Texts => ({ en, es })[language]
