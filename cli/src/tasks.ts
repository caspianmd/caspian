import { readJsonFileSync } from './jsonFile.js'
import { randomBytes } from 'crypto'
import { spawn } from 'child_process'
import { closeSync, mkdirSync, openSync, promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { describeSchedule, nextRun, type Schedule } from './schedule.js'
import { caspianHome, writeFileAtomic } from './store/paths.js'

/**
 * Background tasks: requests caspian runs on a schedule, once at a set time, or on demand from a
 * backlog — in a project folder, with nobody at the keyboard. Everything is in
 * `~/.caspian/tasks/` (CASPIAN_HOME when set), which the desktop app reads too
 * (src/main/cliTasks.ts — keep `Task` and `TaskRun` in step with `CliTask` in shared/ipc.ts):
 *
 *   tasks.json              every task (`TasksFile`)
 *   runs/<task>.jsonl       one line per finished run, oldest first
 *   running/<task>.json     while a run is going: its pid and run id (the lock)
 *   running/<task>.stop     `caspian tasks stop` asking that run to end
 *   scratch/                where tasks with no project of their own run (--scratch)
 *   logs/<run>.log          a background run's full output
 *   heartbeat               when the OS scheduler last ran `caspian tasks tick` (scheduler.ts)
 *
 * The OS scheduler runs `caspian tasks tick` every minute; each due task is started as its own
 * detached `caspian tasks run <id> --background`, so a long run never holds up the others.
 * A task is read-only unless it was added with --edits (and --shell for commands): there's no
 * one to approve a pre-flight card.
 *
 * A task can belong to something in the desktop app (`link`): a project in a Workbench (it
 * runs in that project's folder, read-only — changes to a project go through its Copilot, so
 * they land in its History) or a draft the CLI left there (it runs in the draft's folder). When
 * a draft becomes a project, the app moves its tasks over (`caspian tasks relink`).
 */

/** What a task belongs to in the desktop app. Unset: just its folder. */
export type TaskLink = { kind: 'canvas'; id: string; vault: string } | { kind: 'draft'; id: string }

export interface Task {
  id: string
  title: string
  request: string
  /** The folder it runs in: where it was added from, or the linked project's. */
  cwd: string
  link?: TaskLink
  /** No project of its own: runs in tasks/scratch, always read-only (--scratch). */
  scratch?: boolean
  /** Null: a backlog task — it runs only when asked (`caspian tasks run <id>`). */
  schedule: Schedule | null
  /** The schedule in words ("daily 09:00", "backlog") — for the desktop app, which has no
   *  schedule code of its own. */
  scheduleText: string
  /** active: scheduled runs happen (or, without a schedule, still to do). paused: none. done:
   *  a one-off that ran, or a backlog task marked done. */
  status: 'active' | 'paused' | 'done'
  /** May change files. Off: read-only — the tool answers and reports. */
  edits: boolean
  /** With `edits`: may also run shell commands (tests, builds, git). */
  shell: boolean
  /** Pinned tool (as typed: "claude", "codex"…) and model; unset = caspian routes it. */
  agent?: string
  model?: string
  /** A run still going after this long is stopped. */
  timeoutMinutes: number
  /** A desktop notification when a background run ends. */
  notify: boolean
  createdAt: string
  /** When the next scheduled run is due (ISO); null for none. */
  nextRunAt: string | null
  lastRun?: { id: string; end: string; status: RunStatus; summary: string }
}

export type RunStatus = 'ok' | 'failed' | 'timeout' | 'stopped'

export interface TaskRun {
  id: string
  taskId: string
  trigger: 'schedule' | 'manual'
  start: string
  end: string
  status: RunStatus
  /** Where it ran, as the tool reported. */
  tool?: string
  model?: string
  /** The project session the run was recorded in (`caspian resume <id>` reopens it). */
  sessionId?: string
  files: string[]
  /** The reply, cut to `ANSWER_MAX` characters; `summary` is its first line or so. */
  answer: string
  summary: string
  error?: string
  costUsd?: number
  /** A background run's output: logs/<run>.log. */
  log?: string
}

interface TasksFile {
  version: 1
  tasks: Task[]
}

export const DEFAULT_TIMEOUT_MINUTES = 30
const ANSWER_MAX = 20_000
/** Runs kept per task; older lines are dropped as new ones come. */
const RUNS_KEPT = 200

export const tasksDir = (home = caspianHome()): string => path.join(home, 'tasks')
const tasksFile = (home: string): string => path.join(tasksDir(home), 'tasks.json')
const runsFile = (id: string, home: string): string => path.join(tasksDir(home), 'runs', `${id}.jsonl`)
const lockFile = (id: string, home: string): string => path.join(tasksDir(home), 'running', `${id}.json`)
const stopFile = (id: string, home: string): string => path.join(tasksDir(home), 'running', `${id}.stop`)
export const scratchDir = (home = caspianHome()): string => path.join(tasksDir(home), 'scratch')

/** A draft's id is a CLI session id; a project's is the app's canvas id, which is made from its
 *  folder name — spaces, brackets and "@" included, but never "|" (the app strips it). */
const DRAFT_ID = /^[\w-]{1,80}$/
const CANVAS_ID = /^[^|\x00-\x1f]{1,200}$/

/** `draft:<id>` or `canvas:<id>|<workbench folder>` → a link. Throws with the format. */
export function parseLink(spec: string): TaskLink {
  const m = /^(draft|canvas):([^|]+)(?:\|(.+))?$/.exec(spec.trim())
  const bad = (): Error => new Error(`Can't read the link "${spec}". Use draft:<id> or "canvas:<id>|<folder>".`)
  if (!m) throw bad()
  if (m[1] === 'draft') {
    if (!DRAFT_ID.test(m[2]) || m[3]) throw bad()
    return { kind: 'draft', id: m[2] }
  }
  if (!CANVAS_ID.test(m[2])) throw bad()
  if (!m[3]) throw new Error('A canvas link needs its folder: "canvas:<id>|<folder>".')
  return { kind: 'canvas', id: m[2], vault: path.resolve(m[3]) }
}

const sameFolder = (a: string, b: string): boolean => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b))

export function sameLink(a: TaskLink | undefined, b: TaskLink | undefined): boolean {
  if (!a || !b || a.kind !== b.kind || a.id !== b.id) return false
  return a.kind === 'draft' || sameFolder(a.vault, (b as { vault: string }).vault)
}

export const formatLink = (l: TaskLink): string => (l.kind === 'draft' ? `draft:${l.id}` : `canvas:${l.id}|${l.vault}`)
export const logFile = (runId: string, home = caspianHome()): string => path.join(tasksDir(home), 'logs', `${runId}.log`)
export const heartbeatFile = (home = caspianHome()): string => path.join(tasksDir(home), 'heartbeat')

const newId = (bytes: number): string => randomBytes(bytes).toString('hex')
export const newTaskId = (): string => newId(3)
export const newRunId = (): string => `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${newId(3)}`

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function readTasks(home = caspianHome()): Promise<Task[]> {
  const j = readJsonFileSync<TasksFile>(tasksFile(home))
  return j && Array.isArray(j.tasks) ? j.tasks : []
}

/** Read, change and write tasks.json under a lock file, so the tick, a run finishing and a
 *  command typed at the same moment don't overwrite each other. A lock older than 30s is a
 *  crashed writer's, and is taken over. */
export async function updateTasks<T>(change: (tasks: Task[]) => T | Promise<T>, home = caspianHome()): Promise<T> {
  const lock = `${tasksFile(home)}.lock`
  await fs.mkdir(tasksDir(home), { recursive: true })
  for (let tries = 0; ; tries++) {
    try {
      await fs.writeFile(lock, String(process.pid), { flag: 'wx' })
      break
    } catch {
      const age = await fs.stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0)
      if (age > 30_000 || tries > 100) await fs.rm(lock, { force: true })
      else await sleep(50)
    }
  }
  try {
    const tasks = await readTasks(home)
    const out = await change(tasks)
    await writeFileAtomic(tasksFile(home), JSON.stringify({ version: 1, tasks } satisfies TasksFile, null, 2) + '\n')
    return out
  } finally {
    await fs.rm(lock, { force: true })
  }
}

/** The task `idOrPrefix` names: a whole id, an id prefix or (failing that) a title, as long as
 *  exactly one matches. Throws with what went wrong. */
export function findTask(tasks: Task[], idOrPrefix: string): Task {
  const q = idOrPrefix.trim().toLowerCase()
  if (!q) throw new Error('Which task? Give its id — `caspian tasks` lists them.')
  const exact = tasks.find((t) => t.id === q)
  if (exact) return exact
  let hits = tasks.filter((t) => t.id.startsWith(q))
  if (!hits.length) hits = tasks.filter((t) => t.title.toLowerCase() === q)
  if (hits.length === 1) return hits[0]
  throw new Error(hits.length ? `"${idOrPrefix}" matches ${hits.length} tasks — give more of the id.` : `No task "${idOrPrefix}". \`caspian tasks\` lists them.`)
}

/** A short title from the request: its first line, cut at a word near 60 characters. */
export function titleFrom(request: string): string {
  const line = request.trim().split('\n')[0].replace(/\s+/g, ' ')
  if (line.length <= 60) return line
  const cut = line.slice(0, 60)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`
}

export async function addTask(input: Omit<Task, 'id' | 'createdAt' | 'nextRunAt' | 'status' | 'scheduleText'>, now = new Date(), home = caspianHome()): Promise<Task> {
  const task: Task = {
    ...input,
    id: newTaskId(),
    scheduleText: input.schedule ? describeSchedule(input.schedule) : 'backlog',
    status: 'active',
    createdAt: now.toISOString(),
    nextRunAt: input.schedule ? (nextRun(input.schedule, now)?.toISOString() ?? null) : null
  }
  await updateTasks((tasks) => {
    while (tasks.some((t) => t.id === task.id)) task.id = newTaskId()
    tasks.push(task)
  }, home)
  return task
}

// ---- runs ---------------------------------------------------------------------------------------

export async function readRuns(id: string, home = caspianHome()): Promise<TaskRun[]> {
  const text = await fs.readFile(runsFile(id, home), 'utf-8').catch(() => '')
  const out: TaskRun[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line) as TaskRun)
    } catch {
      /* a torn line */
    }
  }
  return out
}

/** "Checked the deps: 3 outdated…" — the reply's first meaningful line, for lists. */
export function summaryOf(answer: string, max = 160): string {
  const line = answer
    .split('\n')
    .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
    .find((l) => l.length > 0) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** Keeps the run (trimming the oldest past `RUNS_KEPT`) and updates its task: `lastRun`, and a
 *  one-off is done once it has run. */
export async function recordRun(run: TaskRun, home = caspianHome()): Promise<void> {
  const file = runsFile(run.taskId, home)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const kept = await readRuns(run.taskId, home)
  kept.push({ ...run, answer: run.answer.slice(0, ANSWER_MAX) })
  await writeFileAtomic(file, kept.slice(-RUNS_KEPT).map((r) => JSON.stringify(r)).join('\n') + '\n')
  await updateTasks((tasks) => {
    const t = tasks.find((x) => x.id === run.taskId)
    if (!t) return
    t.lastRun = { id: run.id, end: run.end, status: run.status, summary: run.summary }
    if (t.schedule?.kind === 'at' && run.trigger === 'schedule') t.status = 'done'
  }, home)
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: it's there, just not ours to signal.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export interface Running {
  pid: number
  runId: string
  start: string
}

/** The run going on for `id`, if its process is still alive; a dead one's lock is cleared. */
export async function runningOf(id: string, home = caspianHome()): Promise<Running | null> {
  const file = lockFile(id, home)
  try {
    const r = JSON.parse(await fs.readFile(file, 'utf-8')) as Running
    if (typeof r.pid === 'number' && alive(r.pid)) return r
  } catch {
    return null
  }
  await fs.rm(file, { force: true })
  return null
}

/** Asks `id`'s run to end; the run checks every second (`stopRequested`). */
export async function requestStop(id: string, home = caspianHome()): Promise<void> {
  await fs.mkdir(path.dirname(stopFile(id, home)), { recursive: true })
  await fs.writeFile(stopFile(id, home), new Date().toISOString())
}

export const stopRequested = (id: string, home = caspianHome()): Promise<boolean> => fs.access(stopFile(id, home)).then(() => true, () => false)

export const clearStop = (id: string, home = caspianHome()): Promise<void> => fs.rm(stopFile(id, home), { force: true })

/** Claims `id` for a run; null when another live run already has it. */
export async function claimRun(id: string, runId: string, home = caspianHome()): Promise<(() => Promise<void>) | null> {
  const file = lockFile(id, home)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const mine: Running = { pid: process.pid, runId, start: new Date().toISOString() }
  for (let tries = 0; tries < 2; tries++) {
    try {
      await fs.writeFile(file, JSON.stringify(mine), { flag: 'wx' })
      return () => fs.rm(file, { force: true })
    } catch {
      if (await runningOf(id, home)) return null // still going; else its stale lock is gone now
    }
  }
  return null
}

// ---- the tick -----------------------------------------------------------------------------------

/** This caspian's entry script — what a background run is started with. */
export const cliScript = (): string => fileURLToPath(new URL('./cli.js', import.meta.url))

/** Starts `caspian tasks run <id> --background` on its own, output to its log. Returns the run id. */
export function spawnBackgroundRun(task: Task, trigger: TaskRun['trigger'], home = caspianHome()): string {
  const runId = newRunId()
  const log = logFile(runId, home)
  mkdirSync(path.dirname(log), { recursive: true })
  const fd = openSync(log, 'a')
  try {
    const child = spawn(process.execPath, [cliScript(), 'tasks', 'run', task.id, '--background', `--trigger=${trigger}`, `--run-id=${runId}`], {
      cwd: task.cwd,
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' }
    })
    child.on('error', () => undefined)
    child.unref()
  } finally {
    closeSync(fd)
  }
  return runId
}

/**
 * One tick (every minute, from the OS scheduler): every active scheduled task that's due and not
 * already running gets its next time worked out first — from now, so a machine that was off runs
 * a missed task once, not once per missed slot — then a background run. Returns the ids started.
 */
export async function tick(now = new Date(), start: (task: Task) => void = (t) => spawnBackgroundRun(t, 'schedule'), home = caspianHome()): Promise<string[]> {
  await fs.mkdir(path.dirname(logFile('x', home)), { recursive: true })
  await fs.writeFile(heartbeatFile(home), now.toISOString())
  const due = (await readTasks(home)).filter((t) => t.status === 'active' && t.schedule && t.nextRunAt && Date.parse(t.nextRunAt) <= now.getTime())
  const free: Task[] = []
  for (const t of due) if (!(await runningOf(t.id, home))) free.push(t)
  if (!free.length) return []
  const started = await updateTasks((tasks) => {
    const out: Task[] = []
    for (const f of free) {
      const t = tasks.find((x) => x.id === f.id)
      if (!t || t.status !== 'active' || !t.schedule || !t.nextRunAt || Date.parse(t.nextRunAt) > now.getTime()) continue
      t.nextRunAt = nextRun(t.schedule, now)?.toISOString() ?? null
      out.push({ ...t })
    }
    return out
  }, home)
  for (const t of started) start(t)
  return started.map((t) => t.id)
}

/** Old logs go after 30 days, so the folder doesn't grow forever. Best-effort. */
export async function pruneLogs(home = caspianHome(), now = Date.now(), maxAgeDays = 30): Promise<void> {
  const dir = path.dirname(logFile('x', home))
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name)
    const s = await fs.stat(file).catch(() => null)
    if (s && now - s.mtimeMs > maxAgeDays * 86_400_000) await fs.rm(file, { force: true }).catch(() => undefined)
  }
}
