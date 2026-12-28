import { app } from 'electron'
import { spawn } from 'child_process'
import { existsSync, promises as fs, watch, type FSWatcher } from 'fs'
import os from 'os'
import path from 'path'
import { IPC, type CliTask, type CliTaskAction, type CliTaskAddInput, type CliTaskRun, type CliTasksState, type CopilotTaskAction } from '../../shared/ipc'
import { listCliDrafts, removeCliDraft } from './cliDrafts'
import { canvasFolderAbs } from './canvas/canvasPaths'
import { canvasFolderName } from '../../shared/canvasId'
import type { AppState } from './state'

/**
 * The `caspian` CLI's background tasks (cli/src/tasks.ts), shown in the app: read straight from
 * `~/.caspian/tasks/` (CASPIAN_HOME when set) and watched for changes. Anything that changes a
 * task — run now, pause, resume, done, delete — goes through the CLI itself (`caspian tasks …`,
 * the copy bundled with the app), so tasks.json keeps a single writer and its lock.
 *
 * A task can belong to a project in the open Workbench (link `canvas:<id>|<workbench>`: it runs
 * in the project's folder, read-only) or to a CLI draft (`draft:<id>`: it runs in the draft's
 * folder). A draft that becomes a project takes its tasks with it (`promoteDraftTasks`).
 */

const tasksDir = (): string => path.join(process.env.CASPIAN_HOME || path.join(os.homedir(), '.caspian'), 'tasks')

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '')
const optStr = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,80}$/.test(v)

function alive(pid: unknown): boolean {
  if (typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'))
  } catch {
    return null
  }
}

type RawRun = Record<string, unknown>

async function readRuns(id: string): Promise<RawRun[]> {
  const text = await fs.readFile(path.join(tasksDir(), 'runs', `${id}.jsonl`), 'utf-8').catch(() => '')
  const out: RawRun[] = []
  for (const line of text.split('\n')) {
    try {
      if (line.trim()) out.push(JSON.parse(line) as RawRun)
    } catch {
      /* a torn line */
    }
  }
  return out
}

const STATUSES = ['ok', 'failed', 'timeout', 'stopped'] as const

function parseRun(r: RawRun): CliTaskRun | null {
  if (!isId(r.id)) return null
  return {
    id: r.id,
    trigger: r.trigger === 'schedule' ? 'schedule' : 'manual',
    start: str(r.start, 40),
    end: str(r.end, 40),
    status: (STATUSES as readonly unknown[]).includes(r.status) ? (r.status as CliTaskRun['status']) : 'failed',
    tool: optStr(r.tool),
    model: optStr(r.model),
    files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string').slice(0, 50) : [],
    summary: str(r.summary, 300),
    error: optStr(r.error, 500),
    hasLog: typeof r.log === 'string'
  }
}

/** A project's id is its canvas id — made from a folder name, so spaces and brackets but no "|". */
const isCanvasId = (v: unknown): v is string => typeof v === 'string' && /^[^|\x00-\x1f]{1,200}$/.test(v)

function parseLink(v: unknown): CliTask['link'] {
  const l = v as Record<string, unknown> | null
  if (l?.kind === 'draft' && isId(l.id)) return { kind: 'draft', id: l.id }
  if (l?.kind === 'canvas' && isCanvasId(l.id) && typeof l.vault === 'string') return { kind: 'canvas', id: l.id, vault: l.vault }
  return undefined
}

const sameFolder = (a: string, b: string): boolean =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b)

/** The link belongs to `canvasId` in the open Workbench. */
export const linkedTo = (t: CliTask, state: AppState, canvasId: string): boolean =>
  t.link?.kind === 'canvas' && t.link.id === canvasId && !!state.vault && sameFolder(t.link.vault, state.vault.vaultPath)

export async function listCliTasks(state?: AppState): Promise<CliTasksState> {
  const drafts = state ? await listCliDrafts().catch(() => []) : []
  const file = (await readJson(path.join(tasksDir(), 'tasks.json'))) as { tasks?: unknown } | null
  const raw = Array.isArray(file?.tasks) ? (file.tasks as Record<string, unknown>[]) : []
  const tasks: CliTask[] = []
  for (const t of raw) {
    if (!t || !isId(t.id)) continue
    const lock = (await readJson(path.join(tasksDir(), 'running', `${t.id}.json`))) as { pid?: unknown } | null
    const runs = (await readRuns(t.id)).map(parseRun).filter((r): r is CliTaskRun => !!r)
    tasks.push({
      id: t.id,
      title: str(t.title, 120) || str(t.request, 60),
      request: str(t.request, 4000),
      cwd: str(t.cwd),
      scheduleText: str(t.scheduleText, 80) || (t.schedule ? 'scheduled' : 'backlog'),
      scheduled: !!t.schedule,
      status: t.status === 'paused' || t.status === 'done' ? t.status : 'active',
      edits: t.edits === true,
      shell: t.shell === true,
      agent: optStr(t.agent),
      model: optStr(t.model),
      link: parseLink(t.link),
      scratch: t.scratch === true,
      nextRunAt: optStr(t.nextRunAt, 40) ?? null,
      running: !!lock && alive(lock.pid),
      runs: runs.slice(-10).reverse()
    })
  }
  for (const t of tasks) {
    if (t.link?.kind === 'draft') t.linkName = drafts.find((d) => d.id === t.link!.id)?.name
    // A project is named after its folder in the Workbench (the manifest's name is its type's).
    else if (t.link && state?.vault && sameFolder(t.link.vault, state.vault.vaultPath) && state.canvasManager.getManifest(t.link.id))
      t.linkName = canvasFolderName(t.link.id)
  }
  const beat = await fs.readFile(path.join(tasksDir(), 'heartbeat'), 'utf-8').catch(() => '')
  const wrapper = path.join(tasksDir(), process.platform === 'win32' ? 'tick.cmd' : 'tick.sh')
  const since = await fs.stat(wrapper).then((s) => new Date(s.mtimeMs).toISOString(), () => null)
  return { tasks, lastTick: beat.trim() || null, runnerSince: since }
}

/** The CLI entry this app ships — resources/cli in a packaged build, cli/ next to the source in dev. */
function cliScript(): string {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'cli') : path.join(app.getAppPath(), 'cli')
  return path.join(base, 'dist', 'src', 'cli.js')
}

const ACTION_ARGS: Record<CliTaskAction, string[]> = {
  run: ['run', '--detach'],
  stop: ['stop'],
  pause: ['pause'],
  resume: ['resume'],
  done: ['done'],
  reopen: ['reopen'],
  remove: ['rm']
}

/** `caspian tasks <args>` on the app's own runtime, in `cwd`. Resolves with what it printed;
 *  throws with what it said when it fails. */
function runTasksCli(args: string[], cwd?: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const child = spawn(process.execPath, [cliScript(), 'tasks', ...args], {
      cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1' },
      windowsHide: true
    })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout?.on('data', (d) => (out += d))
    child.stderr?.on('data', (d) => (out += d))
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out.trim())
      else reject(new Error(out.replace(/^✗\s*/, '').trim() || `caspian exited with ${code}`))
    })
  })
}

/** `caspian tasks <action> <id>`. Stop waits for the run to end (up to ~20s). */
export async function cliTaskAction(id: string, action: CliTaskAction): Promise<void> {
  if (!isId(id) || !ACTION_ARGS[action]) throw new Error('Unknown task.')
  const [sub, ...flags] = ACTION_ARGS[action]
  await runTasksCli([sub, id, ...flags], undefined, action === 'stop' ? 60_000 : 30_000)
}

/** `caspian tasks add …` from the app: the folder and link come from what it's for. */
export async function cliTaskAdd(state: AppState, input: CliTaskAddInput): Promise<string> {
  const request = input.request.trim()
  if (!request) throw new Error('What should it do?')
  const args = ['add', request, '--when', input.when.trim() || 'backlog']
  if (input.title?.trim()) args.push('--title', input.title.trim())
  let cwd: string | undefined
  if (input.for.kind === 'canvas') {
    // The project's own folder in the Workbench (its data, notes, assets, backend) — not its
    // canvas type's, which a built-in type shares with every project of that kind.
    if (!state.vault || !state.canvasManager.getManifest(input.for.canvasId)) throw new Error('That project is no longer installed.')
    cwd = canvasFolderAbs(state.vault, input.for.canvasId)
    if (!existsSync(cwd)) throw new Error(`The project's folder is gone: ${cwd}`)
    args.push('--link', `canvas:${input.for.canvasId}|${state.vault.vaultPath}`)
  } else if (input.for.kind === 'draft') {
    const draftId = input.for.draftId
    const draft = (await listCliDrafts()).find((d) => d.id === draftId)
    if (!draft) throw new Error('That draft is gone.')
    if (!existsSync(draft.cwd)) throw new Error(`The draft's folder is gone: ${draft.cwd}`)
    cwd = draft.cwd
    args.push('--link', `draft:${draft.id}`)
    if (input.edits) args.push('--edits')
  } else args.push('--scratch')
  return runTasksCli(args, cwd)
}

/** A confirmed Copilot 'task' turn on `canvasId`. Only that project's own tasks can be
 *  changed from its Copilot. Resolves with what the CLI said. */
export async function applyCopilotTask(state: AppState, canvasId: string, a: CopilotTaskAction): Promise<string> {
  if (a.action === 'add') {
    if (!a.request?.trim()) throw new Error('The suggestion has no request to run.')
    return cliTaskAdd(state, { request: a.request, title: a.title, when: a.when ?? 'backlog', for: { kind: 'canvas', canvasId } })
  }
  const task = (await listCliTasks(state)).tasks.find((t) => t.id === a.id)
  if (!task || !linkedTo(task, state, canvasId)) throw new Error("That task isn't one of this project's any more.")
  if (a.action === 'edit') {
    const args = ['edit', task.id]
    if (a.title?.trim()) args.push('--title', a.title.trim())
    if (a.request?.trim()) args.push('--request', a.request.trim())
    if (a.when?.trim()) args.push('--when', a.when.trim())
    if (args.length === 2) throw new Error('The suggestion changes nothing.')
    return runTasksCli(args)
  }
  const action: CliTaskAction = a.action === 'remove' ? 'remove' : a.action
  await cliTaskAction(task.id, action)
  return ''
}

/** What Copilot is told about `canvasId`'s tasks: each one's id, schedule, state and latest
 *  runs (their replies cut short) — so it can answer about them and act on the right one. */
export async function tasksContextFor(state: AppState, canvasId: string): Promise<string> {
  const mine = (await listCliTasks(state)).tasks.filter((t) => linkedTo(t, state, canvasId))
  if (!mine.length) return 'This project has no background tasks yet.'
  const out: string[] = []
  for (const t of mine) {
    const status = t.running ? 'running now' : t.status === 'active' ? (t.scheduled ? `on, next run ${t.nextRunAt ?? 'none'}` : 'in the backlog') : t.status
    out.push(`### ${t.title} (id ${t.id})\nRequest: ${t.request}\nWhen: ${t.scheduleText} · ${status}`)
    const runs = (await readRuns(t.id)).slice(-3).reverse()
    for (const r of runs) {
      const answer = str(r.answer, 1200) || str(r.error, 300)
      out.push(`- Run ${str(r.start, 16).replace('T', ' ')} UTC — ${str(r.status, 10)}${answer ? `:\n  ${answer.replace(/\n/g, '\n  ')}` : ''}`)
    }
    if (!runs.length) out.push('- Not run yet.')
  }
  return out.join('\n')
}

/** A draft became `canvasId`: its tasks follow (read-only from now on), then the draft goes. */
export async function promoteDraftTasks(state: AppState, draftId: string, canvasId: string): Promise<void> {
  if (!isId(draftId) || !isCanvasId(canvasId)) throw new Error('Unknown draft.')
  if (state.vault) await runTasksCli(['relink', '--from', `draft:${draftId}`, '--to', `canvas:${canvasId}|${state.vault.vaultPath}`]).catch(() => undefined)
  await removeCliDraft(draftId)
}

export async function cliTaskLog(taskId: string, runId: string): Promise<string> {
  if (!isId(taskId) || !isId(runId)) throw new Error('Unknown run.')
  const run = (await readRuns(taskId)).find((r) => r.id === runId)
  if (!run) throw new Error('That run is gone.')
  // Only a log inside the tasks folder — the path comes from a file anyone could edit.
  const log = typeof run.log === 'string' ? path.resolve(run.log) : ''
  if (log && log.startsWith(path.join(tasksDir(), 'logs') + path.sep)) {
    const text = await fs.readFile(log, 'utf-8').catch(() => '')
    if (text) return text.length > 200_000 ? `…\n${text.slice(-200_000)}` : text
  }
  return str(run.answer, 20_000) || str(run.error, 500) || '(no output)'
}

/** Tells every window when a task, a run or the heartbeat changes. */
export function watchCliTasks(state: AppState): () => void {
  const watchers: FSWatcher[] = []
  let timer: NodeJS.Timeout | null = null
  const notify = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      for (const win of state.windows) if (!win.isDestroyed()) win.webContents.send(IPC.onCliTasksChanged)
    }, 300)
  }
  const dirs = [tasksDir(), path.join(tasksDir(), 'runs'), path.join(tasksDir(), 'running')]
  void Promise.all(dirs.map((d) => fs.mkdir(d, { recursive: true })))
    .then(() => {
      for (const d of dirs) {
        const w = watch(d, (_event, name) => {
          // The tick's heartbeat and the tasks.json lock come and go every minute: not news.
          if (name === 'heartbeat' || name?.endsWith('.lock') || name?.endsWith('.tmp')) return
          notify()
        })
        w.on('error', () => undefined)
        watchers.push(w)
      }
    })
    .catch(() => undefined)
  return () => {
    for (const w of watchers) w.close()
    if (timer) clearTimeout(timer)
  }
}
