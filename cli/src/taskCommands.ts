import { spawnSync } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { parseArgs } from 'util'
import { agentInfo, agentName, agentNames, modelName, parseAgentId } from './agents.js'
import { ago } from './commands.js'
import { notify } from './notify.js'
import { describeSchedule, nextRun, parseDuration, scheduleFromFlags, shortDate, type ScheduleFlags } from './schedule.js'
import { installRunner, refreshRunner, runnerStatus, tickLog, uninstallRunner, WIN_TASK_NAME } from './scheduler.js'
import {
  addTask,
  claimRun,
  clearStop,
  formatLink,
  parseLink,
  requestStop,
  sameLink,
  scratchDir,
  stopRequested,
  DEFAULT_TIMEOUT_MINUTES,
  findTask,
  logFile,
  newRunId,
  pruneLogs,
  readRuns,
  readTasks,
  recordRun,
  runningOf,
  spawnBackgroundRun,
  summaryOf,
  tasksDir,
  tick,
  titleFrom,
  updateTasks,
  type RunStatus,
  type Task,
  type TaskRun
} from './tasks.js'
import { bold, cyan, dim, formatDuration, formatUsd, green, red, yellow } from './ui.js'

/**
 * `caspian tasks …` (and `/tasks …` in a session): add, list, run and look after background
 * tasks (tasks.ts), and the OS runner that starts them (scheduler.ts). Each subcommand returns
 * the lines to print. Running a task's request is cli.ts's job — it builds the session — and
 * comes in as `TaskDeps.execute`.
 */

export const TASKS_HELP = `${bold('caspian tasks')} — requests that run in the background, on a schedule or when you say

${bold('Usage')}
  caspian tasks                         list them (--all: done ones too)
  caspian tasks add "<request>" [when] [options]
  caspian tasks show <id>               details and recent runs
  caspian tasks log <id> [run]          a run's full output (the latest, without a run id)
  caspian tasks run <id>                run it now, here (--detach: in the background)
  caspian tasks edit <id> [options]     change its request, schedule, title, access…
  caspian tasks stop <id>               end the run going on now
  caspian tasks pause | resume <id>     stop / restart its scheduled runs
  caspian tasks done | reopen <id>      tick a backlog task off, or bring it back
  caspian tasks rm <id>                 delete it and its history
  caspian tasks status                  is the background runner installed and ticking?
  caspian tasks install | uninstall     the OS scheduler entry that runs due tasks every minute
  caspian tasks link <id> <link> | unlink <id>   tie it to a desktop-app project or draft

${bold('When')} (none: a backlog task, run only when you say)
  --every 2h            every 30m, 2h, 1d, 1w (at least 5m)
  --daily 09:00         --weekdays 09:00      --weekly "mon 09:00"
  --cron "0 9 * * 1-5"  five fields: minute hour day month weekday
  --at "tomorrow 9am"   once: "in 2h", "fri 17:00", "2026-10-20 09:00"
  --when "<any of them>"  in words: "daily 09:00", "every 2h", "at fri 17:00", "backlog"

${bold('Options')}
  --edits               may change files (default: read-only — it answers and reports)
  --shell               with --edits, may also run commands (tests, builds, git)
  -a, --agent <tool>    always on this tool (${agentNames()}); default: caspian routes it
  -m, --model <id>      always on this model
  --title <text>        a name for it (default: the request's start)
  --timeout <time>      stop a run after this long (default ${DEFAULT_TIMEOUT_MINUTES}m)
  --no-notify           no desktop notification when a background run ends
  --link <link>         belongs to a desktop-app project ("canvas:<id>|<folder>", read-only)
                        or draft (draft:<id>)
  --scratch             no project: runs in a folder of its own, read-only
  --request <text>      (edit) the new request

Tasks run in the folder they were added from. Nobody approves a pre-flight card in the
background, so only --edits tasks can change anything. The Caspian app lists them too.`

export interface TaskExecution {
  answer: string
  files: string[]
  tool?: string
  model?: string
  sessionId?: string
  costUsd?: number
  /** It never got going (nothing to run, or a pre-flight that said no). */
  cancelled?: boolean
}

export interface TaskDeps {
  version: string
  /** Runs the task's request in its folder, unattended. Throws when the run fails. */
  execute(task: Task, signal: AbortSignal): Promise<TaskExecution>
  /** In a session: runs start in the background, never on top of the session's screen. */
  inSession?: boolean
}

const OPTIONS = {
  all: { type: 'boolean' },
  when: { type: 'string' },
  link: { type: 'string' },
  scratch: { type: 'boolean' },
  request: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  every: { type: 'string' },
  daily: { type: 'string' },
  weekdays: { type: 'string' },
  weekly: { type: 'string' },
  cron: { type: 'string' },
  at: { type: 'string' },
  edits: { type: 'boolean' },
  shell: { type: 'boolean' },
  agent: { type: 'string', short: 'a' },
  model: { type: 'string', short: 'm' },
  title: { type: 'string' },
  timeout: { type: 'string' },
  notify: { type: 'boolean' },
  detach: { type: 'boolean' },
  background: { type: 'boolean' },
  trigger: { type: 'string' },
  'run-id': { type: 'string' },
  help: { type: 'boolean', short: 'h' }
} as const

/** `add "check the deps" --daily 9am` typed in a session → its words, quotes honoured. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g
  for (let m; (m = re.exec(line)); ) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : (m[2] ?? m[3]))
  return out
}

const home = os.homedir()
const tilde = (p: string): string => (p.toLowerCase().startsWith(home.toLowerCase()) ? `~${p.slice(home.length)}` : p)

const STATUS_MARK: Record<RunStatus, string> = { ok: green('✓'), failed: red('✗'), timeout: yellow('⏱'), stopped: yellow('■') }

function accessText(t: Task): string {
  return t.edits ? (t.shell ? yellow('edits + shell') : yellow('edits')) : 'read-only'
}

function linkText(t: Task): string {
  if (t.scratch) return 'no project'
  if (!t.link) return ''
  return t.link.kind === 'draft' ? `draft ${t.link.id.slice(0, 8)}` : `project ${t.link.id}`
}

function whereText(t: Task): string {
  if (t.model) return modelName(t.model)
  const id = t.agent ? parseAgentId(t.agent) : null
  return id ? agentInfo(id).label : (t.agent ?? '')
}

/** "next Tue 20 Oct 09:00" / "paused" / "done" / "backlog". */
function nextText(t: Task, running: boolean): string {
  if (running) return cyan('running now')
  if (t.status === 'done') return 'done'
  if (t.status === 'paused') return yellow('paused')
  if (!t.schedule) return 'backlog'
  return t.nextRunAt ? `next ${shortDate(new Date(t.nextRunAt))}` : 'nothing due'
}

async function runnerWarning(tasks: Task[]): Promise<string[]> {
  if (!tasks.some((t) => t.status === 'active' && t.schedule)) return []
  const s = await runnerStatus()
  if (!s.installed) return [yellow('! The background runner isn\'t installed, so scheduled tasks won\'t run. `caspian tasks install` puts it in.')]
  if (s.stale)
    return [yellow(`! The background runner hasn't ticked ${s.lastTick ? `since ${ago(s.lastTick.toISOString())}` : 'yet'}. \`caspian tasks status\` says more.`)]
  return []
}

export async function listLines(all = false, link?: string): Promise<string[]> {
  const only = link ? parseLink(link) : undefined
  const tasks = (await readTasks()).filter((t) => (all || t.status !== 'done') && (!only || sameLink(t.link, only)))
  if (!tasks.length) return [dim(all ? 'No tasks yet.' : 'No tasks to do.'), dim('caspian tasks add "<request>" --daily 09:00 adds one (caspian tasks --help for more).')]
  const lines: string[] = []
  for (const t of tasks) {
    const running = !!(await runningOf(t.id))
    const last = t.lastRun ? `${STATUS_MARK[t.lastRun.status]} ${ago(t.lastRun.end)}${t.lastRun.summary ? ` — ${t.lastRun.summary.slice(0, 70)}` : ''}` : dim('never run')
    lines.push(`${bold(t.id)}  ${t.status === 'done' ? dim(t.title) : t.title}`)
    lines.push(`        ${dim([t.schedule && describeSchedule(t.schedule), nextText(t, running), accessText(t), whereText(t), linkText(t), tilde(t.cwd)].filter(Boolean).join(' · '))}`)
    lines.push(`        ${last}`)
  }
  lines.push(...(await runnerWarning(tasks)))
  lines.push(dim('caspian tasks show <id> for its runs · run <id> to run one now'))
  return lines
}

async function showLines(id: string): Promise<string[]> {
  const t = findTask(await readTasks(), id)
  const running = await runningOf(t.id)
  const runs = await readRuns(t.id)
  const lines = [
    `${bold(t.title)} ${dim(`(${t.id})`)}`,
    `  Request:  ${t.request}`,
    `  When:     ${describeSchedule(t.schedule)} · ${nextText(t, !!running)}`,
    `  Access:   ${accessText(t)}${t.edits ? '' : dim(' (add with --edits to let it change files)')}`,
    `  Runs on:  ${whereText(t) || 'whatever caspian routes it to'} · stops after ${formatDuration(t.timeoutMinutes * 60)}${t.notify ? ' · notifies' : ''}`,
    `  Folder:   ${t.cwd}`,
    ...(t.link ? [`  Belongs:  ${formatLink(t.link)}`] : t.scratch ? ['  Belongs:  nothing — runs in a folder of its own'] : []),
    `  Added:    ${ago(t.createdAt)}`
  ]
  if (running) lines.push(`  ${cyan('Running now')} ${dim(`since ${ago(running.start)} · caspian tasks log ${t.id} once it's done`)}`)
  if (!runs.length) lines.push('', dim('  Not run yet.'))
  else {
    lines.push('', bold('  Recent runs'))
    for (const r of runs.slice(-10).reverse()) {
      const secs = Math.round((Date.parse(r.end) - Date.parse(r.start)) / 1000)
      const meta = [shortDate(new Date(r.start)), formatDuration(secs), r.trigger === 'manual' ? 'by hand' : '', r.model ? modelName(r.model) : r.tool ?? '', r.files.length ? `changed ${r.files.length} file${r.files.length === 1 ? '' : 's'}` : '', r.costUsd ? formatUsd(r.costUsd) : '']
      lines.push(`  ${STATUS_MARK[r.status]} ${dim(r.id)}  ${dim(meta.filter(Boolean).join(' · '))}`)
      const what = r.error ?? r.summary
      if (what) lines.push(`      ${r.error ? red(what.slice(0, 160)) : what}`)
    }
    lines.push(dim(`  caspian tasks log ${t.id} [run] for a run's full output`))
  }
  return lines
}

async function logLines(id: string, runId?: string): Promise<string[]> {
  const t = findTask(await readTasks(), id)
  const runs = await readRuns(t.id)
  const r = runId ? runs.filter((x) => x.id.startsWith(runId)).pop() : runs[runs.length - 1]
  if (!r) return [dim(runId ? `No run "${runId}" for this task.` : 'Not run yet.')]
  const head = `${STATUS_MARK[r.status]} ${bold(t.title)} ${dim(`· run ${r.id} · ${shortDate(new Date(r.start))}`)}`
  const log = r.log ? await fs.readFile(r.log, 'utf-8').catch(() => null) : null
  if (log) return [head, '', log.trimEnd()]
  return [head, '', r.answer || r.error || dim('(no output)'), ...(r.files.length ? ['', dim(`Changed: ${r.files.join(', ')}`)] : [])]
}

/** Moves a task from one of `from` to `status`. Back to active, its next run counts from now —
 *  not one for every slot it missed while paused or done. */
async function setStatus(id: string, status: Task['status'], from: Task['status'][]): Promise<Task> {
  return updateTasks((tasks) => {
    const t = findTask(tasks, id)
    if (!from.includes(t.status)) throw new Error(`"${t.title}" is ${t.status === 'active' ? 'already on' : t.status}.`)
    t.status = status
    if (status === 'active' && t.schedule) t.nextRunAt = nextRun(t.schedule, new Date())?.toISOString() ?? null
    return t
  })
}

/** Installs the runner when a scheduled task needs it; says what it did. */
async function ensureRunner(): Promise<string[]> {
  const s = await runnerStatus()
  if (s.installed) return []
  try {
    const what = await installRunner()
    return [dim(`Installed the background runner (${what}) — it checks for due tasks every minute. \`caspian tasks uninstall\` removes it.`)]
  } catch (err) {
    return [yellow(`! Couldn't install the background runner: ${err instanceof Error ? err.message : String(err)}`), yellow('  Scheduled runs wait until `caspian tasks install` works.')]
  }
}

async function addLines(words: string[], v: ParsedValues): Promise<string[]> {
  const request = words.join(' ').trim()
  if (!request) throw new Error('What should it do? caspian tasks add "<request>" [--daily 09:00 …]')
  if (v.shell && !v.edits) throw new Error('--shell goes with --edits: a read-only task runs no commands.')
  const link = v.link ? parseLink(v.link) : undefined
  if (v.scratch && link) throw new Error('--scratch is for a task with no project — leave out --link.')
  if (v.edits) readOnlyCheck({ link, scratch: v.scratch })
  let agent: string | undefined
  if (v.agent) {
    const id = parseAgentId(v.agent)
    if (!id) throw new Error(`Unknown tool "${v.agent}". Use one of: ${agentNames()}.`)
    agent = agentName(id)
  }
  const timeoutMinutes = v.timeout ? parseDuration(v.timeout) : DEFAULT_TIMEOUT_MINUTES
  if (!timeoutMinutes) throw new Error(`Can't read --timeout "${v.timeout}". Try 15m or 1h.`)
  const schedule = scheduleFromFlags(scheduleFlags(v))
  if (v.scratch) await fs.mkdir(scratchDir(), { recursive: true })
  const task = await addTask({
    title: v.title?.trim() || titleFrom(request),
    request,
    cwd: v.scratch ? scratchDir() : process.cwd(),
    ...(link ? { link } : {}),
    ...(v.scratch ? { scratch: true } : {}),
    schedule,
    edits: !!v.edits,
    shell: !!v.shell,
    agent,
    model: v.model,
    timeoutMinutes,
    notify: v.notify !== false
  })
  const lines = [
    `${green('✓')} Added ${bold(task.id)} ${task.title}`,
    `  ${dim([schedule ? `${describeSchedule(schedule)} · ${nextText(task, false)}` : `backlog — runs when you say: caspian tasks run ${task.id}`, accessText(task), tilde(task.cwd)].join(' · '))}`
  ]
  if (schedule) lines.push(...(await ensureRunner()))
  return lines
}

const scheduleFlags = (v: ParsedValues): ScheduleFlags => ({ when: v.when, at: v.at, every: v.every, daily: v.daily, weekdays: v.weekdays, weekly: v.weekly, cron: v.cron })

/** A task tied to a desktop-app project, or with no project, stays read-only. */
function readOnlyCheck(t: { link?: Task['link']; scratch?: boolean }): void {
  if (t.link?.kind === 'canvas') throw new Error("A project's tasks are read-only — changes to a project go through its Copilot, so they land in its History.")
  if (t.scratch) throw new Error('A task with no project is read-only: there are no files of its own to change.')
}

/** `caspian tasks edit <id> …`: changes only what's given. A new schedule counts from now. */
async function editLines(id: string, v: ParsedValues): Promise<string[]> {
  const flags = scheduleFlags(v)
  const schedule = Object.values(flags).some((x) => x !== undefined) ? scheduleFromFlags(flags) : undefined
  const timeoutMinutes = v.timeout !== undefined ? parseDuration(v.timeout) : undefined
  if (timeoutMinutes === null) throw new Error(`Can't read --timeout "${v.timeout}". Try 15m or 1h.`)
  let agent: string | undefined
  if (v.agent) {
    const parsed = parseAgentId(v.agent)
    if (!parsed) throw new Error(`Unknown tool "${v.agent}". Use one of: ${agentNames()}.`)
    agent = agentName(parsed)
  }
  const t = await updateTasks((tasks) => {
    const t = findTask(tasks, id)
    if (v.title !== undefined) t.title = v.title.trim() || t.title
    if (v.request !== undefined) {
      if (!v.request.trim()) throw new Error("--request can't be empty.")
      t.request = v.request.trim()
    }
    if (v.edits !== undefined) {
      if (v.edits) readOnlyCheck(t)
      t.edits = v.edits
      if (!v.edits) t.shell = false
    }
    if (v.shell !== undefined) {
      if (v.shell && !t.edits) throw new Error('--shell goes with --edits: a read-only task runs no commands.')
      t.shell = v.shell
    }
    if (agent) t.agent = agent
    if (v.model !== undefined) t.model = v.model || undefined
    if (timeoutMinutes) t.timeoutMinutes = timeoutMinutes
    if (v.notify !== undefined) t.notify = v.notify
    if (schedule !== undefined) {
      t.schedule = schedule
      t.scheduleText = schedule ? describeSchedule(schedule) : 'backlog'
      // A finished one-off given a new time is back on.
      if (t.status === 'done' && schedule) t.status = 'active'
      t.nextRunAt = schedule && t.status === 'active' ? (nextRun(schedule, new Date())?.toISOString() ?? null) : null
    }
    return { ...t }
  })
  const lines = [`${green('✓')} Updated ${bold(t.title)} ${dim(`· ${[t.schedule ? `${t.scheduleText} · ${nextText(t, false)}` : 'backlog', accessText(t)].join(' · ')}`)}`]
  if (t.schedule && t.status === 'active') lines.push(...(await ensureRunner()))
  return lines
}

/** Ends `id`'s run: asks it to stop (it ends the tool and records "stopped"), then — if it's
 *  still going after 20s — ends the process tree outright. */
async function stopLines(id: string): Promise<string[]> {
  const t = findTask(await readTasks(), id)
  const running = await runningOf(t.id)
  if (!running) throw new Error(`"${t.title}" isn't running.`)
  await requestStop(t.id)
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500))
    if (!(await runningOf(t.id))) return [`${yellow('■')} Stopped ${bold(t.title)}.`]
  }
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(running.pid), '/T', '/F'], { windowsHide: true })
  else {
    try {
      process.kill(-running.pid, 'SIGKILL') // a background run leads its own process group
    } catch {
      try {
        process.kill(running.pid, 'SIGKILL')
      } catch {
        /* gone already */
      }
    }
  }
  await clearStop(t.id)
  await runningOf(t.id) // clears the dead run's lock
  return [`${yellow('■')} Stopped ${bold(t.title)} (it didn't end by itself, so it was ended outright — this run isn't recorded).`]
}

const statusText: Record<RunStatus, string> = { ok: 'done', failed: 'failed', timeout: 'timed out', stopped: 'stopped' }

/** Runs `task` here and now, under its lock and time limit, and keeps the record. */
export async function runTaskNow(task: Task, o: { trigger: TaskRun['trigger']; runId?: string; background: boolean }, deps: TaskDeps): Promise<TaskRun> {
  const runId = o.runId ?? newRunId()
  const release = await claimRun(task.id, runId)
  if (!release) throw new Error(`"${task.title}" is already running.`)
  const start = new Date()
  if (o.background) process.stdout.write(`caspian ${deps.version} · task ${task.id} "${task.title}" · run ${runId} · ${start.toISOString()}\n${task.cwd}\n\n`)
  const ac = new AbortController()
  let why = 'stopped' as RunStatus
  const timer = setTimeout(() => {
    why = 'timeout'
    ac.abort()
  }, task.timeoutMinutes * 60_000)
  const onSignal = (): void => ac.abort()
  process.on('SIGTERM', onSignal)
  await clearStop(task.id)
  const poll = setInterval(() => {
    void stopRequested(task.id).then((stop) => {
      if (stop && !ac.signal.aborted) ac.abort()
    })
  }, 1000)
  let run: TaskRun
  try {
    const r = await deps.execute(task, ac.signal)
    run = {
      id: runId,
      taskId: task.id,
      trigger: o.trigger,
      start: start.toISOString(),
      end: new Date().toISOString(),
      status: r.cancelled ? 'stopped' : 'ok',
      tool: r.tool,
      model: r.model,
      sessionId: r.sessionId,
      files: r.files,
      answer: r.answer,
      summary: summaryOf(r.answer),
      costUsd: r.costUsd,
      ...(r.cancelled ? { error: 'It didn\'t run.' } : {})
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const status: RunStatus = ac.signal.aborted ? why : 'failed'
    run = {
      id: runId,
      taskId: task.id,
      trigger: o.trigger,
      start: start.toISOString(),
      end: new Date().toISOString(),
      status,
      files: [],
      answer: '',
      summary: '',
      error:
        status === 'timeout' ? `Stopped after ${formatDuration(task.timeoutMinutes * 60)} (--timeout).`
        : status === 'stopped' ? 'Stopped before it finished.'
        : message.slice(0, 500)
    }
  } finally {
    clearTimeout(timer)
    clearInterval(poll)
    process.off('SIGTERM', onSignal)
    await clearStop(task.id)
  }
  if (o.background) run.log = logFile(runId)
  try {
    await recordRun(run)
  } finally {
    await release()
  }
  if (o.background) {
    process.stdout.write(`\n${run.status === 'ok' ? '✓' : '✗'} ${statusText[run.status]}${run.error ? `: ${run.error}` : ''}\n`)
    if (task.notify) await notify(`Caspian · ${task.title}`, `${statusText[run.status][0].toUpperCase()}${statusText[run.status].slice(1)}${run.error ? ` — ${run.error}` : run.summary ? ` — ${run.summary}` : ''}`)
  }
  return run
}

async function statusLines(): Promise<string[]> {
  const s = await runnerStatus()
  const tasks = await readTasks()
  const scheduled = tasks.filter((t) => t.status === 'active' && t.schedule).length
  const where = process.platform === 'win32' ? `Task Scheduler ("${WIN_TASK_NAME}")` : process.platform === 'darwin' ? 'launchd (md.caspian.tasks)' : 'crontab'
  const lines = [
    `${bold('Background runner')}: ${s.installed ? green('installed') : yellow('not installed')} ${dim(`· ${where}`)}`,
    `  Last tick: ${s.lastTick ? `${ago(s.lastTick.toISOString())} ${dim(`(${shortDate(s.lastTick)})`)}` : s.installed && !s.stale ? 'not yet — the first is within a minute' : 'never'}`,
    `  Tasks: ${scheduled} scheduled, ${tasks.filter((t) => t.status === 'active' && !t.schedule).length} in the backlog, ${tasks.filter((t) => t.status === 'paused').length} paused`,
    dim(`  Its own log: ${tickLog()}`)
  ]
  if (!s.installed) lines.push(yellow('  `caspian tasks install` puts it in.'))
  else if (s.stale)
    lines.push(yellow('  It should tick every minute. Run `caspian tasks install` again to repair it, and check its log.'))
  return lines
}

type ParsedValues = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string }

/** `caspian tasks <args>` → the lines to print. Throws with what to fix. */
export async function tasksCommand(args: string[], deps: TaskDeps): Promise<string[]> {
  const { values: v, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true, allowNegative: true }) as { values: ParsedValues; positionals: string[] }
  const [sub = 'list', ...rest] = positionals
  if (v.help || sub === 'help') return [TASKS_HELP]
  // Every command keeps the runner's wrapper pointing at this caspian (an upgrade, a moved app).
  if (sub !== 'tick') await refreshRunner()
  switch (sub) {
    case 'list':
    case 'ls':
      return listLines(!!v.all, v.link)
    case 'add':
    case 'new':
      return addLines(rest, v)
    case 'show':
      return showLines(rest.join(' '))
    case 'edit':
      return editLines(rest.join(' '), v)
    case 'stop':
      return stopLines(rest.join(' '))
    case 'link': {
      const [id = '', spec = ''] = rest
      const link = parseLink(spec)
      const t = await updateTasks((tasks) => {
        const t = findTask(tasks, id)
        if (link.kind === 'canvas' && t.edits) throw new Error(`"${t.title}" may change files, and a project's tasks are read-only. \`caspian tasks edit ${t.id} --no-edits\` first.`)
        t.link = link
        delete t.scratch
        return t
      })
      return [`${green('✓')} ${bold(t.title)} now belongs to ${formatLink(link)}.`]
    }
    case 'unlink': {
      const t = await updateTasks((tasks) => {
        const t = findTask(tasks, rest.join(' '))
        delete t.link
        return t
      })
      return [`${bold(t.title)} belongs to no project now (it still runs in ${tilde(t.cwd)}).`]
    }
    case 'relink': {
      // A draft became a project (the desktop app calls this): its tasks follow, read-only.
      if (!v.from || !v.to) throw new Error('caspian tasks relink --from <link> --to <link>')
      const [from, to] = [parseLink(v.from), parseLink(v.to)]
      const moved = await updateTasks((tasks) => {
        const hits = tasks.filter((t) => sameLink(t.link, from))
        for (const t of hits) {
          t.link = to
          if (to.kind === 'canvas') {
            t.edits = false
            t.shell = false
          }
        }
        return hits.length
      })
      return [moved ? `Moved ${moved} task${moved === 1 ? '' : 's'} to ${formatLink(to)}.` : 'No tasks to move.']
    }
    case 'log':
    case 'logs':
      return logLines(rest[0] ?? '', rest[1])
    case 'run': {
      const task = findTask(await readTasks(), rest.join(' '))
      if (v.background) {
        await runTaskNow(task, { trigger: v.trigger === 'schedule' ? 'schedule' : 'manual', runId: v['run-id'], background: true }, deps)
        return []
      }
      if (v.detach || deps.inSession) {
        if (await runningOf(task.id)) throw new Error(`"${task.title}" is already running.`)
        spawnBackgroundRun(task, 'manual')
        return [`${cyan('◆')} Started ${bold(task.title)} in the background. ${dim(`caspian tasks show ${task.id} once it's done.`)}`]
      }
      const run = await runTaskNow(task, { trigger: 'manual', background: false }, deps)
      return [`${STATUS_MARK[run.status]} ${dim(`Task ${statusText[run.status]}${run.error ? `: ${run.error}` : ''} · recorded as run ${run.id}`)}`]
    }
    case 'pause': {
      const t = await setStatus(rest.join(' '), 'paused', ['active'])
      return [`${yellow('■')} Paused ${bold(t.title)}. caspian tasks resume ${t.id} restarts it.`]
    }
    case 'resume': {
      const t = await setStatus(rest.join(' '), 'active', ['paused'])
      return [`${green('▶')} ${bold(t.title)} is back on${t.nextRunAt ? ` — next run ${shortDate(new Date(t.nextRunAt))}` : ''}.`]
    }
    case 'done': {
      const t = await setStatus(rest.join(' '), 'done', ['active', 'paused'])
      return [`${green('✓')} ${bold(t.title)} is done.${t.schedule ? ' Its scheduled runs stop.' : ''}`]
    }
    case 'reopen': {
      const t = await setStatus(rest.join(' '), 'active', ['done'])
      return [`${green('↺')} ${bold(t.title)} is open again.${t.nextRunAt ? ` Next run ${shortDate(new Date(t.nextRunAt))}.` : ''}`]
    }
    case 'rm':
    case 'remove':
    case 'delete': {
      const t = await updateTasks((tasks) => {
        const found = findTask(tasks, rest.join(' '))
        tasks.splice(tasks.indexOf(found), 1)
        return found
      })
      await fs.rm(path.join(tasksDir(), 'runs', `${t.id}.jsonl`), { force: true })
      return [`Deleted ${bold(t.title)} and its history.`]
    }
    case 'tick': {
      const started = await tick()
      await pruneLogs().catch(() => undefined)
      return started.length ? [`${new Date().toISOString()} started ${started.join(', ')}`] : []
    }
    case 'install': {
      const what = await installRunner()
      return [`${green('✓')} Background runner installed: ${what}. Due tasks start within a minute.`]
    }
    case 'uninstall':
      await uninstallRunner()
      return ['Background runner removed. Your tasks are kept — scheduled ones just won\'t run until `caspian tasks install`.']
    case 'status':
      return statusLines()
    default:
      throw new Error(`Unknown: caspian tasks ${sub}. caspian tasks --help lists what it does.`)
  }
}
