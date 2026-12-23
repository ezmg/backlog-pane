// The command's own texts; what it shares with the pane comes from hooks/i18n.ts.

import type { Language } from '../hooks/i18n'

const en = {
  help: `backlog-sync: brings Redmine issues into Backlog.md tasks.

  backlog-sync issues.csv      reads a CSV Redmine exported (never writes to Redmine)
  backlog-sync                 reads Redmine's API; needs --url, --project and REDMINE_API_KEY
  backlog-sync help            shows this help

What it does:
  - creates a task for each issue, and updates its title, status, priority and description
  - puts the type as a label, and subtasks under their parent
  - asks which side to keep when both changed the same field
  - lists what you changed in Backlog.md, to copy into Redmine by hand
  - with --mode both, sends your changes and new tasks to Redmine
  - never deletes anything, on either side
Each folder is connected to one Redmine project. To see the board: backlog board

Run it inside a project with Backlog.md. Options are remembered for the project:
  --url <url>                  Redmine's URL; with a CSV, tasks link to it instead of "#12"
  --project <id>               the project's identifier, as in its URL (API)
  --mode read|both             read: only from Redmine (default); both: also to Redmine (API)
  --assigned all|me            every issue, or only those assigned to you (API)
  --format textile|markdown    how your Redmine writes descriptions (default: textile)
  --types on|off               the type as a label, and subtasks under their parent (default: on)
  --status "Resolved=Done"     where a Redmine status goes; can be repeated
  --priority "Urgent=High"     the same for a priority; "Urgent=" leaves it alone

Only for this run:
  --dry-run                    says what it would do, and changes nothing
  --config                     shows (and saves) the project's settings, without syncing
  --backlog <path>             the backlog executable, when it is not on PATH
  --lang en|es                 the language of the messages
  --help, --version

The API key is read from the REDMINE_API_KEY environment variable, and is never saved or shown.`,
  badOption: (name: string, value: string) => `${name}: “${value}” is not valid. See backlog-sync --help.`,
  oneFile: 'Give one CSV file only.',
  csvBoth: 'A CSV is read only: --mode both needs the API.',
  noBacklog: 'The backlog CLI was not found. Install it with: npm i -g backlog.md (or give its path with --backlog).',
  noProjectHere: 'There is no Backlog.md project here. Go to the project’s folder, or run: backlog init',
  badState: (file: string, why: string) => `Could not read what was kept of this project (${file}): ${why}`,
  noList: (why: string) => `Backlog.md did not list the tasks: ${why}`,
  needUrl: 'Reading the API needs Redmine’s URL: backlog-sync --url https://redmine.example.com --project my-app\nWith no API key, export the issues to CSV and run: backlog-sync issues.csv',
  needProject: 'The project’s identifier is missing: --project my-app (as in its URL).',
  needKey: 'The API key is missing. Put it in the REDMINE_API_KEY environment variable (Redmine: My account → API access key).\nWith no key, export the issues to CSV and run: backlog-sync issues.csv',
  badKey: 'REDMINE_API_KEY holds characters an API key cannot have.',
  wrongKey: 'Redmine refused the API key (401). Check REDMINE_API_KEY.',
  redirect: (to: string) => `Redmine answers from another address (${to}). Set that one with --url.`,
  plainHttp: 'Careful: the URL is http://, so the API key travels unencrypted.',
  bothOn: (n: number) => `Both ways: your changes and new tasks will be sent to Redmine. The ${n} tasks with no issue there are now will not.`,
  mapStatus: 'Statuses',
  mapPriority: 'Priorities',
  mapHint: 'Change one with --status "Redmine=Backlog.md" or --priority "Redmine=Backlog.md".',
  leftAlone: '(left alone)',
  noSuchStatus: (name: string, list: string) => `“${name}” is not in Backlog.md. There is: ${list}.`,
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
  ask: '  [r] use Redmine’s   [b] keep Backlog.md’s   [Enter] decide later: ',
  remoteAnswer: 'r',
  localAnswer: 'b',
  pending: 'Conflicts left to settle (neither side was changed):',
  pendingHint: 'Run it again in an interactive terminal to choose.',
  differs: 'Changed in Backlog.md, to copy into Redmine by hand:',
  descriptionDiffers: (task: string) => `description changed (see: backlog task view ${task})`,
  done: (n: { read: number; created: number; updated: number; sent: number; conflicts: number }) =>
    `${n.read} issues read · ${n.created} tasks created · ${n.updated} updated${n.sent ? ` · ${n.sent} sent to Redmine` : ''} · ${n.conflicts} conflicts left`,
  dryRun: 'Dry run: nothing was changed.',
  settings: 'Settings',
  keptIn: 'Kept in',
  keySet: 'set',
  keyMissing: 'not set',
}

type Texts = typeof en

const es: Texts = {
  help: `backlog-sync: trae las peticiones de Redmine a tareas de Backlog.md.

  backlog-sync issues.csv      lee un CSV exportado por Redmine (nunca escribe en Redmine)
  backlog-sync                 lee la API de Redmine; necesita --url, --project y REDMINE_API_KEY
  backlog-sync help            muestra esta ayuda

Qué hace:
  - crea una tarea por petición, y actualiza su título, estado, prioridad y descripción
  - pone el tipo como etiqueta, y las subtareas bajo su padre
  - pregunta con qué lado quedarse si el mismo campo cambió en los dos
  - lista lo que cambiaste en Backlog.md, para pasarlo a mano a Redmine
  - con --mode both, envía a Redmine tus cambios y las tareas nuevas
  - nunca borra nada, en ningún lado
Cada carpeta se conecta a un proyecto de Redmine. Para ver el tablero: backlog board

Ejecútalo dentro de un proyecto con Backlog.md. Estas opciones se recuerdan para el proyecto:
  --url <url>                  la URL de Redmine; con un CSV, las tareas enlazan a ella en vez de a "#12"
  --project <id>               el identificador del proyecto, como en su URL (API)
  --mode read|both             read: solo desde Redmine (por defecto); both: también hacia Redmine (API)
  --assigned all|me            todas las peticiones, o solo las asignadas a ti (API)
  --format textile|markdown    cómo escribe tu Redmine las descripciones (por defecto: textile)
  --types on|off               el tipo como etiqueta, y las subtareas bajo su padre (por defecto: on)
  --status "Resuelta=Done"     a dónde va un estado de Redmine; se puede repetir
  --priority "Urgente=High"    lo mismo con una prioridad; "Urgente=" no la toca

Solo para esta vez:
  --dry-run                    dice lo que haría, sin cambiar nada
  --config                     muestra (y guarda) la configuración del proyecto, sin sincronizar
  --backlog <ruta>             el ejecutable backlog, si no está en el PATH
  --lang en|es                 el idioma de los mensajes
  --help, --version

La clave de API se lee de la variable de entorno REDMINE_API_KEY; nunca se guarda ni se muestra.`,
  badOption: (name, value) => `${name}: «${value}» no es válido. Mira backlog-sync --help.`,
  oneFile: 'Indica un solo archivo CSV.',
  csvBoth: 'Un CSV es de solo lectura: --mode both necesita la API.',
  noBacklog: 'No se encontró la CLI backlog. Instálala con: npm i -g backlog.md (o indica su ruta con --backlog).',
  noProjectHere: 'Aquí no hay ningún proyecto de Backlog.md. Ve a la carpeta del proyecto, o ejecuta: backlog init',
  badState: (file, why) => `No se pudo leer lo guardado de este proyecto (${file}): ${why}`,
  noList: why => `Backlog.md no devolvió la lista de tareas: ${why}`,
  needUrl: 'Para leer la API hace falta la URL de Redmine: backlog-sync --url https://redmine.example.com --project mi-app\nSin clave de API, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv',
  needProject: 'Falta el identificador del proyecto: --project mi-app (como en su URL).',
  needKey: 'Falta la clave de API. Ponla en la variable de entorno REDMINE_API_KEY (Redmine: Mi cuenta → Clave de acceso de la API).\nSin clave, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv',
  badKey: 'REDMINE_API_KEY contiene caracteres que una clave de API no puede tener.',
  wrongKey: 'Redmine rechazó la clave de API (401). Revisa REDMINE_API_KEY.',
  redirect: to => `Redmine responde desde otra dirección (${to}). Pon esa con --url.`,
  plainHttp: 'Cuidado: la URL es http://, así que la clave de API viaja sin cifrar.',
  bothOn: n => `Bidireccional: tus cambios y las tareas nuevas se enviarán a Redmine. Las ${n} tareas sin petición que hay ahora, no.`,
  mapStatus: 'Estados',
  mapPriority: 'Prioridades',
  mapHint: 'Cambia una con --status "Redmine=Backlog.md" o --priority "Redmine=Backlog.md".',
  leftAlone: '(no se toca)',
  noSuchStatus: (name, list) => `«${name}» no existe en Backlog.md. Hay: ${list}.`,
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
  ask: '  [r] usar lo de Redmine   [b] conservar lo de Backlog.md   [Intro] decidir luego: ',
  remoteAnswer: 'r',
  localAnswer: 'b',
  pending: 'Conflictos sin resolver (no se tocó ninguno de los dos lados):',
  pendingHint: 'Vuelve a ejecutarlo en una terminal interactiva para elegir.',
  differs: 'Cambiado en Backlog.md, para pasar a mano a Redmine:',
  descriptionDiffers: task => `descripción cambiada (mira: backlog task view ${task})`,
  done: n =>
    `${n.read} peticiones leídas · ${n.created} tareas creadas · ${n.updated} actualizadas${n.sent ? ` · ${n.sent} enviadas a Redmine` : ''} · ${n.conflicts} conflictos pendientes`,
  dryRun: 'Simulación: no se cambió nada.',
  settings: 'Configuración',
  keptIn: 'Guardada en',
  keySet: 'puesta',
  keyMissing: 'sin poner',
}

export const texts = (language: Language): Texts => ({ en, es })[language]
