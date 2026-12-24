#!/usr/bin/env node

// main.ts
import { existsSync as existsSync4 } from "node:fs";
import path6 from "node:path";
import { createInterface as createInterface2 } from "node:readline/promises";
import { parseArgs } from "node:util";

// ../package.json
var version = "0.1.0";

// ../hooks/cli.ts
var DEFAULT_STATUSES = ["To Do", "In Progress", "Done"];
var DEFAULT_PRIORITIES = ["high", "medium", "low"];
var args = {
  version: () => ["--version"],
  statuses: () => ["config", "get", "statuses"],
  list: () => ["task", "list", "--json"],
  watch: () => ["task", "list", "--json", "--watch"],
  view: (id) => ["task", "view", id, "--json"],
  setStatus: (id, status) => ["task", "edit", id, "--status", status],
  create: (title) => ["task", "create", title],
  priorities: () => ["config", "get", "priorities"],
  defaultEditor: () => ["config", "get", "defaultEditor"],
  defaultStatus: () => ["config", "get", "defaultStatus"],
  /** A task made from a tracker's issue, linked to it by its URL in the references. */
  createFrom: (fields, ref, structure = {}) => [
    "task",
    "create",
    fields.title,
    "-s",
    fields.status,
    ...fields.priority ? ["--priority", fields.priority] : [],
    ...fields.description.trim() ? ["-d", fields.description] : [],
    "--ref",
    ref,
    ...structure.label ? ["-l", structure.label] : [],
    ...structure.parent ? ["-p", structure.parent] : []
  ],
  /** Swaps one label for another, leaving the task's other labels be. */
  swapLabel: (id, from, to) => [
    "task",
    "edit",
    id,
    ...from ? ["--remove-label", from] : [],
    "--add-label",
    to
  ],
  /** Several fields of a task in one edit; a priority cannot be cleared, so a null one is left out. */
  editFields: (id, change2) => [
    "task",
    "edit",
    id,
    ...change2.title !== void 0 ? ["-t", change2.title] : [],
    ...change2.status !== void 0 ? ["-s", change2.status] : [],
    ...change2.priority ? ["--priority", change2.priority] : [],
    ...change2.description !== void 0 ? ["-d", change2.description] : []
  ],
  addRef: (id, ref) => ["task", "edit", id, "--add-ref", ref],
  setDescription: (id, text2) => ["task", "edit", id, "-d", text2],
  setPlan: (id, text2) => ["task", "edit", id, "--plan", text2],
  setTitle: (id, title) => ["task", "edit", id, "-t", title],
  setPriority: (id, priority) => ["task", "edit", id, "--priority", priority],
  checkCriterion: (id, index) => ["task", "edit", id, "--check-ac", String(index)],
  uncheckCriterion: (id, index) => ["task", "edit", id, "--uncheck-ac", String(index)],
  addCriterion: (id, text2) => ["task", "edit", id, "--ac", text2],
  removeCriterion: (id, index) => ["task", "edit", id, "--remove-ac", String(index)],
  /** Replaces every criterion, in order; a text left unchanged keeps its tick. */
  setCriteria: (id, texts2) => [
    "task",
    "edit",
    id,
    ...texts2.flatMap((text2) => ["--acceptance-criteria", text2])
  ]
};
function classify(stderr) {
  return /no backlog(\.md)? project found|backlog init/i.test(stderr) ? "not-initialized" : "failed";
}
function errorLine(stderr, fallback) {
  const line = stderr.split(/\r?\n/).map((one) => one.trim()).find((one) => one !== "" && !/^warning:/i.test(one));
  return line ?? fallback;
}
function parseList(stdout, fallback) {
  const list = stdout.trim().replace(/^\[|\]$/g, "").split(",").map((one) => one.trim().replace(/^["']|["']$/g, "").trim()).filter((one) => one !== "" && one !== "undefined" && one !== "null");
  return list.length > 0 ? list : fallback;
}
var parseStatuses = (stdout) => parseList(stdout, DEFAULT_STATUSES);
var parsePriorities = (stdout) => parseList(stdout, DEFAULT_PRIORITIES);
function createdId(stdout) {
  return /Created task (\S+)/.exec(stdout)?.[1];
}
var text = (value2) => typeof value2 === "string" ? value2 : null;
var count = (value2) => typeof value2 === "number" ? value2 : 0;
function toSummary(raw) {
  return {
    id: String(raw.id),
    title: text(raw.title) ?? "",
    status: text(raw.status) ?? "",
    priority: text(raw.priority),
    labels: Array.isArray(raw.labels) ? raw.labels.map(String) : [],
    parentTaskId: typeof raw.parentTaskId === "string" ? raw.parentTaskId : null,
    references: Array.isArray(raw.references) ? raw.references.map(String) : [],
    acceptanceCriteriaCompleted: count(raw.acceptanceCriteriaCompleted),
    acceptanceCriteriaCount: count(raw.acceptanceCriteriaCount),
    createdAt: text(raw.createdAt),
    updatedAt: text(raw.updatedAt)
  };
}
var isRecord = (value2) => typeof value2 === "object" && value2 !== null && !Array.isArray(value2);
function readTaskList(document) {
  if (!isRecord(document) || document.kind !== "task-list" || !Array.isArray(document.tasks)) {
    return void 0;
  }
  return document.tasks.filter(isRecord).filter((task) => task.id !== void 0).map(toSummary);
}
function readTaskView(document) {
  if (!isRecord(document) || document.kind !== "task-view" || !isRecord(document.task)) {
    return void 0;
  }
  const task = document.task;
  const criteria = Array.isArray(task.acceptanceCriteria) ? task.acceptanceCriteria.filter(isRecord).map((item) => ({
    index: count(item.index),
    text: text(item.text) ?? "",
    checked: item.checked === true
  })) : [];
  return {
    ...toSummary(task),
    description: text(task.description),
    acceptanceCriteria: criteria,
    implementationPlan: text(task.implementationPlan)
  };
}
function configCandidates(cwd = "", levels = 12) {
  const names = [
    "backlog.config.yml",
    "backlog.config.yaml",
    "backlog/config.yml",
    "backlog/config.yaml",
    ".backlog/config.yml",
    ".backlog/config.yaml"
  ];
  const sep = /^[A-Za-z]:\\|\\/.test(cwd) && !cwd.includes("/") ? "\\" : "/";
  const root = cwd.startsWith("/") ? "/" : "";
  const parts = cwd.split(/[\\/]+/).filter((part) => part !== "");
  const folders = [];
  if (parts.length === 0 && root === "") {
    for (let up = 0; up <= levels; up++) folders.push("../".repeat(up));
  } else {
    for (let n = parts.length; n >= 0 && folders.length <= levels; n--) {
      const folder = root + parts.slice(0, n).join(sep);
      if (folder === "" && root === "") break;
      folders.push(folder === root ? root : `${folder}${sep}`);
    }
  }
  return folders.flatMap((folder) => names.map((name) => `${folder}${sep === "/" ? name : name.replace(/\//g, sep)}`));
}

// ../hooks/i18n.ts
var plural = (n, one, many) => n === 1 ? one : many;
var enJira = {
  redmineUrl: "Jira URL",
  urlPlaceholder: "https://your-company.atlassian.net",
  redmineProject: "Project key",
  projectPlaceholder: "as in its issue keys, e.g. APP",
  badProject: "Type the project\u2019s key, as in its issue keys (APP-12 \u2192 APP).",
  modeRead: "Read only (Jira \u2192 Backlog.md)",
  apiKeySet: "API token: set.",
  apiKeyMissing: "API token: missing. Set \u201CJira API token\u201D in the plugin\u2019s settings (/plugin, or /config), and for Jira Cloud also \u201CJira email\u201D: Claude Code keeps the token in secure storage.",
  statusMapping: "Jira statuses \u2192 board columns",
  priorityMapping: "Jira priorities \u2192 Backlog.md priorities",
  modeReadHint: "Jira\u2019s changes come in; nothing is sent to Jira.",
  modeBothHint: "Changes go both ways, and new tasks are created in Jira.",
  excludedNote: (n) => `${n} ${plural(n, "task", "tasks")} that existed before the sync ${plural(n, "is", "are")} not sent to Jira.`,
  inRedmine: "Jira",
  useRemote: "Use Jira\u2019s",
  syncDone: (n) => `Jira: ${n.fromRemote} from Jira, ${n.toRemote} to Jira, ${n.conflicts} ${plural(n.conflicts, "conflict", "conflicts")}.`,
  unauthorized: "Jira refused the email or the API token (401). Check them in the plugin\u2019s settings.",
  forbidden: "Jira says this token may not do that (403).",
  noProject: (project) => `Jira has no project \u201C${project}\u201D (404), or this token cannot see it.`,
  unreachable: (detail) => `Could not reach Jira: ${detail}`,
  unexpected: (detail) => `Jira answered something unexpected: ${detail}`,
  statusNotSent: (task, status) => `${task}: no Jira status maps to \u201C${status}\u201D, so its status was not sent.`,
  priorityNotSent: (task, priority) => `${task}: no Jira priority maps to \u201C${priority}\u201D, so its priority was not sent.`,
  noMe: (task) => `${task} was not sent: Jira did not say who owns the API token, to assign it to.`,
  refused: (issue, why) => `Jira refused the change to ${issue}: ${why}`,
  syncNote: "Issues are copied into Backlog.md as tasks (with the issue\u2019s URL in their references) and kept in step field by field: title, status, priority and description. Read only never writes to Jira. Nothing is ever deleted on either side."
};
var en = {
  paneTitle: "Backlog",
  commandDescription: "Open the Backlog.md board in a side pane",
  opened: "Backlog pane opened.",
  waitingForRoom: (reason) => `Backlog pane is waiting for room (${reason}).`,
  cliMissingText: "Backlog.md CLI not found. Install it with `npm i -g backlog.md`.",
  noProjectText: "No Backlog.md project here. Run `backlog init` first.",
  listFailed: "backlog task list failed.",
  cliNotFound: "The backlog CLI was not found.",
  watchStopping: "backlog task list --watch kept stopping.",
  summaryEmpty: 'Backlog: no tasks yet. Create one with `backlog task create "Title"`.',
  summaryCount: (n) => `Backlog: ${n} ${plural(n, "task", "tasks")}`,
  summaryMore: (n) => `\u2026 ${n} more`,
  notInstalledTitle: "Backlog.md CLI not found",
  notInstalledHelp: "Install it with `npm i -g backlog.md` (or `bun add -g backlog.md`, `brew install backlog-md`), then press Retry. You can also set the full path in the plugin option **backlogPath**.",
  notInitializedTitle: "No Backlog.md project in this folder",
  notInitializedHelp: "Run `backlog init` in the project root, then press Retry.",
  failedTitle: "The live task list stopped",
  retry: "Retry",
  loadingTasks: "Loading tasks\u2026",
  loadingDetails: "Loading details\u2026",
  noTasks: "No tasks yet.",
  mostRecent: (shown, total) => `The ${shown} most recent of ${total}.`,
  boardHint: "Drag a card to another column, or click it and press \u2190/\u2192 to move it, \u2191/\u2193 to pick another, Enter to open it.",
  highPriority: "high priority",
  newTask: "+ New task",
  newTaskPlaceholder: "New task title",
  create: "Create",
  cancel: "Cancel",
  created: (id) => `Created ${id}.`,
  theTask: "the task",
  couldNotCreate: "Could not create the task.",
  back: "\u2190 Back",
  title: "Title",
  save: "Save",
  status: "Status",
  priority: "Priority",
  noPriority: "None",
  priorityName: { high: "High", medium: "Medium", low: "Low" },
  moved: (id, status) => `Moved ${id} to ${status}.`,
  couldNotMove: (id) => `Could not move ${id}.`,
  couldNotRead: (id) => `Could not read ${id}.`,
  updated: (id) => `Updated ${id}.`,
  couldNotUpdate: (id) => `Could not update ${id}.`,
  noChange: "Nothing changed.",
  work: "Work on this task",
  editWithClaude: "Edit with Claude",
  workPrompt: (id) => `Work on ${id} only. Research the codebase and write an implementation plan in the task. Wait for my approval before coding.`,
  editPrompt: (id) => `Update ${id}: `,
  draftReady: (id) => `Draft for ${id} is in the prompt box. Review it, then press Enter to send.`,
  editReady: (id) => `"Update ${id}" is in the prompt box. Say what to change, then press Enter.`,
  draftRejected: (text2) => `The prompt box did not take the draft. Copy it instead: ${text2}`,
  description: "Description",
  plan: "Implementation plan",
  criteria: "Acceptance criteria",
  none: "None.",
  edit: "Edit",
  remove: "Delete",
  confirmRemove: (index) => `Delete criterion ${index}?`,
  keep: "Keep",
  newCriterion: "New criterion",
  add: "Add",
  multilineHint: "Enter saves. Shift+Enter (or \\ then Enter) starts a new line.",
  openInEditor: "Open in editor",
  editorHint: "Opens the text in your editor (`backlog config get defaultEditor`, else VISUAL or EDITOR). The editor must stay open until you close the file, for example `code --wait`.",
  editorWaiting: "Waiting for the editor. Save and close the file to apply the change.",
  noEditor: 'No editor is set. Run `backlog config set defaultEditor "code --wait"`, or set VISUAL or EDITOR.',
  editorFailed: (detail) => `The editor did not finish: ${detail}`,
  manageStatuses: "Statuses\u2026",
  statusesTitle: "Statuses",
  taskCount: (n) => n === 0 ? "no tasks" : `${n} ${plural(n, "task", "tasks")}`,
  finalTag: "final",
  closedTag: "closed",
  defaultTag: "new tasks start here",
  newStatus: "New status name",
  position: "Position",
  atStart: "At the start",
  after: (status) => `After ${status}`,
  statusAdded: (status) => `Added the status ${status}.`,
  statusRemoved: (status) => `Deleted the status ${status}.`,
  confirmRemoveStatus: (status) => `Delete the status ${status}?`,
  statusProblem: {
    empty: "Type a name for the status.",
    comma: "A status name cannot hold a comma, a quote or a line break.",
    duplicate: "There is already a status with that name.",
    "too-long": "A status name can be 40 characters at most."
  },
  cannotRemoveDefault: (status) => `${status} is the status new tasks start in. Change it first with \`backlog config set defaultStatus <status>\`.`,
  cannotRemoveLast: "A project needs at least two statuses.",
  configNotFound: "Could not find the Backlog.md config (backlog/config.yml).",
  configUnreadable: "The config has no statuses line the pane can rewrite. Edit it by hand.",
  configMismatch: "Backlog.md did not read the new statuses, so the config was put back as it was.",
  statusesNote: "Backlog.md has no command to change statuses, so the pane rewrites only the statuses line of its config and then checks that Backlog.md reads it. Task counts leave out drafts and archived tasks.",
  closedHint: "A closed status is folded and dim, and \u25C0/\u25B6 and the board\u2019s arrow keys skip it. Colours and closed statuses are kept for this project only.",
  colour: "Colour",
  closedCheck: "Closed",
  autoColour: "Automatic",
  colourNames: {
    suggestion: "Blue",
    ide: "Steel blue",
    planMode: "Teal",
    success: "Green",
    warning: "Amber",
    claude: "Orange",
    error: "Red",
    merged: "Purple",
    permission: "Lavender",
    inactive: "Grey"
  },
  integration: "Integration\u2026",
  integrationTitle: "Integration",
  tracker: "Tracker",
  noTracker: "None",
  trackerRedmine: "Redmine (API)",
  trackerCsv: "Excel / CSV (Redmine export)",
  csvFile: "CSV file",
  csvPlaceholder: "C:\\Users\\you\\Downloads\\issues.csv",
  csvUrl: "Redmine URL (optional)",
  csvUrlHint: "With it, each task links to its issue in Redmine.",
  csvReadOnly: "Read only: the file is read when you press Sync now, and nothing is written to it or to Redmine.",
  csvHow: "In Redmine: Issues \u2192 CSV (at the bottom) \u2192 tick Description \u2192 Export. Save it over this file each time.",
  csvNote: "The file\u2019s issues are copied into Backlog.md as tasks and kept in step field by field: title, status, priority and description. Nothing is ever written to the file or to Redmine, and nothing is deleted. A field changed both in the file and in Backlog.md is a conflict you settle.",
  badFile: "Type the path of the CSV file Redmine exported.",
  fileUnreadable: (path7, why) => `Could not read ${path7}: ${why}`,
  csvColumns: (headers2) => `This is not an issue export from Redmine: it has no \u201C#\u201D and \u201CSubject\u201D columns${headers2 ? ` (it has: ${headers2})` : ""}.`,
  csvMissing: (fields) => `The file has no column for: ${fields}. Those are left alone.`,
  csvDone: (rows, changed, conflicts) => `CSV: ${rows} ${plural(rows, "issue", "issues")} read, ${changed} ${plural(changed, "task", "tasks")} created or updated, ${conflicts} ${plural(conflicts, "conflict", "conflicts")}.`,
  inFile: "The file",
  useFile: "Use the file\u2019s",
  redmineUrl: "Redmine URL",
  urlPlaceholder: "https://redmine.example.com",
  redmineProject: "Project identifier",
  projectPlaceholder: "as in the project\u2019s URL, e.g. my-app",
  mode: "Mode",
  modeRead: "Read only (Redmine \u2192 Backlog.md)",
  modeBoth: "Both ways",
  scope: "Issues",
  scopeAll: "All of the project",
  scopeMine: "Only those assigned to me",
  mineShort: "only mine",
  viewAll: "View: all",
  viewMine: (n) => `View: only mine${n > 0 ? ` (${n} hidden)` : ""}`,
  allHidden: "No task of yours here. Press \u201CView: only mine\u201D to see them all.",
  every: "Sync",
  manualOnly: "Only with the button",
  everyMinutes: (n) => `Every ${n} min`,
  apiKeySet: "API key: set.",
  apiKeyMissing: "API key: missing. Set \u201CRedmine API key\u201D in the plugin\u2019s settings (/plugin, or /config): Claude Code keeps it in secure storage.",
  syncNow: "Sync now",
  syncing: "Syncing\u2026",
  disconnect: "Disconnect",
  disconnected: "Disconnected. The tasks stay in Backlog.md; nothing was deleted.",
  lastSync: (time) => `Last sync: ${time}`,
  notSynced: "Not synced yet.",
  statusMapping: "Redmine statuses \u2192 board columns",
  priorityMapping: "Redmine priorities \u2192 Backlog.md priorities",
  statusMappingCsv: "Statuses in the file \u2192 board columns",
  priorityMappingCsv: "Priorities in the file \u2192 Backlog.md priorities",
  sectionSource: "Source",
  sectionHow: "How it syncs",
  noTrackerIntro: "Pick a tracker to bring its issues into this board as tasks.",
  howItWorks: "How does it work?",
  modeReadHint: "Redmine\u2019s changes come in; nothing is sent to Redmine.",
  modeBothHint: "Changes go both ways, and new tasks are created in Redmine.",
  intervalHint: "Only while this pane is open.",
  textFormatHint: "How your Redmine writes descriptions; here they are shown in Markdown.",
  structureHint: "Epic, User story\u2026 as a label; stories and tasks as subtasks of their parent.",
  leaveAlone: "\u2014 (left alone)",
  mappingLater: "The status and priority mappings show after the first sync.",
  excludedNote: (n) => `${n} ${plural(n, "task", "tasks")} that existed before the sync ${plural(n, "is", "are")} not sent to Redmine.`,
  includeOld: "Send them too",
  conflictsTitle: "Conflicts",
  conflictLine: (task, field) => `${task}: the ${field} changed on both sides.`,
  inRedmine: "Redmine",
  inBacklog: "Backlog.md",
  useRemote: "Use Redmine\u2019s",
  useLocal: "Use Backlog.md\u2019s",
  fieldNames: { title: "title", status: "status", priority: "priority", description: "description" },
  empty: "(empty)",
  syncDone: (n) => `Redmine: ${n.fromRemote} from Redmine, ${n.toRemote} to Redmine, ${n.conflicts} ${plural(n.conflicts, "conflict", "conflicts")}.`,
  syncLine: (tracker, mode, time, conflicts) => `${tracker} \xB7 ${mode}${time ? ` \xB7 ${time}` : ""}${conflicts > 0 ? ` \xB7 ${conflicts} ${plural(conflicts, "conflict", "conflicts")}` : ""}`,
  readOnlyShort: "read only",
  bothShort: "both ways",
  badUrl: "Type the server\u2019s URL, starting with https:// (or http://).",
  badProject: "Type the project\u2019s identifier, as in its URL.",
  unauthorized: "Redmine refused the API key (401). Check it in the plugin\u2019s settings.",
  forbidden: "Redmine says this key may not do that (403).",
  noProject: (project) => `Redmine has no project \u201C${project}\u201D (404), or this key cannot see it.`,
  unreachable: (detail) => `Could not reach Redmine: ${detail}`,
  unexpected: (detail) => `Redmine answered something unexpected: ${detail}`,
  statusNotSent: (task, status) => `${task}: no Redmine status maps to \u201C${status}\u201D, so its status was not sent.`,
  priorityNotSent: (task, priority) => `${task}: no Redmine priority maps to \u201C${priority}\u201D, so its priority was not sent.`,
  noMe: (task) => `${task} was not sent: Redmine did not say who owns the API key, to assign it to.`,
  refused: (issue, why) => `Redmine refused the change to #${issue}: ${why}`,
  localFailed: (task, why) => `${task} could not be updated: ${why}`,
  syncNote: "Issues are copied into Backlog.md as tasks (with the issue\u2019s URL in their references) and kept in step field by field: title, status, priority and description. Read only never writes to Redmine. Nothing is ever deleted on either side.",
  noneYet: "None yet.",
  addCriterion: "+ Add criterion",
  insideOf: (id, title) => `inside ${id}${title ? ` \u201C${title}\u201D` : ""}`,
  labelsLine: (labels) => `Labels: ${labels}`,
  readOnlyHint: (tracker) => `Read only: what you change here is not sent to ${tracker}.`,
  bothWaysHint: (tracker) => `Synced both ways: your changes go to ${tracker} on the next sync.`,
  trackerJira: "Jira (API)",
  textFormat: "Text format in Redmine",
  structure: "Types and parents",
  structureOn: "Type as a label; new tasks under their parent",
  structureOff: "Leave them out",
  issueType: "Issue type for new tasks",
  issueTypeAuto: "Task, or the first",
  noTransition: (task, status) => `${task}: its Jira workflow has no transition to \u201C${status}\u201D from where the issue is, so its status was not sent.`,
  emailMissing: "Jira Cloud needs your account\u2019s email too: set \u201CJira email\u201D in the plugin\u2019s settings.",
  jira: enJira
};
var es = {
  paneTitle: "Backlog",
  commandDescription: "Abre el tablero de Backlog.md en un panel lateral",
  opened: "Panel de Backlog abierto.",
  waitingForRoom: (reason) => `El panel de Backlog espera a tener sitio (${reason}).`,
  cliMissingText: "No se encontr\xF3 la CLI de Backlog.md. Inst\xE1lala con `npm i -g backlog.md`.",
  noProjectText: "Aqu\xED no hay ning\xFAn proyecto de Backlog.md. Ejecuta antes `backlog init`.",
  listFailed: "Fall\xF3 backlog task list.",
  cliNotFound: "No se encontr\xF3 la CLI de backlog.",
  watchStopping: "backlog task list --watch se deten\xEDa una y otra vez.",
  summaryEmpty: 'Backlog: todav\xEDa no hay tareas. Crea una con `backlog task create "T\xEDtulo"`.',
  summaryCount: (n) => `Backlog: ${n} ${plural(n, "tarea", "tareas")}`,
  summaryMore: (n) => `\u2026 ${n} m\xE1s`,
  notInstalledTitle: "No se encontr\xF3 la CLI de Backlog.md",
  notInstalledHelp: "Inst\xE1lala con `npm i -g backlog.md` (o `bun add -g backlog.md`, `brew install backlog-md`) y pulsa Reintentar. Tambi\xE9n puedes indicar la ruta completa en la opci\xF3n **backlogPath** del plugin.",
  notInitializedTitle: "No hay ning\xFAn proyecto de Backlog.md en esta carpeta",
  notInitializedHelp: "Ejecuta `backlog init` en la ra\xEDz del proyecto y pulsa Reintentar.",
  failedTitle: "La lista de tareas en vivo se detuvo",
  retry: "Reintentar",
  loadingTasks: "Cargando tareas\u2026",
  loadingDetails: "Cargando detalles\u2026",
  noTasks: "Todav\xEDa no hay tareas.",
  mostRecent: (shown, total) => `Las ${shown} m\xE1s recientes de ${total}.`,
  boardHint: "Arrastra una tarjeta a otra columna, o haz clic en ella y pulsa \u2190/\u2192 para moverla, \u2191/\u2193 para elegir otra, Enter para abrirla.",
  highPriority: "prioridad alta",
  newTask: "+ Nueva tarea",
  newTaskPlaceholder: "T\xEDtulo de la nueva tarea",
  create: "Crear",
  cancel: "Cancelar",
  created: (id) => `Creada ${id}.`,
  theTask: "la tarea",
  couldNotCreate: "No se pudo crear la tarea.",
  back: "\u2190 Volver",
  title: "T\xEDtulo",
  save: "Guardar",
  status: "Estado",
  priority: "Prioridad",
  noPriority: "Ninguna",
  priorityName: { high: "Alta", medium: "Media", low: "Baja" },
  moved: (id, status) => `${id} movida a ${status}.`,
  couldNotMove: (id) => `No se pudo mover ${id}.`,
  couldNotRead: (id) => `No se pudo leer ${id}.`,
  updated: (id) => `${id} actualizada.`,
  couldNotUpdate: (id) => `No se pudo actualizar ${id}.`,
  noChange: "No ha cambiado nada.",
  work: "Trabajar en esta tarea",
  editWithClaude: "Editar con Claude",
  workPrompt: (id) => `Trabaja solo en ${id}. Investiga el c\xF3digo y escribe un plan de implementaci\xF3n en la tarea. Espera mi aprobaci\xF3n antes de programar.`,
  editPrompt: (id) => `Actualiza ${id}: `,
  draftReady: (id) => `El borrador para ${id} est\xE1 en el cuadro del prompt. Rev\xEDsalo y pulsa Enter para enviarlo.`,
  editReady: (id) => `"Actualiza ${id}" est\xE1 en el cuadro del prompt. Di qu\xE9 cambiar y pulsa Enter.`,
  draftRejected: (text2) => `El cuadro del prompt no acept\xF3 el borrador. C\xF3pialo: ${text2}`,
  description: "Descripci\xF3n",
  plan: "Plan de implementaci\xF3n",
  criteria: "Criterios de aceptaci\xF3n",
  none: "Ninguno.",
  edit: "Editar",
  remove: "Eliminar",
  confirmRemove: (index) => `\xBFEliminar el criterio ${index}?`,
  keep: "Conservar",
  newCriterion: "Nuevo criterio",
  add: "A\xF1adir",
  multilineHint: "Enter guarda. May\xFAs+Enter (o \\ y luego Enter) empieza una l\xEDnea nueva.",
  openInEditor: "Abrir en el editor",
  editorHint: "Abre el texto en tu editor (`backlog config get defaultEditor`, si no VISUAL o EDITOR). El editor debe quedarse abierto hasta que cierres el archivo, por ejemplo `code --wait`.",
  editorWaiting: "Esperando al editor. Guarda y cierra el archivo para aplicar el cambio.",
  noEditor: 'No hay ning\xFAn editor configurado. Ejecuta `backlog config set defaultEditor "code --wait"`, o define VISUAL o EDITOR.',
  editorFailed: (detail) => `El editor no termin\xF3: ${detail}`,
  manageStatuses: "Estados\u2026",
  statusesTitle: "Estados",
  taskCount: (n) => n === 0 ? "sin tareas" : `${n} ${plural(n, "tarea", "tareas")}`,
  finalTag: "final",
  closedTag: "cerrado",
  defaultTag: "las tareas nuevas empiezan aqu\xED",
  newStatus: "Nombre del nuevo estado",
  position: "Posici\xF3n",
  atStart: "Al principio",
  after: (status) => `Despu\xE9s de ${status}`,
  statusAdded: (status) => `Estado ${status} a\xF1adido.`,
  statusRemoved: (status) => `Estado ${status} eliminado.`,
  confirmRemoveStatus: (status) => `\xBFEliminar el estado ${status}?`,
  statusProblem: {
    empty: "Escribe un nombre para el estado.",
    comma: "El nombre de un estado no puede tener comas, comillas ni saltos de l\xEDnea.",
    duplicate: "Ya hay un estado con ese nombre.",
    "too-long": "El nombre de un estado puede tener 40 caracteres como m\xE1ximo."
  },
  cannotRemoveDefault: (status) => `${status} es el estado en el que empiezan las tareas nuevas. C\xE1mbialo antes con \`backlog config set defaultStatus <estado>\`.`,
  cannotRemoveLast: "Un proyecto necesita al menos dos estados.",
  configNotFound: "No se encontr\xF3 la configuraci\xF3n de Backlog.md (backlog/config.yml).",
  configUnreadable: "La configuraci\xF3n no tiene una l\xEDnea de estados que el panel pueda reescribir. Ed\xEDtala a mano.",
  configMismatch: "Backlog.md no ley\xF3 los estados nuevos, as\xED que la configuraci\xF3n se dej\xF3 como estaba.",
  statusesNote: "Backlog.md no tiene un comando para cambiar los estados, as\xED que el panel reescribe solo la l\xEDnea de estados de su configuraci\xF3n y despu\xE9s comprueba que Backlog.md la lee. Los recuentos no incluyen borradores ni tareas archivadas.",
  closedHint: "Un estado cerrado sale plegado y atenuado, y \u25C0/\u25B6 y las flechas del tablero se lo saltan. Los colores y los estados cerrados se guardan solo para este proyecto.",
  colour: "Color",
  closedCheck: "Cerrado",
  autoColour: "Autom\xE1tico",
  colourNames: {
    suggestion: "Azul",
    ide: "Azul acero",
    planMode: "Verde azulado",
    success: "Verde",
    warning: "\xC1mbar",
    claude: "Naranja",
    error: "Rojo",
    merged: "Morado",
    permission: "Lavanda",
    inactive: "Gris"
  },
  integration: "Integraci\xF3n\u2026",
  integrationTitle: "Integraci\xF3n",
  tracker: "Gestor",
  noTracker: "Ninguno",
  trackerRedmine: "Redmine (API)",
  trackerCsv: "Excel / CSV (exportaci\xF3n de Redmine)",
  csvFile: "Archivo CSV",
  csvPlaceholder: "C:\\Users\\t\xFA\\Downloads\\issues.csv",
  csvUrl: "URL de Redmine (opcional)",
  csvUrlHint: "Si la pones, cada tarea enlaza a su petici\xF3n en Redmine.",
  csvReadOnly: "Solo lectura: el archivo se lee al pulsar Sincronizar ahora, y no se escribe nada en \xE9l ni en Redmine.",
  csvHow: "En Redmine: Peticiones \u2192 CSV (abajo) \u2192 marca Descripci\xF3n \u2192 Exportar. Gu\xE1rdalo siempre sobre este archivo.",
  csvNote: "Las peticiones del archivo se copian en Backlog.md como tareas y se mantienen al d\xEDa campo a campo: t\xEDtulo, estado, prioridad y descripci\xF3n. Nunca se escribe nada en el archivo ni en Redmine, y nunca se borra nada. Un campo cambiado en el archivo y en Backlog.md es un conflicto que resuelves t\xFA.",
  badFile: "Escribe la ruta del archivo CSV que export\xF3 Redmine.",
  fileUnreadable: (path7, why) => `No se pudo leer ${path7}: ${why}`,
  csvColumns: (headers2) => `Esto no es una exportaci\xF3n de peticiones de Redmine: no tiene las columnas \xAB#\xBB y \xABAsunto\xBB${headers2 ? ` (tiene: ${headers2})` : ""}.`,
  csvMissing: (fields) => `El archivo no tiene columna para: ${fields}. Eso no se toca.`,
  csvDone: (rows, changed, conflicts) => `CSV: ${rows} ${plural(rows, "petici\xF3n le\xEDda", "peticiones le\xEDdas")}, ${changed} ${plural(changed, "tarea creada o actualizada", "tareas creadas o actualizadas")}, ${conflicts} ${plural(conflicts, "conflicto", "conflictos")}.`,
  inFile: "El archivo",
  useFile: "Usar el del archivo",
  redmineUrl: "URL de Redmine",
  urlPlaceholder: "https://redmine.ejemplo.com",
  redmineProject: "Identificador del proyecto",
  projectPlaceholder: "como en la URL del proyecto, p. ej. mi-app",
  mode: "Modo",
  modeRead: "Solo lectura (Redmine \u2192 Backlog.md)",
  modeBoth: "Bidireccional",
  scope: "Peticiones",
  scopeAll: "Todas las del proyecto",
  scopeMine: "Solo las asignadas a m\xED",
  mineShort: "solo m\xEDas",
  viewAll: "Ver: todas",
  viewMine: (n) => `Ver: solo m\xEDas${n > 0 ? ` (${n} ocultas)` : ""}`,
  allHidden: "Aqu\xED no hay tareas tuyas. Pulsa \xABVer: solo m\xEDas\xBB para verlas todas.",
  every: "Sincronizar",
  manualOnly: "Solo con el bot\xF3n",
  everyMinutes: (n) => `Cada ${n} min`,
  apiKeySet: "Clave de API: configurada.",
  apiKeyMissing: "Clave de API: falta. Ponla en \xABRedmine API key\xBB en los ajustes del plugin (/plugin, o /config): Claude Code la guarda en el almac\xE9n seguro.",
  syncNow: "Sincronizar ahora",
  syncing: "Sincronizando\u2026",
  disconnect: "Desconectar",
  disconnected: "Desconectado. Las tareas siguen en Backlog.md; no se ha borrado nada.",
  lastSync: (time) => `\xDAltima sincronizaci\xF3n: ${time}`,
  notSynced: "A\xFAn no se ha sincronizado.",
  statusMapping: "Estados de Redmine \u2192 columnas del tablero",
  priorityMapping: "Prioridades de Redmine \u2192 prioridades de Backlog.md",
  statusMappingCsv: "Estados del archivo \u2192 columnas del tablero",
  priorityMappingCsv: "Prioridades del archivo \u2192 prioridades de Backlog.md",
  sectionSource: "Origen",
  sectionHow: "C\xF3mo se sincroniza",
  noTrackerIntro: "Elige un gestor para traer sus peticiones a este tablero como tareas.",
  howItWorks: "\xBFC\xF3mo funciona?",
  modeReadHint: "Llegan los cambios de Redmine; no se env\xEDa nada a Redmine.",
  modeBothHint: "Los cambios van en los dos sentidos, y las tareas nuevas se crean en Redmine.",
  intervalHint: "Solo mientras este panel est\xE1 abierto.",
  textFormatHint: "C\xF3mo escribe tu Redmine las descripciones; aqu\xED se ven en Markdown.",
  structureHint: "\xC9pica, Historia de usuario\u2026 como etiqueta; historias y tareas como subtareas de su padre.",
  leaveAlone: "\u2014 (sin tocar)",
  mappingLater: "La correspondencia de estados y prioridades aparece tras la primera sincronizaci\xF3n.",
  excludedNote: (n) => `${n} ${plural(n, "tarea que ya exist\xEDa", "tareas que ya exist\xEDan")} antes de la sincronizaci\xF3n no se ${plural(n, "env\xEDa", "env\xEDan")} a Redmine.`,
  includeOld: "Enviarlas tambi\xE9n",
  conflictsTitle: "Conflictos",
  conflictLine: (task, field) => `${task}: ${field === "prioridad" || field === "descripci\xF3n" ? "la" : "el"} ${field} cambi\xF3 en los dos lados.`,
  inRedmine: "Redmine",
  inBacklog: "Backlog.md",
  useRemote: "Usar el de Redmine",
  useLocal: "Usar el de Backlog.md",
  fieldNames: { title: "t\xEDtulo", status: "estado", priority: "prioridad", description: "descripci\xF3n" },
  empty: "(vac\xEDo)",
  syncDone: (n) => `Redmine: ${n.fromRemote} desde Redmine, ${n.toRemote} hacia Redmine, ${n.conflicts} ${plural(n.conflicts, "conflicto", "conflictos")}.`,
  syncLine: (tracker, mode, time, conflicts) => `${tracker} \xB7 ${mode}${time ? ` \xB7 ${time}` : ""}${conflicts > 0 ? ` \xB7 ${conflicts} ${plural(conflicts, "conflicto", "conflictos")}` : ""}`,
  readOnlyShort: "solo lectura",
  bothShort: "bidireccional",
  badUrl: "Escribe la URL del servidor, empezando por https:// (o http://).",
  badProject: "Escribe el identificador del proyecto, como aparece en su URL.",
  unauthorized: "Redmine rechaz\xF3 la clave de API (401). Rev\xEDsala en los ajustes del plugin.",
  forbidden: "Redmine dice que esta clave no puede hacer eso (403).",
  noProject: (project) => `Redmine no tiene el proyecto \xAB${project}\xBB (404), o esta clave no puede verlo.`,
  unreachable: (detail) => `No se pudo conectar con Redmine: ${detail}`,
  unexpected: (detail) => `Redmine respondi\xF3 algo inesperado: ${detail}`,
  statusNotSent: (task, status) => `${task}: ning\xFAn estado de Redmine corresponde a \xAB${status}\xBB, as\xED que su estado no se envi\xF3.`,
  priorityNotSent: (task, priority) => `${task}: ninguna prioridad de Redmine corresponde a \xAB${priority}\xBB, as\xED que su prioridad no se envi\xF3.`,
  noMe: (task) => `${task} no se envi\xF3: Redmine no dijo de qui\xE9n es la clave de API, para asign\xE1rsela.`,
  refused: (issue, why) => `Redmine rechaz\xF3 el cambio en #${issue}: ${why}`,
  localFailed: (task, why) => `No se pudo actualizar ${task}: ${why}`,
  syncNote: "Las peticiones se copian en Backlog.md como tareas (con la URL de la petici\xF3n en sus referencias) y se mantienen al d\xEDa campo a campo: t\xEDtulo, estado, prioridad y descripci\xF3n. Solo lectura nunca escribe en Redmine. Nunca se borra nada en ning\xFAn lado.",
  noneYet: "Ninguno todav\xEDa.",
  addCriterion: "+ A\xF1adir criterio",
  insideOf: (id, title) => `dentro de ${id}${title ? ` \xAB${title}\xBB` : ""}`,
  labelsLine: (labels) => `Etiquetas: ${labels}`,
  readOnlyHint: (tracker) => `Solo lectura: lo que cambies aqu\xED no se env\xEDa a ${tracker}.`,
  bothWaysHint: (tracker) => `Bidireccional: tus cambios se env\xEDan a ${tracker} en la siguiente sincronizaci\xF3n.`,
  trackerJira: "Jira (API)",
  textFormat: "Formato del texto en Redmine",
  structure: "Tipos y padres",
  structureOn: "Tipo como etiqueta; tareas nuevas bajo su padre",
  structureOff: "No usarlos",
  issueType: "Tipo de incidencia para las tareas nuevas",
  issueTypeAuto: "Tarea, o la primera",
  noTransition: (task, status) => `${task}: el flujo de trabajo de Jira no tiene transici\xF3n a \xAB${status}\xBB desde donde est\xE1 la incidencia, as\xED que su estado no se envi\xF3.`,
  emailMissing: "Jira Cloud tambi\xE9n necesita el email de tu cuenta: pon \xABJira email\xBB en los ajustes del plugin.",
  jira: {
    redmineUrl: "URL de Jira",
    urlPlaceholder: "https://tu-empresa.atlassian.net",
    redmineProject: "Clave del proyecto",
    projectPlaceholder: "la de sus incidencias, p. ej. APP",
    badProject: "Escribe la clave del proyecto, la de sus incidencias (APP-12 \u2192 APP).",
    modeRead: "Solo lectura (Jira \u2192 Backlog.md)",
    apiKeySet: "Token de API: configurado.",
    apiKeyMissing: "Token de API: falta. Pon \xABJira API token\xBB en los ajustes del plugin (/plugin, o /config), y para Jira Cloud tambi\xE9n \xABJira email\xBB: Claude Code guarda el token en el almac\xE9n seguro.",
    statusMapping: "Estados de Jira \u2192 columnas del tablero",
    priorityMapping: "Prioridades de Jira \u2192 prioridades de Backlog.md",
    modeReadHint: "Llegan los cambios de Jira; no se env\xEDa nada a Jira.",
    modeBothHint: "Los cambios van en los dos sentidos, y las tareas nuevas se crean en Jira.",
    excludedNote: (n) => `${n} ${plural(n, "tarea que ya exist\xEDa", "tareas que ya exist\xEDan")} antes de la sincronizaci\xF3n no se ${plural(n, "env\xEDa", "env\xEDan")} a Jira.`,
    inRedmine: "Jira",
    useRemote: "Usar el de Jira",
    syncDone: (n) => `Jira: ${n.fromRemote} desde Jira, ${n.toRemote} a Jira, ${n.conflicts} ${plural(n.conflicts, "conflicto", "conflictos")}.`,
    unauthorized: "Jira rechaz\xF3 el email o el token de API (401). Rev\xEDsalos en los ajustes del plugin.",
    forbidden: "Jira dice que este token no puede hacer eso (403).",
    noProject: (project) => `Jira no tiene el proyecto \xAB${project}\xBB (404), o este token no puede verlo.`,
    unreachable: (detail) => `No se pudo conectar con Jira: ${detail}`,
    unexpected: (detail) => `Jira respondi\xF3 algo inesperado: ${detail}`,
    statusNotSent: (task, status) => `${task}: ning\xFAn estado de Jira corresponde a \xAB${status}\xBB, as\xED que su estado no se envi\xF3.`,
    priorityNotSent: (task, priority) => `${task}: ninguna prioridad de Jira corresponde a \xAB${priority}\xBB, as\xED que su prioridad no se envi\xF3.`,
    noMe: (task) => `${task} no se envi\xF3: Jira no dijo de qui\xE9n es el token de API, para asign\xE1rsela.`,
    refused: (issue, why) => `Jira rechaz\xF3 el cambio en ${issue}: ${why}`,
    syncNote: "Las incidencias se copian en Backlog.md como tareas (con la URL de la incidencia en sus referencias) y se mantienen al d\xEDa campo a campo: t\xEDtulo, estado, prioridad y descripci\xF3n. Solo lectura nunca escribe en Jira. Nunca se borra nada en ning\xFAn lado."
  }
};
var tables = { en, es };
function strings(language) {
  return tables[language];
}
var fold = (text2) => text2.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
function languageFromSetting(value2) {
  if (typeof value2 !== "string" || value2.trim() === "") return void 0;
  const text2 = fold(value2);
  return /^es\b|^es[-_]|spanish|espanol|castellano/.test(text2) ? "es" : "en";
}
function languageFromLocale(value2) {
  if (!value2) return void 0;
  const code = value2.trim().split(/[_.@-]/)[0]?.toLowerCase() ?? "";
  if (code === "" || code === "c" || code === "posix") return void 0;
  return code === "es" ? "es" : "en";
}
function detectLanguage(sources) {
  if (sources.option === "en" || sources.option === "es") return sources.option;
  return languageFromSetting(sources.setting) ?? languageFromLocale(sources.lcAll) ?? languageFromLocale(sources.lcMessages) ?? languageFromLocale(sources.lang) ?? languageFromLocale(sources.intl) ?? "en";
}

// ../hooks/redmine.ts
var isRecord2 = (value2) => typeof value2 === "object" && value2 !== null && !Array.isArray(value2);
var parse = (text2) => {
  try {
    return JSON.parse(text2);
  } catch {
    return void 0;
  }
};
function normalizeUrl(text2) {
  const trimmed = text2.trim().replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return void 0;
    return trimmed;
  } catch {
    return void 0;
  }
}
var issueUrl = (base, id) => `${base}/issues/${id}`;
function issueIdOf(base, url) {
  const match = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/issues/(\\d+)$`).exec(url.trim());
  return match ? Number(match[1]) : void 0;
}
var PAGE = 100;
var urls = {
  /** Every issue of the project, open and closed, not its subprojects', by id; or only the key owner's. */
  issues: (base, project, offset, onlyMine = false) => `${base}/issues.json?project_id=${encodeURIComponent(project)}&subproject_id=!*&status_id=*${onlyMine ? "&assigned_to_id=me" : ""}&sort=id&limit=${PAGE}&offset=${offset}`,
  currentUser: (base) => `${base}/users/current.json?include=groups`,
  project: (base, project) => `${base}/projects/${encodeURIComponent(project)}.json`,
  statuses: (base) => `${base}/issue_statuses.json`,
  priorities: (base) => `${base}/enumerations/issue_priorities.json`,
  issue: (base, id) => `${base}/issues/${id}.json`,
  create: (base) => `${base}/issues.json`
};
var headers = (key, body = false) => ({
  "X-Redmine-API-Key": key,
  Accept: "application/json",
  ...body ? { "Content-Type": "application/json" } : {}
});
function readIssues(text2) {
  const doc = parse(text2);
  if (!isRecord2(doc) || !Array.isArray(doc.issues)) return void 0;
  const issues = doc.issues.filter(isRecord2).flatMap((raw) => {
    const status = isRecord2(raw.status) ? raw.status : {};
    const priority = isRecord2(raw.priority) ? raw.priority : {};
    const assignee = isRecord2(raw.assigned_to) ? raw.assigned_to : {};
    const tracker = isRecord2(raw.tracker) ? raw.tracker : {};
    const parent = isRecord2(raw.parent) ? raw.parent : {};
    if (typeof raw.id !== "number" || typeof status.id !== "number") return [];
    return [
      {
        id: raw.id,
        subject: typeof raw.subject === "string" ? raw.subject : "",
        description: typeof raw.description === "string" ? raw.description : "",
        statusId: status.id,
        priorityId: typeof priority.id === "number" ? priority.id : null,
        assigneeId: typeof assignee.id === "number" ? assignee.id : null,
        ...typeof tracker.name === "string" ? { type: tracker.name } : {},
        ...typeof parent.id === "number" ? { parentId: parent.id } : {}
      }
    ];
  });
  return { issues, total: typeof doc.total_count === "number" ? doc.total_count : issues.length };
}
function readStatuses(text2) {
  const doc = parse(text2);
  if (!isRecord2(doc) || !Array.isArray(doc.issue_statuses)) return void 0;
  return doc.issue_statuses.filter(isRecord2).filter((raw) => typeof raw.id === "number" && typeof raw.name === "string").map((raw) => ({ id: raw.id, name: raw.name, isClosed: raw.is_closed === true }));
}
function readPriorities(text2) {
  const doc = parse(text2);
  if (!isRecord2(doc) || !Array.isArray(doc.issue_priorities)) return void 0;
  return doc.issue_priorities.filter(isRecord2).filter((raw) => typeof raw.id === "number" && typeof raw.name === "string").map((raw) => ({ id: raw.id, name: raw.name, isDefault: raw.is_default === true }));
}
function readCreated(text2) {
  const doc = parse(text2);
  return isRecord2(doc) && isRecord2(doc.issue) && typeof doc.issue.id === "number" ? doc.issue.id : void 0;
}
function readCurrentUser(text2) {
  const doc = parse(text2);
  if (!isRecord2(doc) || !isRecord2(doc.user) || typeof doc.user.id !== "number") return void 0;
  const groups = Array.isArray(doc.user.groups) ? doc.user.groups.filter(isRecord2).map((group) => group.id) : [];
  return [doc.user.id, ...groups.filter((id) => typeof id === "number")];
}
function readError(status, text2) {
  const doc = parse(text2);
  if (isRecord2(doc) && Array.isArray(doc.errors) && doc.errors.length > 0) return doc.errors.map(String).join("; ");
  return `HTTP ${status}`;
}
var fold2 = (text2) => text2.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
var ACTIVE = /progress|curso|progreso|doing|working|feedback|resolv|resuelt|review|revision/;
var LOW = /^(low|lowest|baja?|bajo|minor|menor|trivial)$/;
var NORMAL = /^(normal|medium|media|medio)$/;
var HIGH = /^(high|highest|alta?|alto|urgent|urgente|immediate|inmediata|critical|critica|blocker|bloqueante|major|mayor)$/;
function defaultStatusMap(redmine, statuses) {
  const map = {};
  const final = statuses[statuses.length - 1] ?? "";
  const active = statuses.find((one) => ACTIVE.test(fold2(one))) ?? statuses[1] ?? statuses[0] ?? "";
  for (const status of redmine) {
    const named = statuses.find((one) => fold2(one) === fold2(status.name));
    const isActive = status.isActive ?? ACTIVE.test(fold2(status.name));
    map[String(status.id)] = named ?? (status.isClosed ? final : isActive ? active : statuses[0] ?? "");
  }
  return map;
}
function defaultPriorityMap(redmine, priorities) {
  const map = {};
  const pick = (want) => priorities.find((one) => one.toLowerCase() === want);
  for (const priority of redmine) {
    const name = fold2(priority.name);
    const named = priorities.find((one) => fold2(one) === name);
    const guess = named ?? (HIGH.test(name) ? pick("high") : NORMAL.test(name) ? pick("medium") : LOW.test(name) ? pick("low") : void 0);
    if (guess) map[String(priority.id)] = guess;
  }
  return map;
}
function toRemoteItem(base, issue, statusMap, priorityMap, fallback) {
  const fields = {
    title: issue.subject,
    status: statusMap[String(issue.statusId)] ?? fallback,
    // An unmapped priority (or one set to be left alone, '') is null: the sync leaves priority be.
    // Lower case, as a task's JSON spells it (`backlog config get priorities` prints High).
    priority: issue.priorityId === null ? null : (priorityMap[String(issue.priorityId)] || "").toLowerCase() || null,
    description: issue.description
  };
  return {
    key: String(issue.id),
    url: issueUrl(base, issue.id),
    fields,
    ...issue.type ? { type: issue.type } : {},
    ...issue.parentId ? { parentKey: String(issue.parentId) } : {}
  };
}
function redmineStatusFor(status, statusMap, redmine, current) {
  const matches = redmine.filter((one) => statusMap[String(one.id)] === status);
  return (matches.find((one) => one.id === current) ?? matches.find((one) => fold2(one.name) === fold2(status)) ?? matches[0])?.id;
}
function redminePriorityFor(priority, priorityMap, redmine, current) {
  if (!priority) return void 0;
  const matches = redmine.filter((one) => priorityMap[String(one.id)]?.toLowerCase() === priority.toLowerCase());
  return (matches.find((one) => one.id === current) ?? matches.find((one) => fold2(one.name) === fold2(priority)) ?? matches[0])?.id;
}
function issueBody(change2, maps, lists, current) {
  const issue = {};
  const skipped = [];
  if (change2.title !== void 0) issue.subject = change2.title;
  if (change2.description !== void 0) issue.description = change2.description;
  if (change2.status !== void 0) {
    const id = redmineStatusFor(change2.status, maps.status, lists.statuses, current?.statusId);
    if (id === void 0) skipped.push("status");
    else issue.status_id = id;
  }
  if (change2.priority !== void 0 && change2.priority !== null) {
    const id = redminePriorityFor(change2.priority, maps.priority, lists.priorities, current?.priorityId);
    if (id === void 0) skipped.push("priority");
    else issue.priority_id = id;
  }
  return { issue, skipped };
}

// backlog.ts
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
function shimTarget(shim, text2, paths = path) {
  const match = /"%(?:~dp0|dp0%)\\?([^"%]+\.[cm]?js)"/i.exec(text2);
  return match ? paths.resolve(paths.dirname(shim), match[1]) : void 0;
}
function startsFor(file) {
  if (/\.[cm]?js$/i.test(file)) return [process.execPath, file];
  if (!/\.(cmd|bat)$/i.test(file)) return [file];
  try {
    const script = shimTarget(file, readFileSync(file, "utf8"));
    return script && existsSync(script) ? [process.execPath, script] : void 0;
  } catch {
    return void 0;
  }
}
function run(command, timeoutMs = 12e4) {
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    try {
      const child = spawn(command[0], command.slice(1), {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
      const timer = setTimeout(() => child.kill(), timeoutMs);
      child.stdout.setEncoding("utf8").on("data", (text2) => stdout += text2);
      child.stderr.setEncoding("utf8").on("data", (text2) => stderr += text2);
      child.on("error", (error) => {
        clearTimeout(timer);
        done({ ok: false, stdout, stderr: stderr || String(error) });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ ok: code === 0, stdout, stderr: stderr || (code === 0 ? "" : stdout) });
      });
    } catch (error) {
      done({ ok: false, stdout, stderr: String(error) });
    }
  });
}

// source.ts
import { readFileSync as readFileSync2 } from "node:fs";
import { homedir } from "node:os";
import path2 from "node:path";

// ../hooks/csv.ts
var CP1252 = "\u20AC\x81\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\x8D\u017D\x8F\x90\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\x9D\u017E\u0178";
function isUtf8(bytes) {
  for (let i = 0; i < bytes.length; ) {
    const byte = bytes[i];
    const extra = byte < 128 ? 0 : byte >= 194 && byte < 224 ? 1 : byte >= 224 && byte < 240 ? 2 : byte >= 240 && byte < 245 ? 3 : -1;
    if (extra < 0) return false;
    for (let k = 1; k <= extra; k++) if (((bytes[i + k] ?? 0) & 192) !== 128) return false;
    i += extra + 1;
  }
  return true;
}
function decodeText(bytes) {
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return new TextDecoder().decode(bytes.subarray(3));
  if (isUtf8(bytes)) return new TextDecoder().decode(bytes);
  let text2 = "";
  for (const byte of bytes) text2 += byte >= 128 && byte < 160 ? CP1252[byte - 128] : String.fromCharCode(byte);
  return text2;
}
function separatorOf(text2) {
  const counts = { ",": 0, ";": 0, "	": 0 };
  let isQuoted = false;
  for (const char of text2) {
    if (char === '"') isQuoted = !isQuoted;
    else if (!isQuoted && (char === "\n" || char === "\r")) break;
    else if (!isQuoted && char in counts) counts[char] = (counts[char] ?? 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",";
}
function parseCsv(text2) {
  const separator = separatorOf(text2);
  const rows = [];
  let row = [];
  let field = "";
  let isQuoted = false;
  for (let i = 0; i < text2.length; i++) {
    const char = text2[i];
    if (isQuoted) {
      if (char !== '"') field += char;
      else if (text2[i + 1] === '"') {
        field += '"';
        i++;
      } else isQuoted = false;
    } else if (char === '"') isQuoted = true;
    else if (char === separator) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text2[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((one) => one.some((cell) => cell.trim() !== ""));
}
var fold3 = (text2) => text2.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
var HEADERS = {
  id: /^(#|id|n[o.º°]?|issue|peticion|tarefa|ticket)$/,
  title: /^(subject|asunto|titulo|title|summary|resumen|sujet|betreff|oggetto|assunto)$/,
  status: /^(status|estado|statut|stato|estat)$/,
  priority: /^(priority|prioridad|priorite|prioritat|priorita|prioridade|prioritat)$/,
  description: /^(description|descripcion|beschreibung|descrizione|descricao|descripcio)$/,
  closed: /^(closed|cerrada|cerrado|fecha de cierre|ferme|fermee|geschlossen|chiusa|fechada|tancada)$/,
  type: /^(tracker|tipo|type|typ|tipus)$/,
  parent: /^(parent task|parent|tarea padre|tache parente|ubergeordnete aufgabe|attivita padre|tarefa pai|tasca pare)$/
};
function columnsOf(headers2) {
  const columns = {};
  headers2.forEach((header, i) => {
    const name = fold3(header);
    for (const [column, pattern] of Object.entries(HEADERS)) {
      if (columns[column] === void 0 && pattern.test(name)) columns[column] = i;
    }
  });
  return columns;
}
function readExport(text2) {
  const [headers2 = [], ...lines] = parseCsv(text2);
  const columns = columnsOf(headers2);
  if (columns.id === void 0 || columns.title === void 0) return { headers: headers2 };
  const cell = (line, column) => {
    const at = columns[column];
    return at === void 0 ? "" : (line[at] ?? "").trim();
  };
  const rows = lines.flatMap((line) => {
    const id = Number(cell(line, "id").replace(/^#/, ""));
    if (!Number.isInteger(id) || id <= 0) return [];
    return [
      {
        id,
        subject: cell(line, "title"),
        status: cell(line, "status"),
        priority: cell(line, "priority"),
        description: columns.description === void 0 ? "" : (line[columns.description] ?? "").replace(/\r\n/g, "\n"),
        isClosed: cell(line, "closed") !== "",
        type: cell(line, "type"),
        parentId: Number(cell(line, "parent").replace(/^#/, "")) || null
      }
    ];
  });
  const skip = ["status", "priority", "description"].filter((field) => columns[field] === void 0);
  return { headers: headers2, columns, rows, skip };
}
var CLOSED = /closed|cerrad|rechaz|rejected|cancel|anulad|ferme|geschlossen|chius|fechad|tancad/;
function statusesOf(rows) {
  const seen = /* @__PURE__ */ new Map();
  for (const row of rows) {
    if (!row.status) continue;
    const known = seen.get(row.status);
    const isClosed = row.isClosed || CLOSED.test(fold3(row.status));
    if (!known) seen.set(row.status, { id: row.status, name: row.status, isClosed });
    else if (isClosed) known.isClosed = true;
  }
  return [...seen.values()];
}
function prioritiesOf(rows) {
  const names = [...new Set(rows.map((row) => row.priority).filter(Boolean))];
  return names.map((name) => ({ id: name, name, isDefault: false }));
}
var refFor = (base, id) => base ? `${base}/issues/${id}` : `#${id}`;
function toRemoteRow(base, row, skip, statusMap, priorityMap, fallback) {
  const fields = {
    title: row.subject,
    status: statusMap[row.status] ?? fallback,
    priority: (priorityMap[row.priority] || "").toLowerCase() || null,
    description: row.description
  };
  return {
    key: String(row.id),
    url: refFor(base, row.id),
    fields,
    skip,
    ...row.type ? { type: row.type } : {},
    ...row.parentId ? { parentKey: String(row.parentId) } : {}
  };
}

// ../hooks/textile.ts
function inlineToMarkdown(line) {
  return line.split(/(`[^`]*`|@[^@\s][^@]*@)/).map((part, i) => {
    if (i % 2 === 1) return part.startsWith("@") ? `\`${part.slice(1, -1)}\`` : part;
    return part.replace(/!([^\s!(][^\s!]*?)(?:\(([^)]*)\))?!/g, (_, src, alt) => `![${alt ?? ""}](${src})`).replace(/"([^"\n]+)":((?:https?|ftp|mailto):[^\s<>"]*[^\s<>".,;:!?)])/g, "[$1]($2)").replace(/(^|[\s(>[{'"])\*(?=\S)([^*\n]*?\S)\*(?=$|[\s.,;:!?)\]'"])/g, "$1**$2**").replace(/(^|[\s(>[{'"])_(?=\S)([^_\n]*?\S)_(?=$|[\s.,;:!?)\]'"])/g, "$1*$2*").replace(/(^|[\s(>[{'"])-(?=\S)([^-\n]*?\S)-(?=$|[\s.,;:!?)\]'"])/g, "$1~~$2~~");
  }).join("");
}
function textileToMarkdown(text2) {
  const lines = text2.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pre = /^\s*<pre>(?:<code(?:\s+class=["']?([\w+-]+)["']?)?>)?(.*)$/.exec(line);
    if (pre) {
      const body = [];
      let rest = pre[2] ?? "";
      let j = i;
      while (!/<\/pre>/.test(rest) && j + 1 < lines.length) {
        if (rest !== "") body.push(rest);
        rest = lines[++j];
      }
      const last = rest.replace(/(?:<\/code>)?<\/pre>.*$/, "");
      if (last !== "") body.push(last);
      out.push(`\`\`\`${pre[1] ?? ""}`, ...body.map((one) => one.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")), "```");
      i = j;
      continue;
    }
    const heading = /^h([1-6])\.\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`${"#".repeat(Number(heading[1]))} ${inlineToMarkdown(heading[2] ?? "")}`);
      continue;
    }
    const quote = /^bq\.\s+(.*)$/.exec(line);
    if (quote) {
      out.push(`> ${inlineToMarkdown(quote[1] ?? "")}`);
      continue;
    }
    const item = /^([#*]+)\s+(.*)$/.exec(line);
    if (item) {
      const marks = item[1];
      const depth = marks.length - 1;
      const isNumbered = marks.endsWith("#");
      out.push(`${"   ".repeat(depth)}${isNumbered ? "1." : "-"} ${inlineToMarkdown(item[2] ?? "")}`);
      continue;
    }
    out.push(inlineToMarkdown(line));
  }
  return out.join("\n");
}
function inlineToTextile(line) {
  return line.split(/(`[^`]*`)/).map((part, i) => {
    if (i % 2 === 1) return `@${part.slice(1, -1)}@`;
    return part.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => alt ? `!${src}(${alt})!` : `!${src}!`).replace(/\[([^\]\n]+)\]\(((?:https?|ftp|mailto):[^)\s]+)\)/g, '"$1":$2').replace(/~~(?=\S)([^~\n]*?\S)~~/g, "-$1-").replace(/(^|[^*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "$1_$2_").replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, "*$1*");
  }).join("");
}
function markdownToTextile(text2) {
  const lines = text2.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const body = [];
      let j = i + 1;
      while (j < lines.length && !/^```\s*$/.test(lines[j])) body.push(lines[j++]);
      const escaped = body.map((one) => one.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
      out.push(fence[1] ? `<pre><code class="${fence[1]}">` : "<pre>", ...escaped, fence[1] ? "</code></pre>" : "</pre>");
      i = j;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`h${heading[1].length}. ${inlineToTextile(heading[2] ?? "")}`);
      continue;
    }
    const quote = /^(>+\s?)(.*)$/.exec(line);
    if (quote) {
      out.push(`${quote[1]}${inlineToTextile(quote[2] ?? "")}`);
      continue;
    }
    const item = /^(\s*)(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const indent = item[1].replace(/\t/g, "   ").length;
      const depth = Math.round(indent / 3);
      out.push(`${(item[2] ? "*" : "#").repeat(depth + 1)} ${inlineToTextile(item[3] ?? "")}`);
      continue;
    }
    out.push(inlineToTextile(line));
  }
  return out.join("\n");
}

// source.ts
var Problem = class extends Error {
};
var fold4 = (text2) => text2.trim().toLowerCase();
function mapNames(remote, defaults, kept, targets, canSkip) {
  const byId2 = {};
  const names = { ...kept };
  const fresh = {};
  for (const one of remote) {
    const known = kept[one.name];
    const target = known === "" && canSkip ? "" : targets.find((to) => known !== void 0 && fold4(to) === fold4(known));
    if (target === void 0) fresh[one.name] = defaults[String(one.id)] ?? "";
    names[one.name] = target ?? defaults[String(one.id)] ?? "";
    byId2[String(one.id)] = names[one.name];
  }
  return { byId: byId2, names, fresh };
}
function mapped(statuses, priorities, settings, order, levels) {
  const status = mapNames(statuses, defaultStatusMap(statuses, order), settings.statusMap, order, false);
  const priority = mapNames(priorities, defaultPriorityMap(priorities, levels), settings.priorityMap, levels, true);
  return {
    statuses,
    priorities,
    maps: { status: status.byId, priority: priority.byId },
    names: { status: status.names, priority: priority.names },
    fresh: { status: status.fresh, priority: priority.fresh }
  };
}
var markdownOf = (settings, text2) => {
  const clean = text2.replace(/\0/g, "").replace(/\r\n?/g, "\n");
  return settings.textFormat === "markdown" ? clean : textileToMarkdown(clean);
};
function readCsv(file, settings, order, levels, shared) {
  const full = path2.resolve(/^~[\\/]/.test(file) ? path2.join(homedir(), file.slice(2)) : file);
  let bytes;
  try {
    bytes = readFileSync2(full);
  } catch (error) {
    throw new Problem(shared.fileUnreadable(full, error.message));
  }
  const read = readExport(decodeText(bytes));
  if (!("rows" in read)) throw new Problem(shared.csvColumns(read.headers.filter(Boolean).slice(0, 12).join(", ")));
  const rows = [...new Map(read.rows.map((row) => [row.id, row])).values()];
  const map = mapped(statusesOf(rows), prioritiesOf(rows), settings, order, levels);
  const base = normalizeUrl(settings.url);
  return {
    ...map,
    items: rows.map(
      (row) => toRemoteRow(base, { ...row, description: markdownOf(settings, row.description) }, read.skip, map.maps.status, map.maps.priority, order[0] ?? "")
    ),
    meta: Object.fromEntries(rows.map((row) => [String(row.id), { statusId: row.status, priorityId: row.priority || null }])),
    warnings: read.skip.length > 0 ? [shared.csvMissing(read.skip.map((field) => shared.fieldNames[field] ?? field).join(", "))] : []
  };
}
function connect(base, project, key, t, shared) {
  async function call(method, url, body) {
    let answer;
    let text2;
    try {
      answer = await fetch(url, {
        method,
        headers: headers(key, body !== void 0),
        body: body === void 0 ? void 0 : JSON.stringify(body),
        // Following a redirect would hand the key to wherever it points.
        redirect: "manual",
        signal: AbortSignal.timeout(6e4)
      });
      text2 = await answer.text();
    } catch (error) {
      const { message, cause } = error;
      throw new Problem(shared.unreachable(errorLine(cause?.message || cause?.code || message, "?").replaceAll(key, "\u2026")));
    }
    if (answer.ok) return text2;
    if (answer.status >= 300 && answer.status < 400) throw new Problem(t.redirect(answer.headers.get("location") ?? "?"));
    if (answer.status === 401) throw new Problem(t.wrongKey);
    if (answer.status === 403) throw new Problem(shared.forbidden);
    if (answer.status === 404) throw new Problem(method === "GET" ? shared.noProject(project) : "HTTP 404");
    throw new Problem(method === "GET" ? shared.unexpected(readError(answer.status, text2)) : readError(answer.status, text2));
  }
  async function me() {
    try {
      return readCurrentUser(await call("GET", urls.currentUser(base)))?.[0];
    } catch {
      return void 0;
    }
  }
  return {
    call,
    me,
    async update(key2, issue) {
      await call("PUT", urls.issue(base, key2), { issue });
    },
    /** The status Redmine has the issue in: its workflow may drop a change without a word. */
    async statusOf(key2) {
      const text2 = await call("GET", urls.issue(base, key2));
      return readIssues(`{"issues":[${JSON.stringify(JSON.parse(text2).issue) ?? ""}]}`)?.issues[0]?.statusId;
    },
    async create(issue) {
      const id = readCreated(await call("POST", urls.create(base), { issue: { project_id: project, ...issue } }));
      if (id === void 0) throw new Problem(shared.unexpected("issue"));
      return id;
    }
  };
}
var isExposed = (base) => /^http:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?:[:\/]|$))/i.test(base);
async function readLists(api, base, settings, order, levels, shared) {
  const statuses = readStatuses(await api.call("GET", urls.statuses(base)));
  if (!statuses) throw new Problem(shared.unexpected("issue_statuses"));
  let priorities = [];
  const warnings = [];
  try {
    priorities = readPriorities(await api.call("GET", urls.priorities(base))) ?? [];
  } catch (error) {
    warnings.push(error.message);
  }
  return { ...mapped(statuses, priorities, settings, order, levels), warnings };
}
async function readApi(settings, key, order, levels, t, shared) {
  const base = normalizeUrl(settings.url);
  if (!base) throw new Problem(t.needUrl);
  const project = settings.project.trim();
  if (!project) throw new Problem(t.needProject);
  if (!key) throw new Problem(t.needKey);
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(t.badKey);
  const api = connect(base, project, key, t, shared);
  await api.call("GET", urls.project(base, project));
  const map = await readLists(api, base, settings, order, levels, shared);
  const warnings = [...isExposed(base) ? [t.plainHttp] : [], ...map.warnings];
  const issues = /* @__PURE__ */ new Map();
  for (let offset = 0; ; offset += PAGE) {
    const page = readIssues(await api.call("GET", urls.issues(base, project, offset, settings.onlyMine)));
    if (!page) throw new Problem(shared.unexpected("issues"));
    for (const issue of page.issues) issues.set(issue.id, issue);
    if (page.issues.length === 0 || offset + PAGE >= page.total) break;
  }
  const all = [...issues.values()];
  return {
    ...map,
    items: all.map(
      (issue) => toRemoteItem(base, { ...issue, description: markdownOf(settings, issue.description) }, map.maps.status, map.maps.priority, order[0] ?? "")
    ),
    meta: Object.fromEntries(all.map((issue) => [String(issue.id), { statusId: issue.statusId, priorityId: issue.priorityId }])),
    warnings,
    api
  };
}
var namesIssue = (ref, key) => ref === `#${key}` || ref.endsWith(`/issues/${key}`);
var isRefOf = (ref, key, base) => ref === `#${key}` || ref === refFor(base, Number(key));

// local.ts
import { chmodSync, existsSync as existsSync2, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import path3 from "node:path";
var KEY_FILE = ".backlog-sync.env";
var HEADER = "# backlog-sync";
function savedKey(root) {
  try {
    const line = /^[ \t]*(?:export[ \t]+)?REDMINE_API_KEY[ \t]*=[ \t]*(.*?)[ \t]*$/m.exec(readFileSync3(path3.join(root, KEY_FILE), "utf8").replace(/\r/g, ""));
    return (line?.[1] ?? "").replace(/^(["'])(.*)\1$/, "$2");
  } catch {
    return "";
  }
}
var git = (root, ...argv) => run(["git", "-C", root, ...argv], 15e3);
var isTracked = async (root, name) => (await git(root, "ls-files", "--", name)).stdout.trim() !== "";
async function ignore(root, config) {
  const folder = path3.relative(root, path3.dirname(config)).split(path3.sep).join("/");
  const wanted = [...folder && !await isTracked(root, folder) ? [`/${folder}/`] : [], `/${KEY_FILE}`];
  const file = path3.join(root, ".gitignore");
  const text2 = existsSync2(file) ? readFileSync3(file, "utf8") : "";
  const eol = text2.includes("\r\n") ? "\r\n" : "\n";
  const lines = text2 === "" ? [] : text2.replace(/\r?\n$/, "").split(/\r?\n/);
  const bare = (line) => line.trim().replace(/^\/|\/$/g, "");
  const missing = wanted.filter((one) => !lines.some((line) => bare(line) === bare(one)));
  if (missing.length === 0) return [];
  const at = lines.findIndex((line) => line.trim() === HEADER);
  if (at >= 0) {
    let end = at + 1;
    while (end < lines.length && lines[end]?.trim()) end++;
    lines.splice(end, 0, ...missing);
  } else lines.push(...lines.length > 0 && lines[lines.length - 1]?.trim() ? [""] : [], HEADER, ...missing);
  writeFileSync(file, lines.join(eol) + eol);
  return missing;
}
async function saveKey(root, key) {
  const isRepository = (await git(root, "rev-parse", "--is-inside-work-tree")).ok;
  if (isRepository && (await isTracked(root, KEY_FILE) || !(await git(root, "check-ignore", "-q", "--", KEY_FILE)).ok)) return false;
  const file = path3.join(root, KEY_FILE);
  writeFileSync(file, `REDMINE_API_KEY=${key}
`, { mode: 384 });
  chmodSync(file, 384);
  return true;
}

// setup.ts
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
function openPrompt(t, say2) {
  let isMuted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!isMuted) process.stdout.write(chunk);
      done();
    }
  });
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  const closed = new Promise((done) => reader.once("close", () => done(null)));
  async function line(question) {
    const answer = await Promise.race([reader.question(question), closed]);
    if (answer === null) {
      process.stdout.write("\n");
      throw new Problem(t.setupLeft);
    }
    return answer.trim();
  }
  async function yes(question) {
    for (; ; ) {
      const answer = (await line(`${question} ${t.yesNo} `)).toLowerCase();
      if (!answer || /^(s|si|sí|y|yes)$/.test(answer)) return true;
      if (/^(n|no)$/.test(answer)) return false;
    }
  }
  async function pick(question, choices, preset) {
    say2(question);
    choices.forEach((one, i) => say2(`  ${i + 1}) ${one}`));
    for (; ; ) {
      const answer = await line(`${t.number} [${preset}]: `);
      const n = answer === "" ? preset : Number(answer);
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return n - 1;
    }
  }
  async function secret(question) {
    process.stdout.write(question);
    isMuted = true;
    try {
      return await line("");
    } finally {
      isMuted = false;
      process.stdout.write("\n");
    }
  }
  return { line, yes, pick, secret, close: () => reader.close() };
}
async function projectsOf(api, base) {
  const found = /* @__PURE__ */ new Map();
  for (let offset = 0; ; offset += 100) {
    const page = JSON.parse(await api.call("GET", `${base}/projects.json?limit=100&offset=${offset}`));
    const list = Array.isArray(page.projects) ? page.projects : [];
    for (const one of list) if (typeof one?.identifier === "string") found.set(one.identifier, { identifier: one.identifier, name: String(one.name ?? "") });
    if (list.length === 0 || offset + 100 >= Number(page.total_count ?? 0)) return [...found.values()];
  }
}
var fold5 = (text2) => text2.normalize("NFD").replace(new RegExp("\\p{M}", "gu"), "").toLowerCase();
async function pickProject(prompt, projects, preset, t, say2) {
  const MOST = 20;
  let shown = projects;
  for (; ; ) {
    say2(t.whichProject);
    shown.slice(0, MOST).forEach((one, i) => say2(`  ${i + 1}) ${one.name} (${one.identifier})`));
    if (shown.length > MOST) say2(`  ${t.moreProjects(shown.length - MOST)}`);
    const known = projects.find((one) => one.identifier === preset);
    const answer = await prompt.line(`${t.numberOrSearch}${known ? ` [${known.identifier}]` : ""}: `);
    if (!answer && known) return known.identifier;
    const exact = projects.find((one) => one.identifier === answer);
    if (exact) return exact.identifier;
    const at = /^\d+$/.test(answer) ? shown.slice(0, MOST)[Number(answer) - 1] : void 0;
    if (at) return at.identifier;
    const found = projects.filter((one) => fold5(`${one.name} ${one.identifier}`).includes(fold5(answer)));
    if (found.length === 0) say2(t.noneFound(answer));
    shown = found.length > 0 ? found : projects;
  }
}
async function askSetup(prompt, settings, given, order, levels, t, shared, say2) {
  const next = { ...settings, statusMap: { ...settings.statusMap }, priorityMap: { ...settings.priorityMap } };
  const isCsv = await prompt.pick(t.whichSource, [t.sourceApi, t.sourceCsv], 1) === 1;
  let preset = next.project;
  for (; ; ) {
    say2();
    const answer = await prompt.line(`${isCsv ? t.askUrlCsv : t.askUrl}${next.url ? ` [${next.url}]` : ""}: `);
    if (!answer && (next.url || isCsv)) break;
    const page = /^(.*?)\/projects\/([^/?#]+)/.exec(answer);
    const url = normalizeUrl(page?.[1] ?? answer);
    if (!url || new URL(url).username || new URL(url).password || /[?#]/.test(url)) {
      say2(shared.badUrl);
      continue;
    }
    next.url = url;
    if (page?.[2]) preset = decodeURIComponent(page[2]);
    break;
  }
  if (isCsv) return { settings: next };
  if (isExposed(next.url)) say2(`! ${t.plainHttp}`);
  let key = given.key;
  let projects = [];
  for (; ; ) {
    if (key) say2(t.usingKey(given.from));
    else {
      say2();
      say2(t.whereKey);
      key = await prompt.secret(t.askKey);
    }
    try {
      if (!key) continue;
      if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(t.badKey);
      const api = connect(next.url, "", key, t, shared);
      await api.call("GET", urls.currentUser(next.url));
      projects = await projectsOf(api, next.url);
      break;
    } catch (error) {
      if (!(error instanceof Problem) && !(error instanceof SyntaxError)) throw error;
      const isElsewhere = error instanceof SyntaxError || error.message === shared.noProject("");
      say2(`! ${isElsewhere ? t.notRedmine(next.url) : error.message}`);
      if (error instanceof Problem && (error.message === t.wrongKey || error.message === t.badKey)) {
        key = "";
        continue;
      }
      throw new Problem(t.setupLeft);
    }
  }
  say2(t.keyWorks);
  if (projects.length === 0) throw new Problem(t.noProjects);
  say2();
  next.project = await pickProject(prompt, projects, preset, t, say2);
  say2();
  next.onlyMine = await prompt.pick(t.whichIssues, [t.issuesAll, t.issuesMine], next.onlyMine ? 2 : 1) === 1;
  say2();
  next.textFormat = await prompt.pick(t.whichFormat, [t.formatTextile, t.formatMarkdown], next.textFormat === "markdown" ? 2 : 1) === 1 ? "markdown" : "textile";
  const lists = await readLists(connect(next.url, next.project, key, t, shared), next.url, next, order, levels, shared);
  const maps = [
    { title: t.mapStatus, names: lists.statuses.map((one) => one.name), map: lists.names.status, targets: order, canSkip: false },
    { title: t.mapPriority, names: lists.priorities.map((one) => one.name), map: lists.names.priority, targets: levels, canSkip: true }
  ];
  for (const { title, names, map, targets, canSkip } of maps) {
    if (names.length === 0) continue;
    for (; ; ) {
      say2();
      say2(`${title} (Redmine \u2192 ${t.yours}):`);
      names.forEach((name2, i) => say2(`  ${i + 1}) ${name2} \u2192 ${map[name2] || t.leftAlone}`));
      const answer = await prompt.line(t.changeOne);
      if (!answer) break;
      const name = names[Number(answer) - 1];
      if (name === void 0) continue;
      const choices = [...targets, ...canSkip ? [t.leftAlone] : []];
      const now2 = targets.findIndex((one) => one === map[name]);
      map[name] = targets[await prompt.pick(`${name} \u2192`, choices, now2 >= 0 ? now2 + 1 : choices.length)] ?? "";
    }
  }
  next.statusMap = lists.names.status;
  next.priorityMap = lists.names.priority;
  return { settings: next, key };
}

// state.ts
import { createHash } from "node:crypto";
import { chmodSync as chmodSync2, mkdirSync, readFileSync as readFileSync4, realpathSync, renameSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import path4 from "node:path";

// ../hooks/sync.ts
var FIELDS = ["title", "status", "priority", "description"];
var same = (a, b) => (a ?? "").replace(/\r\n/g, "\n").trimEnd() === (b ?? "").replace(/\r\n/g, "\n").trimEnd();
var alike = (a, b) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
var settle = (mine, ...spellings) => spellings.find((one) => typeof one === "string" && alike(one, mine)) ?? mine;
var isDescriptionNew = (item, link) => link !== void 0 && !item.skip?.includes("description") && !same(item.fields.description, link.base.description);
function mergeField(base, local, remote, mode, askOnClash = false) {
  const mine = local === void 0 ? base : local;
  if (same(mine, remote)) return { agreed: remote };
  const remoteChanged = !same(remote, base);
  const localChanged = !same(mine, base);
  if (mode === "read" && askOnClash && remoteChanged && localChanged) return { agreed: base, isConflict: true };
  if (mode === "read") return remoteChanged ? { toLocal: remote, agreed: remote } : { agreed: base };
  if (remoteChanged && !localChanged) return { toLocal: remote, agreed: remote };
  if (localChanged && !remoteChanged) return { toRemote: mine, agreed: mine };
  return { agreed: base, isConflict: true };
}
function plan(input) {
  const actions = [];
  const links = {};
  const conflicts = [];
  const byId2 = new Map(input.local.map((task) => [task.id, task]));
  const linkedTasks = /* @__PURE__ */ new Set();
  for (const item of input.remote) {
    let link = input.links[item.key];
    if (!link || !byId2.has(link.taskId)) {
      const found = input.local.find((task2) => task2.references.includes(item.url));
      if (found) link = { taskId: found.id, base: { ...found.fields, description: item.fields.description } };
    }
    const task = link ? byId2.get(link.taskId) : void 0;
    if (!link || !task) {
      actions.push({ kind: "create-local", key: item.key, url: item.url, fields: item.fields, type: item.type, parentKey: item.parentKey });
      links[item.key] = { taskId: "", base: item.fields };
      continue;
    }
    linkedTasks.add(task.id);
    const toLocal = {};
    const toRemote = {};
    const agreed = { ...link.base };
    for (const field of FIELDS) {
      if (field === "priority" && item.fields.priority === null || item.skip?.includes(field)) {
        ;
        agreed[field] = task.fields[field] ?? link.base[field];
        continue;
      }
      const open = input.conflicts.find((one) => one.key === item.key && one.field === field);
      const merged = mergeField(link.base[field], task.fields[field], item.fields[field], input.mode, input.askOnClash);
      if (merged.isConflict) {
        conflicts.push({
          key: item.key,
          taskId: task.id,
          field,
          local: task.fields[field] ?? open?.local ?? null,
          remote: item.fields[field]
        });
        continue;
      }
      if ("toLocal" in merged) toLocal[field] = merged.toLocal;
      if ("toRemote" in merged) toRemote[field] = merged.toRemote;
      agreed[field] = merged.agreed;
    }
    if (Object.keys(toLocal).length > 0) actions.push({ kind: "update-local", key: item.key, taskId: task.id, change: toLocal });
    if (Object.keys(toRemote).length > 0) {
      actions.push({ kind: "update-remote", key: item.key, taskId: task.id, change: toRemote });
    }
    links[item.key] = { ...link, taskId: task.id, base: agreed };
  }
  for (const [key, link] of Object.entries(input.links)) {
    if (!(key in links)) {
      links[key] = link;
      linkedTasks.add(link.taskId);
    }
  }
  if (input.mode === "both" && input.createsRemote) {
    const remoteUrls = new Set(input.remote.map((item) => item.url));
    for (const task of input.local) {
      if (linkedTasks.has(task.id) || input.excluded.includes(task.id)) continue;
      if (task.references.some((ref) => remoteUrls.has(ref) || input.ownsRef?.(ref))) continue;
      actions.push({
        kind: "create-remote",
        taskId: task.id,
        fields: { ...task.fields, description: task.fields.description ?? "" }
      });
    }
  }
  return { actions: parentsFirst(actions, input.remote), links, conflicts };
}
function parentsFirst(actions, remote) {
  const parentOf = new Map(remote.map((item) => [item.key, item.parentKey]));
  const depth = (key) => {
    let level = 0;
    const seen = /* @__PURE__ */ new Set();
    for (let at = parentOf.get(key); at && parentOf.has(at) && !seen.has(at); at = parentOf.get(at)) {
      seen.add(at);
      level++;
    }
    return level;
  };
  const creates = actions.filter((action) => action.kind === "create-local");
  const rest = actions.filter((action) => action.kind !== "create-local");
  const sorted = creates.map((action, i) => ({ action, i, level: depth(action.key) })).sort((a, b) => a.level - b.level || a.i - b.i).map((one) => one.action);
  return [...sorted, ...rest];
}
var changedFields = (change2) => FIELDS.filter((field) => field in change2);
var isRecord3 = (value2) => typeof value2 === "object" && value2 !== null && !Array.isArray(value2);
function readSyncStore(value2) {
  const raw = isRecord3(value2) ? value2 : {};
  const data = isRecord3(raw.data) ? raw.data : {};
  const strings2 = (one) => isRecord3(one) ? Object.fromEntries(Object.entries(one).filter(([, v]) => typeof v === "string")) : {};
  const s = isRecord3(raw.settings) ? raw.settings : void 0;
  const settings = s && (s.provider === "redmine" || s.provider === "jira" || s.provider === "csv") ? {
    provider: s.provider,
    url: typeof s.url === "string" ? s.url : "",
    project: typeof s.project === "string" ? s.project : "",
    file: typeof s.file === "string" ? s.file : "",
    issueType: typeof s.issueType === "string" ? s.issueType : "",
    textFormat: s.textFormat === "markdown" ? "markdown" : "textile",
    structure: s.structure !== false,
    mode: s.mode === "both" ? "both" : "read",
    onlyMine: s.onlyMine === true,
    view: s.view === "mine" ? "mine" : "all",
    intervalMin: typeof s.intervalMin === "number" && s.intervalMin >= 0 ? s.intervalMin : 5,
    statusMap: strings2(s.statusMap),
    priorityMap: strings2(s.priorityMap),
    excluded: Array.isArray(s.excluded) ? s.excluded.filter((one) => typeof one === "string") : []
  } : null;
  return {
    settings,
    data: {
      links: isRecord3(data.links) ? data.links : {},
      conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
      meta: isRecord3(data.meta) ? data.meta : {},
      statuses: Array.isArray(data.statuses) ? data.statuses : [],
      priorities: Array.isArray(data.priorities) ? data.priorities : [],
      issueTypes: Array.isArray(data.issueTypes) ? data.issueTypes : void 0,
      me: Array.isArray(data.me) ? data.me.filter((one) => typeof one === "number" || typeof one === "string") : void 0,
      lastSync: typeof data.lastSync === "string" ? data.lastSync : void 0,
      lastError: typeof data.lastError === "string" ? data.lastError : void 0,
      warnings: Array.isArray(data.warnings) ? data.warnings.filter((one) => typeof one === "string") : []
    }
  };
}
var needsRead = (updatedAt, lastSync) => !lastSync || (updatedAt ?? "") >= `${lastSync.slice(0, 16)}:00Z`;

// state.ts
function stateFolder() {
  const own = process.env.BACKLOG_SYNC_HOME;
  if (own) return path4.resolve(own);
  if (process.platform === "win32") return path4.join(process.env.APPDATA || path4.join(homedir2(), "AppData", "Roaming"), "backlog-sync");
  if (process.platform === "darwin") return path4.join(homedir2(), "Library", "Application Support", "backlog-sync");
  return path4.join(process.env.XDG_CONFIG_HOME || path4.join(homedir2(), ".config"), "backlog-sync");
}
function stateFile(root) {
  let real = root;
  try {
    real = realpathSync.native(root);
  } catch {
  }
  const id = createHash("sha256").update(process.platform === "win32" ? real.toLowerCase() : real).digest("hex").slice(0, 12);
  const name = path4.basename(real).replace(/[^\w.-]+/g, "_") || "project";
  return path4.join(stateFolder(), `${name}-${id}.json`);
}
var FRESH = { settings: { provider: "redmine" } };
function loadState(file) {
  let raw = FRESH;
  try {
    raw = JSON.parse(readFileSync4(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const kept = readSyncStore(raw);
  const dirty = raw.dirty;
  return {
    settings: kept.settings ?? readSyncStore(FRESH).settings,
    links: kept.data.links,
    lastSync: kept.data.lastSync,
    dirty: Array.isArray(dirty) ? dirty.map(String) : []
  };
}
function saveState(file, root, state) {
  mkdirSync(path4.dirname(file), { recursive: true, mode: 448 });
  const { settings, links, lastSync, dirty } = state;
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync2(temp, `${JSON.stringify({ project: root, settings, data: { links, lastSync }, dirty }, null, 2)}
`, { mode: 384 });
  chmodSync2(temp, 384);
  renameSync(temp, file);
}

// store.ts
import { existsSync as existsSync3, mkdirSync as mkdirSync2, readFileSync as readFileSync5, readdirSync, renameSync as renameSync2, writeFileSync as writeFileSync3 } from "node:fs";
import path5 from "node:path";
var Refused = class extends Error {
  constructor(reason) {
    super(reason.kind === "task" ? `Task ${reason.value} not found.` : `${reason.kind}: ${"value" in reason ? reason.value : ""}`);
    this.reason = reason;
  }
  reason;
};
function blocksOf(yaml) {
  const blocks = [];
  for (const line of yaml.split("\n")) {
    const key = /^([\w-]+):(?:\s|$)/.exec(line)?.[1];
    if (key) blocks.push({ key, lines: [line] });
    else if (blocks.length > 0) blocks[blocks.length - 1]?.lines.push(line);
    else blocks.push({ key: "", lines: [line] });
  }
  return blocks;
}
var ESCAPES = { n: "\n", t: "	", r: "\r", "0": "\0", e: "\x1B" };
function scalar(raw) {
  const text2 = raw.trim();
  if (text2.startsWith("'")) return text2.slice(1, text2.lastIndexOf("'")).replace(/''/g, "'");
  if (text2.startsWith('"')) {
    return text2.slice(1, text2.lastIndexOf('"')).replace(
      /\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|(.))/gi,
      (_, x, u, long, one) => one === void 0 ? String.fromCodePoint(parseInt(x ?? u ?? long, 16)) : ESCAPES[one] ?? one
    );
  }
  const plain2 = text2.replace(/\s+#.*$/, "");
  return plain2 === "" || plain2 === "null" || plain2 === "~" ? null : plain2;
}
var folded = (lines) => lines.map((line) => line.trim()).join("\n").replace(/\n+/g, (breaks) => breaks.length === 1 ? " " : "\n".repeat(breaks.length - 1));
function value(lines) {
  const [first = "", ...rest] = lines;
  const block = /^([>|])[+-]?\s*$/.exec(first.trim());
  if (!block) return scalar(folded(lines).trim());
  if (block[1] === ">") return folded(rest).trim();
  const indent = Math.min(...rest.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return rest.map((line) => line.slice(indent)).join("\n").trimEnd();
}
var inline = (block) => [(block.lines[0] ?? "").slice(block.key.length + 1), ...block.lines.slice(1)];
var textOf = (blocks, key) => {
  const block = blocks.find((one) => one.key === key);
  return block ? value(inline(block)) : null;
};
function listOf(blocks, key) {
  const block = blocks.find((one) => one.key === key);
  if (!block) return [];
  const [first = "", ...rest] = inline(block);
  const flow = [first, ...rest].join(" ").trim();
  if (flow.startsWith("[")) {
    const inside = flow.slice(1, flow.lastIndexOf("]"));
    return (inside.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^,\s][^,]*/g) ?? []).map(scalar).filter((one) => one !== null);
  }
  const items = [];
  for (const line of rest) {
    const item = /^\s*- ?(.*)$/.exec(line);
    if (item) items.push([item[1] ?? ""]);
    else if (line.trim()) items[items.length - 1]?.push(line);
  }
  if (items.length === 0 && first.trim()) return (value([first]) ?? "").split(",").map((one) => one.trim()).filter(Boolean);
  return items.map(value).filter((one) => one !== null);
}
function written(text2) {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text2)) return JSON.stringify(text2).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const isPlain = /^[\p{L}(¿¡][\p{L}\p{N} _./()¿?¡!,;+-]*$/u.test(text2) && !text2.endsWith(" ") && !/^(true|false|null|yes|no|on|off|y|n|nan|inf)$/i.test(text2);
  return isPlain ? text2 : `'${text2.replace(/'/g, "''")}'`;
}
function put(blocks, key, next, before = "ordinal") {
  const lines = Array.isArray(next) ? next.length === 0 ? [`${key}: []`] : [`${key}:`, ...next.map((one) => `  - ${written(one)}`)] : [`${key}: ${written(next)}`];
  const at = blocks.findIndex((one) => one.key === key);
  if (at >= 0) blocks[at] = { key, lines };
  else {
    const place = blocks.findIndex((one) => one.key === before);
    blocks.splice(place < 0 ? blocks.length : place, 0, { key, lines });
  }
}
function readDoc(file) {
  const raw = readFileSync5(file, "utf8").replace(/^\ufeff/, "");
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(raw.replace(/\r\n/g, "\n"));
  return match ? { blocks: blocksOf(match[1] ?? ""), body: match[2] ?? "", eol: raw.includes("\r\n") ? "\r\n" : "\n" } : void 0;
}
function writeDoc(file, doc, isNew = false) {
  const text2 = `---
${doc.blocks.flatMap((one) => one.lines).join("\n")}
---
${doc.body}`.replace(/\n/g, doc.eol);
  if (isNew) return writeFileSync3(file, text2, { flag: "wx" });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync3(temp, text2);
  renameSync2(temp, file);
}
var BEGIN = "<!-- SECTION:DESCRIPTION:BEGIN -->";
var END = "<!-- SECTION:DESCRIPTION:END -->";
function descriptionIn(body) {
  const marked = /(?:^|\n)## Description[ \t]*\n\s*<!-- SECTION:DESCRIPTION:BEGIN -->\n?([\s\S]*?)\n?<!-- SECTION:DESCRIPTION:END -->/.exec(body);
  const match = marked ?? /(?:^|\n)## Description[ \t]*\n([\s\S]*?)(?=\n## |$)/.exec(body);
  if (!match) return void 0;
  const start = match.index + (match[0].startsWith("\n") ? 1 : 0);
  return { start, end: match.index + match[0].length, text: (match[1] ?? "").trim() };
}
function withDescription(body, text2) {
  const clean = text2.replace(/\r\n?/g, "\n").replaceAll(BEGIN, "").replaceAll(END, "").trim();
  const section = clean ? `## Description

${BEGIN}
${clean}
${END}` : "";
  const now2 = descriptionIn(body);
  const before = now2 ? body.slice(0, now2.start).trimEnd() : "";
  const after = (now2 ? body.slice(now2.end) : body).trim();
  const parts = [before, section, after].filter(Boolean);
  return parts.length > 0 ? `
${parts.join("\n\n")}
` : "\n";
}
function dateOf(text2) {
  if (!text2) return null;
  const old = /^(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d))?$/.exec(text2);
  return old ? `${old[1]}T${old[2] ?? "00:00"}:00Z` : text2;
}
var now = () => `${(/* @__PURE__ */ new Date()).toISOString().slice(0, 19)}Z`;
var oneLine = (text2) => text2.replace(/\s*[\r\n]+\s*/g, " ").trim();
var partsOf = (id) => (id.match(/\d+/g) ?? []).map(Number);
function byId(a, b) {
  const [x, y] = [partsOf(a), partsOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1);
  return 0;
}
function openStore(config) {
  const settings = blocksOf(readFileSync5(config, "utf8").replace(/\r\n/g, "\n"));
  const own = textOf(settings, "backlog_directory");
  const folder = /^backlog\.config\./.test(path5.basename(config)) ? path5.join(path5.dirname(config), own ?? "backlog") : path5.dirname(config);
  const listed = listOf(settings, "statuses");
  const statuses = listed.length > 0 ? listed : DEFAULT_STATUSES;
  const levels = listOf(settings, "priorities");
  const priorities = levels.length > 0 ? levels : ["High", "Medium", "Low"];
  const prefix = textOf(settings, "task_prefix") ?? "task";
  const board2 = path5.join(folder, "tasks");
  const archive = path5.join(folder, "archive", "tasks");
  const completed = path5.join(folder, "completed");
  const files = (at) => existsSync3(at) ? readdirSync(at).filter((name) => name.endsWith(".md")).map((name) => path5.join(at, name)) : [];
  const unread = /* @__PURE__ */ new Set();
  function read(file, archived) {
    const doc = readDoc(file);
    const id = doc && textOf(doc.blocks, "id");
    if (!doc || !id) {
      unread.add(path5.basename(file));
      return void 0;
    }
    const { blocks } = doc;
    return {
      id,
      title: textOf(blocks, "title") ?? "",
      status: textOf(blocks, "status") ?? statuses[0] ?? "",
      priority: textOf(blocks, "priority"),
      labels: listOf(blocks, "labels"),
      parentTaskId: textOf(blocks, "parent_task_id"),
      references: listOf(blocks, "references"),
      createdAt: dateOf(textOf(blocks, "created_date")),
      updatedAt: dateOf(textOf(blocks, "updated_date")),
      description: descriptionIn(doc.body)?.text || null,
      ordinal: Number(textOf(blocks, "ordinal") ?? Infinity),
      archived,
      file
    };
  }
  const list = () => files(board2).flatMap((file) => read(file, false) ?? []).sort((a, b) => byId(a.id, b.id));
  const away = () => [...files(archive), ...files(completed)].flatMap((file) => read(file, true) ?? []);
  let known;
  const index = () => known ??= new Map([...away(), ...list()].map((task) => [task.id.toLowerCase(), task]));
  function find(id) {
    const key = (/^\d/.test(id) ? `${prefix}-${id}` : id).toLowerCase();
    let task = index().get(key);
    if (!task || !existsSync3(task.file)) {
      known = void 0;
      task = index().get(key);
    }
    const fresh = task && read(task.file, task.archived);
    if (!fresh) throw new Refused({ kind: "task", value: id });
    return fresh;
  }
  const named = (kind, name) => {
    const from = kind === "status" ? statuses : priorities;
    const found = from.find((one) => one.toLowerCase() === name.trim().toLowerCase());
    if (found === void 0) throw new Refused({ kind, value: name, list: from });
    return found;
  };
  function create(input) {
    const title = oneLine(input.title);
    if (!title) throw new Refused({ kind: "title" });
    const status = named("status", input.status ?? textOf(settings, "default_status") ?? statuses[0] ?? "");
    const priority = input.priority ? named("priority", input.priority).toLowerCase() : void 0;
    const parent = input.parent ? find(input.parent) : void 0;
    if (parent?.archived) throw new Refused({ kind: "archived", value: parent.id });
    known = void 0;
    const all = [...index().values()];
    const above = parent ? partsOf(parent.id) : [];
    const taken = all.map((one) => partsOf(one.id)).filter((one) => one.length > above.length && above.every((n, i) => one[i] === n));
    const id = `${parent ? `${parent.id}.` : `${prefix.toUpperCase()}-`}${Math.max(0, ...taken.map((one) => one[above.length] ?? 0)) + 1}`;
    const ordinal = Math.max(0, ...all.map((one) => one.ordinal).filter(Number.isFinite)) + 1e3;
    const blocks = [{ key: "ordinal", lines: [`ordinal: ${ordinal}`] }];
    put(blocks, "id", id);
    put(blocks, "title", title);
    put(blocks, "status", status);
    put(blocks, "assignee", []);
    put(blocks, "created_date", now());
    put(blocks, "labels", input.labels ?? []);
    put(blocks, "dependencies", []);
    if (input.references?.length) put(blocks, "references", input.references);
    if (parent) put(blocks, "parent_task_id", parent.id);
    if (priority) put(blocks, "priority", priority);
    const name = title.replace(/[^\p{L}\p{N}_.]+/gu, "-").replace(/^[-.]+/, "").slice(0, 80).replace(/[-.]+$/, "");
    mkdirSync2(board2, { recursive: true });
    const file = path5.join(board2, `${id.toLowerCase()} - ${name || "task"}.md`);
    writeDoc(file, { blocks, body: withDescription("", input.description ?? ""), eol: "\n" }, true);
    const made = read(file, false);
    index().set(id.toLowerCase(), made);
    return made;
  }
  function edit(id, change2) {
    const task = find(id);
    if (task.archived) throw new Refused({ kind: "archived", value: task.id });
    const doc = readDoc(task.file);
    const { blocks } = doc;
    const before = JSON.stringify([blocks, doc.body]);
    if (change2.title !== void 0) {
      const title = oneLine(change2.title);
      if (!title) throw new Refused({ kind: "title" });
      if (title !== task.title) put(blocks, "title", title);
    }
    if (change2.status !== void 0) {
      const status = named("status", change2.status);
      if (status !== task.status) put(blocks, "status", status);
    }
    if (change2.priority) {
      const priority = named("priority", change2.priority).toLowerCase();
      if (priority !== task.priority) put(blocks, "priority", priority);
    }
    if (change2.addLabels || change2.removeLabels) {
      const labels = [.../* @__PURE__ */ new Set([...task.labels.filter((one) => !change2.removeLabels?.includes(one)), ...change2.addLabels ?? []])];
      if (labels.join("\n") !== task.labels.join("\n")) put(blocks, "labels", labels);
    }
    const refs = [.../* @__PURE__ */ new Set([...task.references, ...change2.addRefs ?? []])];
    if (refs.length !== task.references.length) put(blocks, "references", refs);
    if (change2.description !== void 0 && change2.description.trim() !== (task.description ?? "")) doc.body = withDescription(doc.body, change2.description);
    if (JSON.stringify([blocks, doc.body]) === before) return task;
    put(blocks, "updated_date", now(), "labels");
    writeDoc(task.file, doc);
    return find(task.id);
  }
  function archiveTask(id) {
    const task = find(id);
    if (task.archived) throw new Refused({ kind: "archived", value: task.id });
    mkdirSync2(archive, { recursive: true });
    const to = path5.join(archive, path5.basename(task.file));
    if (existsSync3(to)) throw new Refused({ kind: "file", value: to });
    renameSync2(task.file, to);
    known = void 0;
    return find(task.id);
  }
  return { statuses, priorities, unread, list, find, create, edit, archive: archiveTask };
}
function initProject(folder, statuses) {
  const config = path5.join(folder, "backlog", "config.yml");
  mkdirSync2(path5.join(folder, "backlog", "tasks"), { recursive: true });
  const quoted = (text2) => JSON.stringify(text2);
  writeFileSync3(
    config,
    [
      `project_name: ${quoted(path5.basename(folder) || "project")}`,
      `default_status: ${quoted(statuses[0] ?? "")}`,
      `statuses: [${statuses.map(quoted).join(", ")}]`,
      "labels: []",
      "date_format: yyyy-mm-dd",
      "remote_operations: false",
      "auto_commit: false",
      'task_prefix: "task"',
      ""
    ].join("\n"),
    { flag: "wx" }
  );
  return config;
}
function engine(store) {
  const answer = (argv) => {
    const [area, verb, ...rest] = argv;
    if (area === "config") return (rest[0] === "priorities" ? store.priorities : store.statuses).join(", ");
    if (verb === "list") return JSON.stringify({ kind: "task-list", tasks: store.list() });
    if (verb === "view") return JSON.stringify({ kind: "task-view", task: store.find(rest[0] ?? "") });
    const given = /* @__PURE__ */ new Map();
    const words = [];
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i];
      if (word === "--") {
        words.push(...rest.slice(i + 1));
        break;
      }
      if (word.startsWith("-")) given.set(word, [...given.get(word) ?? [], rest[++i] ?? ""]);
      else words.push(word);
    }
    const one = (...names) => names.map((name) => given.get(name)?.[0]).find((value2) => value2 !== void 0);
    const [status, priority, description] = [one("-s", "--status"), one("--priority"), one("-d")];
    if (verb === "create") {
      const made = store.create({ title: words[0] ?? "", status, priority, description, labels: given.get("-l"), references: given.get("--ref"), parent: one("-p") });
      return `Created task ${made.id}`;
    }
    if (verb !== "edit") throw new Error(`Unknown command: ${argv.join(" ")}`);
    store.edit(words[0] ?? "", {
      title: one("-t"),
      status,
      priority,
      description,
      addLabels: given.get("--add-label"),
      removeLabels: given.get("--remove-label"),
      addRefs: given.get("--add-ref")
    });
    return "";
  };
  return async (argv) => {
    try {
      return { ok: true, stdout: answer(argv), stderr: "" };
    } catch (error) {
      return { ok: false, stdout: "", stderr: error.message };
    }
  };
}

// strings.ts
var en2 = {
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
  badOption: (name, value2) => `${name}: \u201C${value2}\u201D is not valid. See backlog-sync --help.`,
  oneFile: "Give one CSV file only.",
  csvBoth: "A CSV is read only: --mode both needs the API.",
  noBacklog: "The program given with --backlog could not be started.",
  noProjectHere: "There are no tasks in this folder yet. Go to your project\u2019s folder, or set this one up with: backlog-sync setup",
  badState: (file, why) => `Could not read what was kept of this project (${file}): ${why}`,
  noList: (why) => `The tasks could not be read: ${why}`,
  needUrl: "Reading the API needs Redmine\u2019s URL: backlog-sync --url https://redmine.example.com --project my-app\nWith no API key, export the issues to CSV and run: backlog-sync issues.csv",
  needProject: "The project\u2019s identifier is missing: --project my-app (as in its URL).",
  needKey: "The API key is missing. Run backlog-sync setup to save it, or put it in the REDMINE_API_KEY environment variable (Redmine: My account \u2192 API access key).\nWith no key, export the issues to CSV and run: backlog-sync issues.csv",
  badKey: "The API key holds characters it cannot have.",
  wrongKey: "Redmine refused the API key (401). Set another with backlog-sync setup, or in REDMINE_API_KEY.",
  redirect: (to) => `Redmine answers from another address (${to}). Set that one with --url.`,
  plainHttp: "Careful: the URL is http://, so the API key travels unencrypted.",
  bothOn: (n) => `Both ways: your changes and new tasks will be sent to Redmine. The ${n} tasks with no issue there are now will not.`,
  mapStatus: "Statuses",
  mapPriority: "Priorities",
  mapHint: 'Change one with --status "Redmine=yours" or --priority "Redmine=yours".',
  leftAlone: "(left alone)",
  noSuchStatus: (name, list) => `\u201C${name}\u201D does not exist. There is: ${list}.`,
  notInRedmine: (name) => `No issue read has \u201C${name}\u201D: check how it is written in Redmine.`,
  created: "new",
  updated: "updated",
  sent: "to Redmine",
  label: "label",
  parentFailed: (key, parent) => `#${key} was not created: its parent #${parent} could not be. Run it again to retry.`,
  notRead: (task) => `${task} could not be read, so it was left alone.`,
  away: (keys) => `Their task is archived or completed, so it was left alone: ${keys}.`,
  notTaken: (key, status) => `Redmine did not take the status \u201C${status}\u201D for #${key} (its workflow may not allow it).`,
  conflict: (key, task, field) => `#${key} (${task}): the ${field} changed on both sides`,
  ask: "  [r] use Redmine\u2019s   [t] keep your task\u2019s   [Enter] decide later: ",
  remoteAnswer: "r",
  localAnswer: "t",
  pending: "Conflicts left to settle (neither side was changed):",
  pendingHint: "Run it again in an interactive terminal to choose.",
  differs: "Changed in your tasks, to copy into Redmine by hand:",
  descriptionDiffers: (task) => `description changed (see: backlog-sync show ${task})`,
  done: (n) => `${n.read} issues read \xB7 ${n.created} tasks created \xB7 ${n.updated} updated${n.sent ? ` \xB7 ${n.sent} sent to Redmine` : ""} \xB7 ${n.conflicts} conflicts left`,
  dryRun: "Dry run: nothing was changed.",
  settings: "Settings",
  keptIn: "Kept in",
  keySet: "set",
  keyMissing: "not set",
  yourTask: "Your task",
  setupIntro: "Setup. Enter accepts what is between [brackets]; Ctrl+C leaves.",
  setupLeft: "Setup left unfinished: the Redmine settings were not changed. Run it again with: backlog-sync setup",
  needTerminal: "The setup asks questions, so it needs an interactive terminal. Without one, use the options in backlog-sync help.",
  yesNo: "[Y/n]",
  number: "Number",
  yours: "yours",
  askHere: (folder) => `This folder has no tasks yet: ${folder}
Keep this project\u2019s tasks here (in a \u201Cbacklog\u201D folder)?`,
  askStatuses: "Your statuses, in order and separated by commas",
  whichSource: "Where do the issues come from?",
  sourceApi: "Redmine\u2019s API (needs your API key)",
  sourceCsv: "A CSV file exported from Redmine",
  askUrl: "Your Redmine\u2019s address (you can paste the project\u2019s page)",
  askUrlCsv: "Your Redmine\u2019s address, so tasks link to it (optional, Enter to skip)",
  usingKey: (from) => `Using the key in ${from}.`,
  inVariable: "environment variable",
  ignored: (lines) => `Added to .gitignore: ${lines}`,
  askSaveKey: (file) => `Save the key in this project, in ${file}? (plain text, ignored by Git)`,
  keySaved: (file) => `Key saved in ${file}. Any program that can read this folder can read it.`,
  keyNotSaved: (file) => `The key was not saved: Git would take ${file}. Check .gitignore, or whether the file is already in Git.`,
  whereKey: "Your API key is in Redmine: My account \u2192 API access key \u2192 Show.",
  askKey: "Paste it here (it is not shown): ",
  notRedmine: (url) => `${url} does not answer as Redmine\u2019s API: check the address, or ask whether its REST API is enabled.`,
  keyWorks: "The key works.",
  noProjects: "That key can see no project in Redmine.",
  whichProject: "Which project is connected to this folder?",
  moreProjects: (n) => `\u2026 and ${n} more: type part of the name to search`,
  numberOrSearch: "Number, or part of the name",
  noneFound: (text2) => `No project has \u201C${text2}\u201D.`,
  whichIssues: "Which issues?",
  issuesAll: "All of the project",
  issuesMine: "Only those assigned to me",
  whichFormat: "How does your Redmine write a heading in a description? (If unsure, press Enter)",
  formatTextile: "\u201Ch2. Title\u201D (Textile)",
  formatMarkdown: "\u201C## Title\u201D (Markdown)",
  changeOne: "Enter if they are right, or the number to change: ",
  setupSaved: (file) => `Saved in ${file} (without the key).`,
  askPreview: "See now what it would bring, without changing anything?",
  askGo: "Do it now?",
  nextCsv: "Export the issues to CSV and run: backlog-sync issues.csv",
  nextApi: "To sync: backlog-sync",
  nextKey: "The key was not saved. In each new terminal, set it first: read -rs REDMINE_API_KEY && export REDMINE_API_KEY",
  nextKeyWindows: 'The key was not saved. In each new terminal (PowerShell), set it first: $env:REDMINE_API_KEY = Read-Host "API key"',
  none: "(none)",
  more: (n) => `${n} earlier (board --all)`,
  isArchived: "archived",
  fieldStatus: "Status",
  fieldPriority: "Priority",
  fieldLabels: "Labels",
  fieldParent: "Parent",
  fieldChildren: "Subtasks",
  fieldRefs: "References",
  fieldFile: "File",
  ready: (folder) => `Ready: tasks will be kept in ${folder}. Next: backlog-sync new "Title", or backlog-sync issues.csv`,
  already: (folder) => `This project already keeps tasks in ${folder}.`,
  badWords: (command) => `backlog-sync ${command}: that is not how it is used. See backlog-sync help.`,
  noTask: (id) => id ? `There is no task \u201C${id}\u201D.` : "Say which task, for example: backlog-sync show 3",
  archivedTask: (id) => `${id} is archived, so it cannot be changed.`,
  noTitle: "A task needs a title.",
  fileThere: (file) => `There is already a file ${file}; nothing was changed.`,
  unread: (files) => `Not task files, or damaged; left alone: ${files}`
};
var es2 = {
  help: `backlog-sync: un tablero de tareas en la terminal, al d\xEDa con Redmine.

Tareas (archivos Markdown en la carpeta backlog del proyecto):
  backlog-sync setup           te pregunta lo necesario y lo deja configurado (empieza por aqu\xED)
  backlog-sync init            solo prepara esta carpeta para guardar tareas
  backlog-sync board           muestra el tablero (--all: todas las terminadas)
  backlog-sync show 3          muestra una tarea
  backlog-sync new "T\xEDtulo"    crea una; admite --text --status --priority --label --parent
  backlog-sync edit 3          la cambia; admite --title --text --status --priority --label --remove-label
  backlog-sync move 3 Done     la mueve a un estado
  backlog-sync archive 3       la quita del tablero (el archivo se conserva)

Redmine:
  backlog-sync issues.csv      lee un CSV exportado por Redmine (nunca escribe en Redmine)
  backlog-sync                 lee la API de Redmine; necesita --url, --project y REDMINE_API_KEY
  backlog-sync help            muestra esta ayuda

Qu\xE9 hace la sincronizaci\xF3n:
  - crea una tarea por petici\xF3n, y actualiza su t\xEDtulo, estado, prioridad y descripci\xF3n
  - pone el tipo como etiqueta, y las subtareas bajo su padre
  - pregunta con qu\xE9 lado quedarse si el mismo campo cambi\xF3 en los dos
  - lista lo que cambiaste en tus tareas, para pasarlo a mano a Redmine
  - con --mode both, env\xEDa a Redmine tus cambios y las tareas nuevas
  - nunca borra nada, en ning\xFAn lado
Cada carpeta se conecta a un proyecto de Redmine.

Opciones al sincronizar, que se recuerdan para el proyecto:
  --url <url>                  la URL de Redmine; con un CSV, las tareas enlazan a ella en vez de a "#12"
  --project <id>               el identificador del proyecto, como en su URL (API)
  --mode read|both             read: solo desde Redmine (por defecto); both: tambi\xE9n hacia Redmine (API)
  --assigned all|me            todas las peticiones, o solo las asignadas a ti (API)
  --format textile|markdown    c\xF3mo escribe tu Redmine las descripciones (por defecto: textile)
  --types on|off               el tipo como etiqueta, y las subtareas bajo su padre (por defecto: on)
  --status "Resuelta=Done"     a cu\xE1l de tus estados va uno de Redmine; se puede repetir
  --priority "Urgente=High"    lo mismo con una prioridad; "Urgente=" no la toca

Solo para esta vez:
  --dry-run                    dice lo que har\xEDa, sin cambiar nada
  --config                     muestra (y guarda) la configuraci\xF3n del proyecto, sin sincronizar
  --lang en|es                 el idioma de los mensajes
  --help, --version

La clave de API se lee de la variable de entorno REDMINE_API_KEY, o del archivo .backlog-sync.env
del proyecto, donde setup puede guardarla. Nunca se muestra. init y setup a\xF1aden al .gitignore
lo que crean.`,
  badOption: (name, value2) => `${name}: \xAB${value2}\xBB no es v\xE1lido. Mira backlog-sync --help.`,
  oneFile: "Indica un solo archivo CSV.",
  csvBoth: "Un CSV es de solo lectura: --mode both necesita la API.",
  noBacklog: "No se pudo iniciar el programa indicado con --backlog.",
  noProjectHere: "Esta carpeta a\xFAn no tiene tareas. Ve a la de tu proyecto, o configura esta con: backlog-sync setup",
  badState: (file, why) => `No se pudo leer lo guardado de este proyecto (${file}): ${why}`,
  noList: (why) => `No se pudieron leer las tareas: ${why}`,
  needUrl: "Para leer la API hace falta la URL de Redmine: backlog-sync --url https://redmine.example.com --project mi-app\nSin clave de API, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv",
  needProject: "Falta el identificador del proyecto: --project mi-app (como en su URL).",
  needKey: "Falta la clave de API. Ejecuta backlog-sync setup para guardarla, o ponla en la variable de entorno REDMINE_API_KEY (Redmine: Mi cuenta \u2192 Clave de acceso de la API).\nSin clave, exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv",
  badKey: "La clave de API contiene caracteres que no puede tener.",
  wrongKey: "Redmine rechaz\xF3 la clave de API (401). Pon otra con backlog-sync setup, o en REDMINE_API_KEY.",
  redirect: (to) => `Redmine responde desde otra direcci\xF3n (${to}). Pon esa con --url.`,
  plainHttp: "Cuidado: la URL es http://, as\xED que la clave de API viaja sin cifrar.",
  bothOn: (n) => `Bidireccional: tus cambios y las tareas nuevas se enviar\xE1n a Redmine. Las ${n} tareas sin petici\xF3n que hay ahora, no.`,
  mapStatus: "Estados",
  mapPriority: "Prioridades",
  mapHint: 'Cambia una con --status "Redmine=tuyo" o --priority "Redmine=tuya".',
  leftAlone: "(no se toca)",
  noSuchStatus: (name, list) => `\xAB${name}\xBB no existe. Hay: ${list}.`,
  notInRedmine: (name) => `Ninguna petici\xF3n le\xEDda tiene \xAB${name}\xBB: revisa c\xF3mo se escribe en Redmine.`,
  created: "nueva",
  updated: "actualizada",
  sent: "a Redmine",
  label: "etiqueta",
  parentFailed: (key, parent) => `#${key} no se cre\xF3: tampoco se pudo crear su padre #${parent}. Vuelve a ejecutarlo para reintentarlo.`,
  notRead: (task) => `${task} no se pudo leer, as\xED que no se toc\xF3.`,
  away: (keys) => `Su tarea est\xE1 archivada o completada, as\xED que no se toc\xF3: ${keys}.`,
  notTaken: (key, status) => `Redmine no acept\xF3 el estado \xAB${status}\xBB para #${key} (puede que su flujo de trabajo no lo permita).`,
  conflict: (key, task, field) => `#${key} (${task}): ${field} cambi\xF3 en los dos lados`,
  ask: "  [r] usar lo de Redmine   [t] conservar lo de tu tarea   [Intro] decidir luego: ",
  remoteAnswer: "r",
  localAnswer: "t",
  pending: "Conflictos sin resolver (no se toc\xF3 ninguno de los dos lados):",
  pendingHint: "Vuelve a ejecutarlo en una terminal interactiva para elegir.",
  differs: "Cambiado en tus tareas, para pasar a mano a Redmine:",
  descriptionDiffers: (task) => `descripci\xF3n cambiada (mira: backlog-sync show ${task})`,
  done: (n) => `${n.read} peticiones le\xEDdas \xB7 ${n.created} tareas creadas \xB7 ${n.updated} actualizadas${n.sent ? ` \xB7 ${n.sent} enviadas a Redmine` : ""} \xB7 ${n.conflicts} conflictos pendientes`,
  dryRun: "Simulaci\xF3n: no se cambi\xF3 nada.",
  settings: "Configuraci\xF3n",
  keptIn: "Guardada en",
  keySet: "puesta",
  keyMissing: "sin poner",
  yourTask: "Tu tarea",
  setupIntro: "Configuraci\xF3n. Intro acepta lo que va entre [corchetes]; Ctrl+C sale.",
  setupLeft: "Configuraci\xF3n sin terminar: no se cambi\xF3 la conexi\xF3n con Redmine. Vuelve a empezar con: backlog-sync setup",
  needTerminal: "El configurador hace preguntas, as\xED que necesita una terminal interactiva. Sin ella, usa las opciones de backlog-sync help.",
  yesNo: "[S/n]",
  number: "N\xFAmero",
  yours: "tuyo",
  askHere: (folder) => `Esta carpeta a\xFAn no tiene tareas: ${folder}
\xBFGuardar aqu\xED las de este proyecto (en una carpeta \xABbacklog\xBB)?`,
  askStatuses: "Tus estados, en orden y separados por comas",
  whichSource: "\xBFDe d\xF3nde salen las peticiones?",
  sourceApi: "De la API de Redmine (necesita tu clave de API)",
  sourceCsv: "De un archivo CSV exportado de Redmine",
  askUrl: "Direcci\xF3n de tu Redmine (puedes pegar la p\xE1gina del proyecto)",
  askUrlCsv: "Direcci\xF3n de tu Redmine, para enlazar las tareas (opcional, Intro para saltar)",
  usingKey: (from) => `Se usa la clave de ${from}.`,
  inVariable: "variable de entorno",
  ignored: (lines) => `A\xF1adido al .gitignore: ${lines}`,
  askSaveKey: (file) => `\xBFGuardar la clave en este proyecto, en ${file}? (texto sin cifrar, ignorado por Git)`,
  keySaved: (file) => `Clave guardada en ${file}. Cualquier programa que pueda leer esta carpeta puede leerla.`,
  keyNotSaved: (file) => `La clave no se guard\xF3: Git incluir\xEDa ${file}. Revisa el .gitignore, o si el archivo ya est\xE1 en Git.`,
  whereKey: "Tu clave de API est\xE1 en Redmine: Mi cuenta \u2192 Clave de acceso de la API \u2192 Mostrar.",
  askKey: "P\xE9gala aqu\xED (no se muestra): ",
  notRedmine: (url) => `${url} no responde como la API de Redmine: revisa la direcci\xF3n, o pregunta si su API REST est\xE1 activada.`,
  keyWorks: "La clave funciona.",
  noProjects: "Esa clave no puede ver ning\xFAn proyecto en Redmine.",
  whichProject: "\xBFQu\xE9 proyecto se conecta a esta carpeta?",
  moreProjects: (n) => `\u2026 y ${n} m\xE1s: escribe parte del nombre para buscar`,
  numberOrSearch: "N\xFAmero, o parte del nombre",
  noneFound: (text2) => `Ning\xFAn proyecto tiene \xAB${text2}\xBB.`,
  whichIssues: "\xBFQu\xE9 peticiones?",
  issuesAll: "Todas las del proyecto",
  issuesMine: "Solo las asignadas a m\xED",
  whichFormat: "\xBFC\xF3mo escribe tu Redmine un t\xEDtulo dentro de una descripci\xF3n? (Si no lo sabes, pulsa Intro)",
  formatTextile: "\xABh2. T\xEDtulo\xBB (Textile)",
  formatMarkdown: "\xAB## T\xEDtulo\xBB (Markdown)",
  changeOne: "Intro si est\xE1n bien, o el n\xFAmero que quieras cambiar: ",
  setupSaved: (file) => `Guardado en ${file} (sin la clave).`,
  askPreview: "\xBFVer ahora qu\xE9 traer\xEDa, sin cambiar nada?",
  askGo: "\xBFHacerlo ahora?",
  nextCsv: "Exporta las peticiones a CSV y ejecuta: backlog-sync issues.csv",
  nextApi: "Para sincronizar: backlog-sync",
  nextKey: "La clave no se ha guardado. En cada terminal nueva, ponla antes: read -rs REDMINE_API_KEY && export REDMINE_API_KEY",
  nextKeyWindows: 'La clave no se ha guardado. En cada terminal nueva (PowerShell), ponla antes: $env:REDMINE_API_KEY = Read-Host "Clave de API"',
  none: "(ninguna)",
  more: (n) => `${n} anteriores (board --all)`,
  isArchived: "archivada",
  fieldStatus: "Estado",
  fieldPriority: "Prioridad",
  fieldLabels: "Etiquetas",
  fieldParent: "Padre",
  fieldChildren: "Subtareas",
  fieldRefs: "Referencias",
  fieldFile: "Archivo",
  ready: (folder) => `Listo: las tareas se guardar\xE1n en ${folder}. Ahora: backlog-sync new "T\xEDtulo", o backlog-sync issues.csv`,
  already: (folder) => `Este proyecto ya guarda tareas en ${folder}.`,
  badWords: (command) => `backlog-sync ${command}: as\xED no se usa. Mira backlog-sync help.`,
  noTask: (id) => id ? `No hay ninguna tarea \xAB${id}\xBB.` : "Indica qu\xE9 tarea, por ejemplo: backlog-sync show 3",
  archivedTask: (id) => `${id} est\xE1 archivada, as\xED que no se puede cambiar.`,
  noTitle: "Una tarea necesita un t\xEDtulo.",
  fileThere: (file) => `Ya existe un archivo ${file}; no se cambi\xF3 nada.`,
  unread: (files) => `No son archivos de tareas, o est\xE1n da\xF1ados; no se tocan: ${files}`
};
var texts = (language) => ({ en: en2, es: es2 })[language];

// sync.ts
var UNKNOWN = "\0unknown";
var json = (text2) => {
  try {
    return JSON.parse(text2);
  } catch {
    return void 0;
  }
};
var same2 = (a, b) => (a ?? "").replace(/\r\n/g, "\n").trimEnd() === (b ?? "").replace(/\r\n/g, "\n").trimEnd();
var labelOf = (type) => type?.replace(/,/g, " ").trim() || void 0;
async function each(list, work, atOnce = 6) {
  const queue = [...list];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let one = queue.shift(); one !== void 0; one = queue.shift()) await work(one);
    })
  );
}
async function listTasks(backlog, t) {
  const run2 = await backlog(args.list());
  const tasks = run2.ok ? readTaskList(json(run2.stdout)) : void 0;
  if (!tasks) throw new Problem(t.noList(errorLine(run2.stderr, "?")));
  return tasks;
}
var fieldsOf = (task) => ({
  title: task.title,
  status: task.status,
  priority: task.priority?.toLowerCase() ?? null
});
async function sync(input) {
  const { source, state, backlog, isDryRun, t, shared, say: say2 } = input;
  const { settings, links } = state;
  const { api } = source;
  const mode = api ? settings.mode : "read";
  const isStructured = settings.structure !== false;
  const base = normalizeUrl(settings.url);
  const warnings = [...source.warnings];
  let isPartial = false;
  const fail = (text2) => {
    warnings.push(text2);
    isPartial = true;
  };
  const result = { created: 0, updated: 0, sent: 0 };
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  const tasks = await listTasks(backlog, t);
  const byId2 = new Map(tasks.map((task) => [task.id, task]));
  const skipped = /* @__PURE__ */ new Set();
  const away = [];
  const drop = (key) => {
    const link = links[key];
    if (!settings.excluded.includes(link.taskId)) settings.excluded.push(link.taskId);
    delete links[key];
  };
  await each(source.items, async (item) => {
    const link = links[item.key];
    if (!link) return;
    const task = byId2.get(link.taskId);
    if (task) {
      if (link.needsRef && !isDryRun && (await backlog(args.addRef(task.id, item.url))).ok) delete link.needsRef;
      else if (!link.needsRef && !task.references.some((ref) => namesIssue(ref, item.key))) drop(item.key);
      return;
    }
    const run2 = await backlog(args.view(link.taskId));
    const found = run2.ok ? readTaskView(json(run2.stdout)) : void 0;
    if (found?.references.some((ref) => namesIssue(ref, item.key))) {
      away.push(`#${item.key} (${link.taskId})`);
      skipped.add(item.key);
    } else if (found || /not found/i.test(run2.stderr)) drop(item.key);
    else {
      fail(t.notRead(link.taskId));
      skipped.add(item.key);
    }
  });
  if (away.length > 0) warnings.push(t.away(away.join(", ")));
  const taken = new Set(Object.values(links).map((link) => link.taskId));
  const adopted = /* @__PURE__ */ new Set();
  for (const item of source.items) {
    if (links[item.key]) continue;
    const task = tasks.find((one) => !taken.has(one.id) && one.references.some((ref) => isRefOf(ref, item.key, base)));
    if (!task) continue;
    taken.add(task.id);
    adopted.add(item.key);
    links[item.key] = { taskId: task.id, base: { title: UNKNOWN, status: UNKNOWN, priority: UNKNOWN, description: UNKNOWN } };
  }
  const local = new Map(tasks.map((task) => [task.id, { id: task.id, references: task.references, fields: fieldsOf(task) }]));
  await each(source.items, async (item) => {
    const link = links[item.key];
    const task = link && byId2.get(link.taskId);
    if (!link || !task || skipped.has(item.key)) return;
    const mine = local.get(task.id);
    mine.fields.title = settle(task.title, item.fields.title, link.base.title);
    const isDue = needsRead(task.updatedAt, state.lastSync) || state.dirty.includes(item.key) || isDescriptionNew(item, link);
    if (!item.skip?.includes("description") && isDue) {
      const run2 = await backlog(args.view(task.id));
      const detail = run2.ok ? readTaskView(json(run2.stdout)) : void 0;
      if (!detail) {
        fail(t.notRead(task.id));
        skipped.add(item.key);
        if (adopted.has(item.key)) delete links[item.key];
        return;
      }
      mine.fields.description = settle(detail.description ?? "", item.fields.description, link.base.description);
    }
    if (adopted.has(item.key)) {
      for (const field of FIELDS) {
        if (!item.skip?.includes(field) && same2(mine.fields[field], item.fields[field])) link.base = { ...link.base, [field]: item.fields[field] };
      }
    }
  });
  const items = source.items.filter((item) => !skipped.has(item.key));
  const planned = plan({
    remote: items,
    local: [...local.values()],
    links,
    conflicts: [],
    mode,
    excluded: settings.excluded,
    createsRemote: true,
    ownsRef: (ref) => /^#\d+$/.test(ref) || base !== void 0 && issueIdOf(base, ref) !== void 0,
    askOnClash: true
  });
  const byKey = new Map(items.map((item) => [item.key, item]));
  const pending = /* @__PURE__ */ new Map();
  for (const action of planned.actions) {
    if (action.kind !== "update-local" && action.kind !== "update-remote") continue;
    const fields = pending.get(action.key) ?? /* @__PURE__ */ new Set();
    for (const field of changedFields(action.change)) fields.add(field);
    pending.set(action.key, fields);
  }
  const next = {};
  for (const item of items) {
    const old = links[item.key];
    const now2 = planned.links[item.key];
    if (!old || !now2?.taskId) continue;
    const agreed = { ...now2.base };
    for (const field of FIELDS) {
      const isAbsent = item.skip?.includes(field) || field === "priority" && item.fields.priority === null;
      if (isAbsent || pending.get(item.key)?.has(field)) Object.assign(agreed, { [field]: old.base[field] });
    }
    next[item.key] = { ...old, base: agreed };
  }
  if (!isDryRun) Object.assign(links, next);
  const agree = (key, change2) => {
    const link = links[key];
    if (link) link.base = { ...link.base, ...change2 };
  };
  const take = (taskId, change2) => {
    const mine = local.get(taskId);
    if (mine) Object.assign(mine.fields, change2);
  };
  const textile = (change2) => typeof change2.description !== "string" || settings.textFormat === "markdown" ? change2 : { ...change2, description: markdownToTextile(change2.description) };
  const lists = { statuses: source.statuses, priorities: source.priorities };
  const names = (change2) => changedFields(change2).map((field) => shared.fieldNames[field]).join(", ");
  async function updateLocal(key, taskId, change2) {
    const run2 = await backlog(args.editFields(taskId, change2));
    if (!run2.ok) {
      fail(shared.localFailed(taskId, errorLine(run2.stderr, "?")));
      return false;
    }
    agree(key, change2);
    take(taskId, change2);
    return true;
  }
  async function updateRemote(key, taskId, change2) {
    if (!api) return false;
    const body = issueBody(textile(change2), source.maps, lists, source.meta[key]);
    const went = { ...change2 };
    for (const field of body.skipped) {
      fail(field === "status" ? shared.statusNotSent(taskId, change2.status ?? "") : shared.priorityNotSent(taskId, change2.priority ?? ""));
      delete went[field];
    }
    if (Object.keys(body.issue).length === 0) return false;
    try {
      await api.update(key, body.issue);
      if (went.status !== void 0 && await api.statusOf(key) !== body.issue.status_id) {
        fail(t.notTaken(key, went.status));
        delete went.status;
      }
    } catch (error) {
      fail(shared.refused(key, error.message));
      return false;
    }
    agree(key, went);
    return Object.keys(went).length > 0;
  }
  const sends = planned.actions.some((action) => action.kind === "create-remote");
  const me = api && settings.onlyMine && sends && !isDryRun ? await api.me() : void 0;
  const failed = /* @__PURE__ */ new Set();
  for (const action of planned.actions) {
    if (action.kind === "create-local") {
      const { key, fields, parentKey } = action;
      const label = isStructured ? labelOf(action.type) : void 0;
      if (isStructured && parentKey && failed.has(parentKey)) {
        failed.add(key);
        fail(t.parentFailed(key, parentKey));
        continue;
      }
      const parentTask = isStructured && parentKey ? links[parentKey]?.taskId : void 0;
      const parent = parentTask && byId2.has(parentTask) ? parentTask : void 0;
      const under = isStructured && parentKey && (parent || isDryRun && byKey.has(parentKey)) ? ` \u21B3 ${parent ?? `#${parentKey}`}` : "";
      let id = "";
      if (!isDryRun) {
        const [task, create, title, ...rest] = args.createFrom(fields, action.url, { label, parent });
        const run2 = await backlog([task, create, ...rest, "--", title]);
        const made = run2.ok ? createdId(run2.stdout) : void 0;
        if (!made) {
          failed.add(key);
          fail(shared.localFailed(`#${key}`, errorLine(run2.stderr, "?")));
          continue;
        }
        id = `${made} `;
        links[key] = { taskId: made, base: fields, ...label ? { type: label } : {} };
        byId2.set(made, { title: fields.title });
        local.set(made, { id: made, references: [action.url], fields: { ...fields } });
      }
      result.created++;
      say2(`+ #${key} ${id}${fields.title} [${fields.status}] ${t.created}${under}`);
    } else if (action.kind === "update-local") {
      if (!isDryRun && !await updateLocal(action.key, action.taskId, action.change)) continue;
      if (isDryRun) take(action.taskId, action.change);
      result.updated++;
      say2(`~ #${action.key} ${action.taskId} ${t.updated}: ${names(action.change)}`);
    } else if (action.kind === "update-remote") {
      if (!isDryRun && !await updateRemote(action.key, action.taskId, action.change)) continue;
      result.sent++;
      say2(`\u2192 #${action.key} ${action.taskId} ${t.sent}: ${names(action.change)}`);
    } else if (api && base) {
      const { taskId } = action;
      if (isDryRun) {
        result.sent++;
        say2(`\u2192 ${taskId} ${t.sent}: ${action.fields.title}`);
        continue;
      }
      if (settings.onlyMine && me === void 0) {
        fail(shared.noMe(taskId));
        continue;
      }
      const run2 = await backlog(args.view(taskId));
      const detail = run2.ok ? readTaskView(json(run2.stdout)) : void 0;
      if (!detail) {
        fail(t.notRead(taskId));
        continue;
      }
      const fields = { ...action.fields, description: detail.description ?? "" };
      let id;
      try {
        id = await api.create({ ...issueBody(textile(fields), source.maps, lists).issue, ...me === void 0 ? {} : { assigned_to_id: me } });
      } catch (error) {
        fail(shared.refused(taskId, error.message));
        continue;
      }
      const linked = await backlog(args.addRef(taskId, issueUrl(base, id)));
      links[String(id)] = { taskId, base: fields, ...linked.ok ? {} : { needsRef: true } };
      result.sent++;
      say2(`\u2192 #${id} ${taskId} ${t.sent}: ${fields.title}`);
    }
  }
  if (isStructured && !isDryRun) {
    for (const item of items) {
      const label = labelOf(item.type);
      const link = links[item.key];
      if (!label || !link?.taskId || link.type === label) continue;
      if (!byId2.get(link.taskId)?.labels?.includes(label)) {
        const run2 = await backlog(args.swapLabel(link.taskId, link.type, label));
        if (!run2.ok) {
          fail(shared.localFailed(link.taskId, errorLine(run2.stderr, "?")));
          continue;
        }
        say2(`~ #${item.key} ${link.taskId} ${t.label}: ${label}`);
      }
      link.type = label;
    }
  }
  const conflicts = [];
  for (const conflict of planned.conflicts) {
    const { key, taskId, field } = conflict;
    const side = isDryRun ? null : await input.ask(conflict, byId2.get(taskId)?.title ?? "");
    let isSettled = false;
    if (side === "remote") isSettled = await updateLocal(key, taskId, { [field]: conflict.remote ?? "" });
    else if (side === "local" && mode === "read") {
      agree(key, { [field]: conflict.remote });
      isSettled = true;
    } else if (side === "local") isSettled = await updateRemote(key, taskId, { [field]: conflict.local ?? "" });
    if (!isSettled) conflicts.push(conflict);
    else if (side === "remote") result.updated++;
    else if (mode === "both") result.sent++;
  }
  const differs = [];
  const dirty = new Set(state.dirty.filter((key) => !byKey.has(key)));
  for (const item of items) {
    const link = links[item.key];
    const mine = link && local.get(link.taskId);
    if (!link || !mine) continue;
    for (const field of FIELDS) {
      if (item.skip?.includes(field) || field === "priority" && item.fields.priority === null) continue;
      const value2 = mine.fields[field];
      if (value2 === void 0 || same2(value2, item.fields[field])) continue;
      if (field === "description") dirty.add(item.key);
      if (mode === "both" || conflicts.some((one) => one.key === item.key && one.field === field)) continue;
      differs.push(`#${item.key}: ${describe(field, value2, item, link.taskId)}`);
    }
  }
  function describe(field, value2, item, taskId) {
    if (field === "title") return `${shared.fieldNames.title} \xAB${item.fields.title}\xBB \u2192 \xAB${value2}\xBB`;
    if (field === "description") return t.descriptionDiffers(taskId);
    const kind = field === "status" ? "status" : "priority";
    const meta = source.meta[item.key];
    const list = field === "status" ? source.statuses : source.priorities;
    const from = list.find((one) => one.id === (field === "status" ? meta?.statusId : meta?.priorityId))?.name ?? item.fields[field] ?? "";
    const to = Object.entries(source.names[kind]).filter(([, target]) => target.toLowerCase() === value2?.toLowerCase());
    const change2 = `${from} \u2192 ${to.length > 0 ? to.map(([name]) => name).join(" / ") : value2 ?? shared.empty}`;
    return `${field === "status" ? "" : `${shared.fieldNames.priority} `}${change2} \xB7 ${taskId} ${byId2.get(taskId)?.title ?? ""}`;
  }
  if (!isDryRun) {
    state.dirty = [...dirty];
    state.lastSync = startedAt;
  }
  return { ...result, conflicts, differs, warnings, isPartial };
}

// tasks.ts
var COMMANDS = ["board", "show", "new", "edit", "move", "archive"];
var widthOf = (text2) => [...text2].reduce((n, c) => n + (new RegExp("\\p{M}|\\u200d|\\ufe0f", "u").test(c) ? 0 : new RegExp("[\\u1100-\\u115f\\u2e80-\\ua4cf\\uac00-\\ud7a3\\uf900-\\ufaff\\uff00-\\uff60]|\\p{Extended_Pictographic}", "u").test(c) ? 2 : 1), 0);
var pad = (text2, width) => text2 + " ".repeat(Math.max(0, width - widthOf(text2)));
function wrap(text2, width, most) {
  const lines = [];
  let line = "";
  for (const word of text2.split(/\s+/)) {
    let rest = word;
    if (line && widthOf(`${line} ${rest}`) <= width) {
      line += ` ${rest}`;
      continue;
    }
    if (line) lines.push(line);
    while (widthOf(rest) > width) {
      let part = "";
      for (const c of rest) {
        if (widthOf(part + c) > width) break;
        part += c;
      }
      if (!part) break;
      lines.push(part);
      rest = rest.slice(part.length);
    }
    line = rest;
  }
  if (line) lines.push(line);
  if (lines.length <= most) return lines;
  const last = [...lines[most - 1] ?? ""];
  while (widthOf(last.join("")) >= width) last.pop();
  return [...lines.slice(0, most - 1), `${last.join("")}\u2026`];
}
var DONE = 10;
function board(tasks, statuses, width, t, isAll = false) {
  const all = [.../* @__PURE__ */ new Set([...statuses, ...tasks.map((one) => one.status)])];
  const groups = all.map((status) => ({ status, tasks: tasks.filter((one) => one.status === status).sort((a, b) => a.ordinal - b.ordinal || byId(a.id, b.id)) }));
  const final = groups.find((one) => one.status === statuses.at(-1));
  const hidden = final && !isAll ? Math.max(0, final.tasks.length - DONE) : 0;
  const total = new Map(groups.map((group) => [group, group.tasks.length]));
  if (final && hidden > 0) final.tasks = final.tasks.slice(hidden);
  const more = (group) => group === final && hidden > 0 ? [t.more(hidden)] : [];
  const mark = (task) => `${task.id}${task.priority ? ` \xB7 ${task.priority}` : ""}`;
  const head = (group) => `${group.status} (${total.get(group)})`;
  const column = Math.min(44, Math.floor((width - 3 * (all.length - 1)) / all.length));
  if (column < 20) {
    return groups.map((group) => [head(group), ...more(group).map((line) => `  ${line}`), ...group.tasks.map((task) => `  ${mark(task)}  ${task.title}`), ...group.tasks.length === 0 ? [`  ${t.none}`] : []].join("\n")).join("\n\n");
  }
  const columns = groups.map((group) => [
    ...wrap(head(group), column, 1),
    "\u2500".repeat(column),
    ...more(group).flatMap((line) => [...wrap(line, column, 2), ""]),
    ...group.tasks.flatMap((task) => [
      ...wrap(mark(task), column, 1),
      ...wrap(task.title, column, 2),
      ...task.labels.length > 0 ? wrap(`[${task.labels.join(", ")}]`, column, 1) : [],
      ""
    ])
  ]);
  const height = Math.max(...columns.map((one) => one.length));
  return Array.from({ length: height }, (_, i) => columns.map((one) => pad(one[i] ?? "", column)).join(" \u2502 ").trimEnd()).join("\n").replace(/[\s│]+$/, "");
}
function show(task, all, t) {
  const children = all.filter((one) => one.parentTaskId === task.id);
  const lines = [
    [t.fieldStatus, task.status + (task.archived ? ` (${t.isArchived})` : "")],
    [t.fieldPriority, task.priority],
    [t.fieldLabels, task.labels.join(", ")],
    [t.fieldParent, task.parentTaskId],
    [t.fieldChildren, children.map((one) => `${one.id} ${one.title}`).join(" \xB7 ")],
    [t.fieldRefs, task.references.join(", ")],
    [t.fieldFile, task.file]
  ];
  return [`${task.id} ${task.title}`, ...lines.filter(([, text2]) => text2).map(([name, text2]) => `  ${name}: ${text2}`), ...task.description ? ["", task.description] : []].join("\n");
}
function runCommand(command, words, options, store, width, t) {
  const [first = "", ...rest] = words;
  if (command === "board") return board(store.list(), store.statuses, width, t, options.all);
  if (!first) throw new Refused(command === "new" ? { kind: "title" } : { kind: "task", value: "" });
  if (command === "show") return show(store.find(first), store.list(), t);
  if (command === "new") {
    const { status: status2, priority, text: text2, label, parent } = options;
    const made = store.create({ title: words.join(" "), status: status2, priority, description: text2, labels: label, parent });
    return `+ ${made.id} ${made.title} [${made.status}]`;
  }
  if (command === "archive") {
    const task2 = store.archive(first);
    return `${task2.id} ${task2.title}: ${t.isArchived}`;
  }
  const status = command === "move" ? rest.join(" ") : options.status;
  const task = store.edit(first, {
    status,
    title: options.title,
    priority: options.priority,
    description: options.text,
    addLabels: options.label,
    removeLabels: options["remove-label"]
  });
  return `~ ${task.id} ${task.title} [${task.status}]`;
}

// main.ts
var plain = (text2) => text2.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
var say = (text2 = "") => process.stdout.write(`${plain(text2)}
`);
var complain = (text2) => process.stderr.write(`${plain(text2)}
`);
var OPTIONS = {
  url: { type: "string" },
  project: { type: "string" },
  mode: { type: "string" },
  assigned: { type: "string" },
  format: { type: "string" },
  types: { type: "string" },
  status: { type: "string", multiple: true },
  priority: { type: "string", multiple: true },
  title: { type: "string" },
  text: { type: "string" },
  parent: { type: "string" },
  label: { type: "string", multiple: true },
  "remove-label": { type: "string", multiple: true },
  all: { type: "boolean" },
  "dry-run": { type: "boolean" },
  config: { type: "boolean" },
  backlog: { type: "string" },
  lang: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" }
};
var parse2 = () => parseArgs({ options: OPTIONS, allowPositionals: true });
function languageOf(option) {
  const { LC_ALL, LC_MESSAGES, LANG } = process.env;
  return detectLanguage({ option, lcAll: LC_ALL, lcMessages: LC_MESSAGES, lang: LANG, intl: Intl.DateTimeFormat().resolvedOptions().locale });
}
function rootOf(config) {
  const folder = path6.dirname(config);
  return /^\.?backlog$/.test(path6.basename(folder)) && /^config\./.test(path6.basename(config)) ? path6.dirname(folder) : folder;
}
function change(settings, options, order, levels, t) {
  const next = { ...settings, statusMap: { ...settings.statusMap }, priorityMap: { ...settings.priorityMap } };
  const pick = (name, values) => {
    const value2 = options[name];
    if (value2 === void 0) return void 0;
    if (!Object.hasOwn(values, value2)) throw new Problem(t.badOption(`--${name}`, value2));
    return values[value2];
  };
  if (options.url !== void 0) {
    const url = normalizeUrl(options.url);
    if (options.url.trim() !== "" && (!url || new URL(url).username || new URL(url).password)) throw new Problem(t.badOption("--url", options.url));
    next.url = url ?? "";
  }
  if (options.project !== void 0) next.project = options.project.trim();
  next.mode = pick("mode", { read: "read", both: "both" }) ?? next.mode;
  next.onlyMine = pick("assigned", { all: false, me: true }) ?? next.onlyMine;
  next.textFormat = pick("format", { textile: "textile", markdown: "markdown" }) ?? next.textFormat;
  next.structure = pick("types", { on: true, off: false }) ?? next.structure;
  const setMap = (name, map, targets) => {
    for (const pair of options[name] ?? []) {
      const at = pair.lastIndexOf("=");
      const from = pair.slice(0, at).trim();
      const to = pair.slice(at + 1).trim();
      if (at < 0 || !from) throw new Problem(t.badOption(`--${name}`, pair));
      const target = targets.find((one) => one.toLowerCase() === to.toLowerCase());
      if (target === void 0 && !(name === "priority" && to === "")) throw new Problem(t.noSuchStatus(to, targets.join(", ")));
      map[from] = target ?? "";
    }
  };
  setMap("status", next.statusMap, order);
  setMap("priority", next.priorityMap, levels);
  return next;
}
function mappingLines(maps, t) {
  const line = (title, map) => Object.keys(map).length === 0 ? [] : [`${title}: ${Object.entries(map).map(([from, to]) => `${from} \u2192 ${to || t.leftAlone}`).join(" \xB7 ")}`];
  return [...line(t.mapStatus, maps.status), ...line(t.mapPriority, maps.priority)];
}
function excerpt(text2, other, empty) {
  if (!text2) return empty;
  const mine = text2.split("\n");
  const theirs = (other ?? "").split("\n");
  let start = 0;
  while (start < mine.length - 1 && mine[start] === theirs[start]) start++;
  const lines = mine.slice(start, start + 8);
  return [...start > 0 ? ["\u2026"] : [], ...lines, ...start + 8 < mine.length ? ["\u2026"] : []].join("\n               ");
}
async function ignoreAll(root, config, t) {
  const added = await ignore(root, config);
  if (added.length > 0) say(t.ignored(added.join(" ")));
}
function runOne(command, words, options, store, t) {
  if (command === "board" && words.length > 0 || ["show", "edit", "archive"].includes(command) && words.length > 1 || command === "move" && words.length === 1) {
    throw new Problem(t.badWords(command));
  }
  try {
    say(runCommand(command, words, { ...options, status: options.status?.at(-1), priority: options.priority?.at(-1) }, store, process.stdout.columns ?? 100, t));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const { reason } = error;
    throw new Problem(
      reason.kind === "status" || reason.kind === "priority" ? t.noSuchStatus(reason.value, reason.list.join(", ")) : reason.kind === "task" ? t.noTask(reason.value) : reason.kind === "archived" ? t.archivedTask(reason.value) : reason.kind === "file" ? t.fileThere(reason.value) : t.noTitle
    );
  }
  if (store.unread.size > 0) complain(`! ${t.unread([...store.unread].join(", "))}`);
  return 0;
}
async function main() {
  let parsed;
  try {
    parsed = parse2();
  } catch (error) {
    complain(error.message);
    return 1;
  }
  const { values: options, positionals } = parsed;
  const language = languageOf(options.lang);
  const t = texts(language);
  const shared = strings(language);
  if (options.help || positionals.length === 1 && positionals[0] === "help") return say(t.help), 0;
  if (options.version) return say(version), 0;
  if (options.lang !== void 0 && !["en", "es"].includes(options.lang)) throw new Problem(t.badOption("--lang", options.lang));
  const first = positionals[0];
  const command = COMMANDS.find((one) => one === first);
  if (!command && first !== "init" && positionals.length > 1) throw new Problem(t.oneFile);
  const file = first;
  if (file !== void 0 && options.mode === "both") throw new Problem(t.csvBoth);
  let config = configCandidates(process.cwd(), 64).find((one) => existsSync4(one));
  const isSetup = first === "setup";
  if (isSetup) {
    if (positionals.length > 1) throw new Problem(t.badWords("setup"));
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Problem(t.needTerminal);
    say(t.setupIntro);
    say();
    if (!config) {
      const prompt = openPrompt(t, say);
      try {
        if (!await prompt.yes(t.askHere(process.cwd()))) throw new Problem(t.setupLeft);
        const typed = (await prompt.line(`${t.askStatuses} [${DEFAULT_STATUSES.join(", ")}]: `)).split(",").map((one) => one.trim()).filter(Boolean);
        config = initProject(process.cwd(), typed.length > 0 ? [...new Set(typed)] : DEFAULT_STATUSES);
      } finally {
        prompt.close();
      }
      say();
    }
  }
  if (first === "init") {
    if (positionals.length > 1) throw new Problem(t.badWords("init"));
    say(config ? t.already(path6.dirname(config)) : t.ready(path6.dirname(config = initProject(process.cwd(), DEFAULT_STATUSES))));
    await ignoreAll(rootOf(config), config, t);
    return 0;
  }
  if (!config) throw new Problem(t.noProjectHere);
  const root = rootOf(config);
  const store = openStore(config);
  if (command) return runOne(command, positionals.slice(1), options, store, t);
  let backlog = engine(store);
  if (options.backlog !== void 0) {
    const start = startsFor(options.backlog);
    if (!start || !(await run([...start, ...args.version()], 3e4)).ok) throw new Problem(t.noBacklog);
    backlog = (argv) => run([...start, ...argv]);
  }
  const listed = await backlog(args.statuses());
  if (!listed.ok) throw new Problem(classify(listed.stderr) === "not-initialized" ? t.noProjectHere : t.noList(errorLine(listed.stderr, "?")));
  const order = parseStatuses(listed.stdout);
  const levels = parsePriorities((await backlog(args.priorities())).stdout);
  const kept = stateFile(root);
  let state;
  try {
    state = loadState(kept);
  } catch (error) {
    throw new Problem(t.badState(kept, error.message));
  }
  const wasBoth = state.settings.mode === "both";
  state.settings = change(state.settings, options, order, levels, t);
  if (state.settings.mode === "both" && !wasBoth) {
    const linked = new Set(Object.values(state.links).map((link) => link.taskId));
    const own = (await listTasks(backlog, t)).filter((task) => !linked.has(task.id)).map((task) => task.id);
    state.settings.excluded = [.../* @__PURE__ */ new Set([...state.settings.excluded, ...own])];
    say(t.bothOn(own.length));
  }
  const envKey = (process.env.REDMINE_API_KEY ?? "").trim();
  const fileKey = savedKey(root);
  const key = envKey || fileKey;
  const isDryRun = options["dry-run"] === true;
  if (isSetup) {
    await ignoreAll(root, config, t);
    say();
    const prompt = openPrompt(t, say);
    let answers;
    let isPreview = false;
    let isKept = false;
    try {
      answers = await askSetup(prompt, state.settings, { key, from: envKey ? "REDMINE_API_KEY" : KEY_FILE }, order, levels, t, shared, say);
      state.settings = answers.settings;
      saveState(kept, root, state);
      say();
      say(t.setupSaved(kept));
      if (answers.key !== void 0) {
        isKept = answers.key === fileKey;
        if (!isKept && await prompt.yes(t.askSaveKey(KEY_FILE))) {
          isKept = await saveKey(root, answers.key);
          say(isKept ? t.keySaved(KEY_FILE) : `! ${t.keyNotSaved(KEY_FILE)}`);
        }
      }
      isPreview = answers.key !== void 0 && await prompt.yes(t.askPreview);
    } finally {
      prompt.close();
    }
    if (answers.key === void 0) return say(t.nextCsv), 0;
    const next = isKept || envKey ? t.nextApi : `${process.platform === "win32" ? t.nextKeyWindows : t.nextKey}
${t.nextApi}`;
    if (isPreview) {
      say();
      await syncNow({ state: structuredClone(state), key: answers.key, isDryRun: true });
      const again = openPrompt(t, say);
      let isGo;
      try {
        say();
        isGo = await again.yes(t.askGo);
      } finally {
        again.close();
      }
      if (isGo) {
        say();
        const code = await syncNow({ state, key: answers.key, isDryRun: false });
        say();
        say(next);
        return code;
      }
    }
    say();
    say(next);
    return 0;
  }
  if (!isDryRun) saveState(kept, root, state);
  if (options.config) {
    const { url, project, mode, onlyMine, textFormat, structure, statusMap, priorityMap } = state.settings;
    say(`${t.settings}:`);
    for (const [name, value2] of Object.entries({
      url,
      project,
      mode,
      assigned: onlyMine ? "me" : "all",
      format: textFormat,
      types: structure === false ? "off" : "on",
      REDMINE_API_KEY: key ? `${t.keySet} (${envKey ? t.inVariable : KEY_FILE})` : t.keyMissing
    }))
      say(`  ${name}: ${value2 || "-"}`);
    for (const line of mappingLines({ status: statusMap, priority: priorityMap }, t)) say(`  ${line}`);
    say(`${t.keptIn}: ${kept}`);
    return 0;
  }
  return syncNow({ file, state, key, isDryRun });
  async function syncNow({ file: file2, state: state2, key: key2, isDryRun: isDryRun2 }) {
    const source = file2 !== void 0 ? readCsv(file2, state2.settings, order, levels, shared) : await readApi(state2.settings, key2, order, levels, t, shared);
    for (const pair of options.status ?? []) checkName(pair, source.statuses);
    for (const pair of options.priority ?? []) checkName(pair, source.priorities);
    function checkName(pair, list) {
      const name = pair.slice(0, pair.lastIndexOf("=")).trim();
      if (!list.some((one) => one.name === name)) source.warnings.push(t.notInRedmine(name));
    }
    const fresh = mappingLines(source.fresh, t);
    if (fresh.length > 0) for (const line of [...fresh, t.mapHint, ""]) say(line);
    state2.settings.statusMap = source.names.status;
    state2.settings.priorityMap = source.names.priority;
    const terminal = process.stdin.isTTY && process.stdout.isTTY ? createInterface2({ input: process.stdin, output: process.stdout }) : void 0;
    let isClosed = false;
    const closed = new Promise((done) => {
      terminal?.once("close", () => {
        isClosed = true;
        done(null);
      });
    });
    async function ask(conflict, title) {
      if (!terminal || isClosed) return null;
      say();
      say(`${t.conflict(conflict.key, `${conflict.taskId} ${title}`, shared.fieldNames[conflict.field] ?? conflict.field)}`);
      say(`  Redmine:     ${excerpt(conflict.remote, conflict.local, shared.empty)}`);
      say(`  ${`${t.yourTask}:`.padEnd(12)} ${excerpt(conflict.local, conflict.remote, shared.empty)}`);
      for (; ; ) {
        const answer = (await Promise.race([terminal.question(t.ask), closed]))?.trim().toLowerCase();
        if (!answer) return null;
        if (answer === t.remoteAnswer) return "remote";
        if (answer === t.localAnswer) return "local";
      }
    }
    let result;
    try {
      result = await sync({ source, state: state2, backlog, isDryRun: isDryRun2, t, shared, say, ask });
    } finally {
      terminal?.close();
      if (!isDryRun2) saveState(kept, root, state2);
    }
    if (result.conflicts.length > 0) {
      say();
      say(t.pending);
      for (const one of result.conflicts) {
        const values = one.field === "description" ? "" : `: Redmine \xAB${one.remote ?? ""}\xBB \xB7 ${t.yourTask} \xAB${one.local ?? ""}\xBB`;
        say(`  #${one.key} (${one.taskId}) ${shared.fieldNames[one.field]}${values}`);
      }
      if (!terminal) say(`  ${t.pendingHint}`);
    }
    if (result.differs.length > 0) {
      say();
      say(t.differs);
      for (const line of result.differs) say(`  ${line}`);
    }
    if (store.unread.size > 0) result.warnings.push(t.unread([...store.unread].join(", ")));
    say();
    for (const line of result.warnings) complain(`! ${line}`);
    say(t.done({ read: source.items.length, ...result, conflicts: result.conflicts.length }));
    if (isDryRun2) say(t.dryRun);
    return result.isPartial ? 1 : 0;
  }
}
main().catch((error) => {
  complain(error instanceof Problem ? error.message : String(error?.stack ?? error));
  return 1;
}).then((code) => {
  process.exitCode = code;
});
