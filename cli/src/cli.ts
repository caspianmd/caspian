#!/usr/bin/env node
import { importCommand } from './importCommand.js'
import { existsSync, readFileSync } from 'fs'
import path from 'path'
import { runCompact, runHook } from './compact.js'
import { parseArgs } from 'util'
import { AGENTS, agentInfo, agentNames, detectAgents, findExecutable, findInstalled, modelName, onAgentActivity, parseAgentId, type AgentId } from './agents.js'
import { modelEnabled, TURNED_OFF_HINT } from './modelAccess.js'
import { defaultEngineModel, engineProblem, engineText, parseEngine, type Engine } from './builtinAgent.js'
import { openrouterKey } from './openrouter.js'
import { modelsCommand } from './modelsCommand.js'
import { pluginsCommand } from './pluginsCommand.js'
import { mediaCommand } from './mediaCommand.js'
import { autopilotMode, configPath, readConfig, writeConfig, type Config } from './config.js'
import { headerLines, setToolAccess, setUpdateNotice } from './header.js'
import { cachedUpdateNotice, checkForUpdate } from './update.js'
import { enterFullScreen, type FullScreen } from './screen.js'
import { commandCompletions, commandHints, highlightKeyword, readInputBox, rule, type CommandSpec, type InputOverlay } from './prompt.js'
import { accessOf, baselineFor, billingOf, modelsFor, parseTarget, runRequest, summarizerFor, type RequestTarget, type Session } from './copilot.js'
import { getModelTable } from './estimate.js'
import { allTimeSavings, bothSidesText, callTotals, flushSavings, sessionSavings } from './savings.js'
import { sendFeedback } from './feedback.js'
import { settingsMenu } from './settings.js'
import { inspectRepo } from './repo.js'
import { bareResumeFlag, newSessionId, type Turn } from './sessions.js'
import { ago, handoffLines, loadSession, memoryLines, resumableSessions, sessionsLines, shortId, usageReportLines, type LoadedSession } from './commands.js'
import { buildInjection, DEFAULT_BUDGET_TOKENS } from './store/inject.js'
import { migrateProject } from './store/migrate.js'
import { projectDir, projectRoot } from './store/paths.js'
import { flushUsage, onUsageChange } from './usage.js'
import { flushCalibration } from './calibration.js'
import { SessionStore } from './store/session.js'
import { onTextCall } from './textCall.js'
import { desktopDraftsEnabled, desktopInstalled, writeDraft } from './desktop.js'
import { splitArgs, tasksCommand, type TaskDeps, type TaskExecution } from './taskCommands.js'
import { listSkills, saveSkillFromChat } from './workspace.js'
import type { Task } from './tasks.js'
import { buildReport, completedRequests, recordOutcome, reportLines, requestTotal, wordWrap } from './sessionReport.js'
import { bold, cyan, dim, fail, formatUsd, green, info, interactive, red, select, withSpinner, yellow } from './ui.js'

const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as { version: string }).version

const HELP = `${bold('caspian')} — a copilot on top of the AI coding CLIs you already have

${bold('Usage')}
  caspian                      interactive session in this folder
  caspian "<request>"          one request, then exit
  caspian -c                   continue the last session in this project
  caspian resume [id]          resume a session (no id: pick from a list; also -r [id])
  caspian sessions             list this project's sessions (the git root, else this folder)
  caspian memory [list | show <name> | delete <name>]   the project's memory
  caspian handoff [id]         the latest handoff summary (of one session, with an id)
  caspian usage [--session <id> | --all]   which models ran, how often and when
  caspian tasks [add | show | run | pause | rm …]   requests that run in the background, on a
                               schedule or from a backlog (caspian tasks --help)
  caspian import <path>         import AI chat exports, context or skills (JSON/JSONL/ZIP/Markdown)
  caspian import list | show <id> | library   browse project imports or reuse shared imports
  caspian agents               list the AI tools found on this machine
  caspian models [--help]      every AI model, on or off; set up open-source models (shared with the app)
  caspian plugins [--help]     Google Calendar, Gmail, Chrome: connect and turn on (shared with the app)
  caspian image "<what>"       make a picture on your OpenRouter key (saved to ./generated) — --help for options
  caspian video "<what>"       make a short video on your OpenRouter key (shows the price first)
  caspian use <tool>           make <tool> the default (${agentNames()})
  caspian use openrouter|open-source [model]   run requests on OpenRouter or a downloaded open-source
                               model, with caspian's built-in agent

${bold('Each request')}
  1. Autopilot: triage on a cheap model — question or change, fast / balanced / capable
     (balanced when it can't tell). Your wording is never changed, except with /refine
  2. Routes by tier: the matching model, on the best-suited installed tool (subscriptions first)
  3. Every change gets a pre-flight check to approve: turns, tokens, time and API-price cost
  4. Runs the tool in the background here and shows its answer, what it touched and the cost.
     Questions are read-only; changes may edit files; shell commands only with --shell

${bold('Options')}
  -c, --continue        pick up the most recent session in this folder
  -r, --resume [id]     pick up a saved session (an id prefix is enough)
  -a, --agent <tool>    run everything on this tool: ${agentNames()}, openrouter, open-source
  -m, --model <id>      pin a model (routing off)
      --refine          reword the request on a cheap model first (like /refine)
      --no-autopilot    autopilot off: no triage, the default tool's own default model
  -y, --yes             no confirmations
      --shell           let the tool run shell commands (tests, builds, git) during changes.
                        Gemini then runs in yolo mode (every tool, no approval); Cursor can
                        only make changes with this on
      --project-mcp     let Claude Code start the MCP servers in this repo's .mcp.json (off by
                        default: they are programs the repo chooses)
      --project-settings  let tools load this repo's own settings, hooks included (off by
                        default: hooks are programs the repo chooses)
      --dry-run         show what would run, don't start the tool
  -h, --help            this help
  -v, --version

${bold('Interactive commands')}
  /settings  /agents  /use <tool|openrouter|open-source|auto>  /model <id|auto>  /models  /plugins [connect|enable|disable <plugin>]
  /image <what>  /video <what>  (make a picture or video on your OpenRouter key — or just ask: "make a logo for this app")
  /import <file-or-folder|list|show id|library> (other AI chats, context and skills)
  /<tool> <request>   this one request on that tool: /claude, /codex, /grok … (autopilot and pre-flight still apply)
  /<model> <request>  this one request on that model: /claude-fable-5-1, /gpt-6-astra … (pre-flight still applies)
  /refine <request> (reword it first, then run it)  /autopilot on|off  /preflight on|off  /shell on|off
  /feedback <what to tell us> (drafts a GitHub issue on the cheapest model)
  /context (what every request is given)  /memory [list|show|delete]  /handoff [id]  /usage [--all|--session <id>]
  /skills (list global skills)  /skill save <name> (save the last answer as a reusable skill; remove skills in desktop Skills)
  /tasks [add|show|run|pause|resume|done|rm] (background tasks; runs start in the background)
  /new (fresh conversation)  /sessions  /cost  /help
  clear (empties the screen)  Esc while something runs stops it
  exit (or Ctrl+D) leaves

Settings: ${configPath()}`

const COMMANDS = new Set(['agents', 'help'])

/** A report inside a session — shown like every other command's output. */
const printLines = (lines: string[]): void => {
  for (const l of lines) info(l)
}

/** A report from `caspian sessions | memory | handoff | usage`: on stdout, so it can be piped,
 *  and fully written before the process exits. */
const printReport = (lines: string[]): Promise<void> =>
  new Promise((resolve) => process.stdout.write(`${lines.join('\n')}\n`, () => resolve()))

/** `-c`: this project's latest session. `-r <id>` / `resume <id>`: that one. `-r` alone: a
 *  picker. Sessions are per project — a subfolder of the repo finds the same ones. */
async function sessionToResume(cwd: string, resume: string | undefined, cont: boolean): Promise<LoadedSession | null> {
  if (resume) {
    const s = await loadSession({ cwd }, resume)
    if (!s) throw new Error(`No session "${resume}" in this project. \`caspian sessions\` lists them.`)
    return s
  }
  const all = await resumableSessions({ cwd })
  if (!all.length) throw new Error('No saved sessions in this project yet.')
  if (cont || !interactive()) return loadSession({ cwd }, all[0].id)
  const picked = await select(
    'Resume which session?',
    all.slice(0, 9).map((r) => ({ value: r.id, label: r.title.slice(0, 60), hint: `${shortId(r.id)} · ${ago(r.end)} · ${r.turns} request${r.turns === 1 ? '' : 's'}` }))
  )
  return picked ? loadSession({ cwd }, picked) : null
}

function restore(session: Session, saved: LoadedSession): void {
  session.id = saved.record.id
  session.createdAt = saved.record.start
  session.turns = saved.turns
  session.history = saved.turns.map((t) => t.request)
  const last = saved.turns[saved.turns.length - 1]
  session.lastExchange = last && { request: last.request, answer: last.answer }
}

const REPLAY_LINES = 12

/** The resumed conversation, back on screen — long replies cut to their first lines. */
function printTranscript(turns: Turn[]): void {
  for (const t of turns) {
    process.stdout.write(`${dim('❯')} ${t.request}\n\n`)
    const lines = t.answer.split('\n')
    const more = lines.length > REPLAY_LINES ? `\n${dim(`… ${lines.length - REPLAY_LINES} more lines`)}` : ''
    process.stdout.write(`${lines.slice(0, REPLAY_LINES).join('\n')}${more}\n`)
    const files = t.files.length
      ? `changed ${t.files.slice(0, 8).join(', ')}${t.files.length > 8 ? ` +${t.files.length - 8} more` : ''}`
      : 'no files changed'
    process.stdout.write(`${dim(`${t.engine ? `${t.engine} · ${t.model}` : agentInfo(t.agent).label} · ${files}`)}\n\n`)
  }
  process.stdout.write(`${dim(`── resumed · ${turns.length} earlier request${turns.length === 1 ? '' : 's'} ──`)}\n\n`)
}

const resumeLines = (session: Session): string[] => (session.turns.length ? [dim(`Resume this session: caspian -r ${shortId(session.id)}`)] : [])

function resumeHint(session: Session): void {
  printLines(resumeLines(session))
}

async function listAgents(config: Config): Promise<void> {
  const found = await detectAgents()
  for (const s of found) {
    const isDefault = config.agent === s.info.id
    if (s.file) {
      const m = modelsFor({ agent: s.info.id, config })
      info(
        `${green('●')} ${bold(s.info.label)}${isDefault ? cyan(' (default)') : ''} ${dim(s.version ?? '')}\n` +
          `    fast: ${modelName(m.fast)} · balanced: ${modelName(m.balanced)} · capable: ${modelName(m.capable)}\n` +
          `    ${dim(s.file)}`
      )
    } else if (findInstalled(s.info.id)) {
      info(`${dim('○')} ${dim(s.info.label)} ${dim(`— turned off. ${TURNED_OFF_HINT}`)}`)
    } else {
      info(`${dim('○')} ${dim(s.info.label)} ${dim(`— not installed. ${s.info.installHint}`)}`)
    }
  }
}

/** OpenRouter or an open-source model, when `--agent pro|open-source` asks for it, or config's
 *  `engine` does (and `--agent` doesn't name a tool). With no tool installed at all, one of them
 *  is used if it can be — a downloaded open-source model, else OpenRouter when a key is set. */
async function pickEngine(flag: string | undefined, model: string | undefined, config: Config): Promise<Engine | undefined> {
  const fromFlag = flag ? parseEngine(flag) : null
  if (fromFlag) {
    const picked = model ?? (config.engine?.kind === fromFlag ? config.engine.model : undefined) ?? defaultEngineModel(fromFlag)
    if (!picked) throw new Error(fromFlag === 'open-source' ? 'No open-source model is set up yet: caspian models' : `Every OpenRouter model is turned off. ${TURNED_OFF_HINT}`)
    const engine: Engine = { kind: fromFlag, model: picked }
    const problem = await engineProblem(engine)
    if (problem) throw new Error(problem)
    return engine
  }
  const anyTool = AGENTS.some((a) => findExecutable(a.id))
  if (!flag && config.engine) {
    const problem = await engineProblem(config.engine)
    if (!problem) return config.engine
    if (anyTool) {
      info(yellow(`! ${problem} Using your installed tools instead.`))
      return undefined
    }
    throw new Error(problem)
  }
  if (flag || anyTool) return undefined
  // No tool here: an open-source model that's set up, else OpenRouter.
  const oss = defaultEngineModel('open-source')
  if (oss) return { kind: 'open-source', model: oss }
  const pro = defaultEngineModel('caspian-pro')
  if (pro && openrouterKey()) return { kind: 'caspian-pro', model: pro }
  return undefined
}

/** --agent, else the configured default if it's installed, else the first installed tool. */
function pickAgent(flag: string | undefined, config: Config): AgentId {
  if (flag) {
    const id = parseAgentId(flag)
    if (!id) throw new Error(`Unknown tool "${flag}". Use one of: ${agentNames()}.`)
    if (!findExecutable(id) && findInstalled(id)) throw new Error(`${agentInfo(id).label} is turned off. ${TURNED_OFF_HINT}`)
    if (!findExecutable(id)) throw new Error(`${agentInfo(id).label} isn't installed. ${agentInfo(id).installHint}`)
    return id
  }
  if (config.agent && findExecutable(config.agent)) return config.agent
  const first = AGENTS.find((a) => findExecutable(a.id))
  if (!first && AGENTS.some((a) => findInstalled(a.id))) throw new Error(`Every installed AI tool is turned off. ${TURNED_OFF_HINT}`)
  if (!first) {
    throw new Error(
      `No AI coding tool found. Install one:\n${AGENTS.map((a) => `  ${a.label}: ${a.installHint}`).join('\n')}\n` +
        'Or run on OpenRouter with your own key (caspian settings), or an open-source model (caspian models).'
    )
  }
  return first.id
}

async function useAgent(name: string, config: Config): Promise<AgentId> {
  const id = parseAgentId(name)
  if (!id) throw new Error(`Unknown tool "${name}". Use one of: ${agentNames()}.`)
  if (!findExecutable(id)) info(yellow(`! ${agentInfo(id).label} isn't installed yet — saved anyway.`))
  config.agent = id
  delete config.engine
  await writeConfig(config)
  return id
}

async function runCommand(cmd: string, config: Config): Promise<void> {
  switch (cmd) {
    case 'agents':
      return listAgents(config)
    case 'help':
      info(HELP)
  }
}

/** Handles one `/command` in the interactive session. False means leave. */
async function slashCommand(line: string, session: Session): Promise<boolean> {
  const [cmd, ...rest] = line.slice(1).trim().split(/\s+/)
  const arg = rest.join(' ')
  switch (cmd) {
    case 'exit':
    case 'quit':
    case 'q':
      return false
    case 'help':
      info(HELP)
      break
    case 'agents':
      await listAgents(session.config)
      break
    case 'plugins':
      await pluginsCommand(rest)
      break
    case 'models':
      await modelsCommand(rest)
      break
    case 'image':
    case 'video':
      await mediaCommand(cmd, splitArgs(arg), session.cwd)
      break
    case 'import':
      await importCommand(splitArgs(arg), session.cwd)
      break
    case 'settings':
      await settingsMenu(session, refreshHeader)
      break
    case 'use': {
      if (arg === 'auto') {
        session.engine = undefined
        session.pinnedAgent = false
        info('Each request goes to the best-suited installed tool.')
        break
      }
      const [first, ...more] = arg.split(/\s+/)
      const kind = parseEngine(first ?? '')
      if (kind) {
        const model = more.join(' ') || defaultEngineModel(kind)
        if (!model) {
          fail(kind === 'open-source' ? 'No open-source model is set up yet: caspian models' : `Every OpenRouter model is turned off. ${TURNED_OFF_HINT}`)
          break
        }
        const engine: Engine = { kind, model }
        const problem = await engineProblem(engine)
        if (problem) fail(problem)
        else {
          session.engine = engine
          info(`Every request now runs on ${bold(engineText(engine))}, with caspian's built-in agent. /use auto to go back to your tools.`)
        }
        break
      }
      const id = parseAgentId(arg)
      if (!id) fail(`Unknown tool "${arg}". /use ${agentNames().replace(/, /g, '|')}, openrouter, open-source, or /use auto.`)
      else if (!findExecutable(id) && findInstalled(id)) fail(`${agentInfo(id).label} is turned off. ${TURNED_OFF_HINT}`)
      else if (!findExecutable(id)) fail(`${agentInfo(id).label} isn't installed. ${agentInfo(id).installHint}`)
      else {
        session.engine = undefined
        session.agent = id
        session.pinnedAgent = true
        info(`Every request now runs on ${bold(agentInfo(id).label)}. /use auto to let caspian pick again.`)
      }
      break
    }
    case 'model':
      if (session.engine) {
        const model = !arg || arg === 'auto' ? defaultEngineModel(session.engine.kind) : arg
        const next: Engine | null = model ? { kind: session.engine.kind, model } : null
        const problem = next ? await engineProblem(next) : 'No model of it is available.'
        if (problem || !next) fail(problem ?? '')
        else {
          session.engine = next
          info(`Now on ${bold(engineText(next))}.`)
        }
        break
      }
      if (arg && arg !== 'auto' && !modelEnabled(session.agent, arg)) {
        fail(`${arg} is turned off for ${agentInfo(session.agent).label}. ${TURNED_OFF_HINT}`)
        break
      }
      session.forcedModel = !arg || arg === 'auto' ? undefined : arg
      info(session.forcedModel ? `Model pinned to ${bold(session.forcedModel)}.` : 'Model routing on.')
      break
    case 'autopilot': {
      const mode = arg.toLowerCase()
      if (mode && !['on', 'off'].includes(mode)) {
        fail(`/autopilot on|off.`)
        break
      }
      // Bare /autopilot reports; it doesn't change anything.
      if (mode) {
        session.autopilot = mode as 'on' | 'off'
        session.config.autopilot = session.autopilot
        await writeConfig(session.config)
      }
      info(`Autopilot ${session.autopilot === 'off' ? 'Off' : 'On'}.`)
      refreshHeader()
      break
    }
    case 'preflight':
      session.preflight = arg !== 'off'
      info(`Pre-flight ${session.preflight ? 'on — every change waits for your OK' : 'off — changes run at once'} for this session. /settings to change the default.`)
      refreshHeader()
      break
    case 'shell':
      session.allowShell = arg === 'on'
      info(`Shell commands ${session.allowShell ? 'allowed' : 'off'} during changes.`)
      break
    case 'cost': {
      const { label } = agentInfo(session.agent)
      const billing = await billingOf(session)
      if (session.spentUsd > 0) info(`Billed this session: ${formatUsd(session.spentUsd)}.`)
      else if (billing === 'subscription') info(`Nothing billed — ${label} runs on your subscription.`)
      else if (billing === 'api') info(`Nothing billed yet this session.`)
      else info(`${label} doesn't report what it charges; check its own account.`)
      for (const line of await savingsLines(session)) info(line)
      break
    }
    case 'context': {
      // Exactly what every tool run is given: the project memory and the last handoff.
      if (!session.store) {
        info(dim('No project store this session — nothing is added to requests.'))
        break
      }
      const inj = await buildInjection(session.store.projectDir, session.config.contextBudgetTokens ?? DEFAULT_BUDGET_TOKENS)
      info(
        inj.text
          ? `${dim(`~${inj.tokens} tokens${inj.trimmed ? ', trimmed to the budget' : ''} · ${session.store.projectDir}`)}\n\n${inj.text.trim()}`
          : dim('Nothing yet — memory starts after the first change, a handoff when a session ends.')
      )
      break
    }
    case 'sessions':
      printLines(await sessionsLines({ cwd: session.cwd }))
      break
    case 'memory':
      printLines(await memoryLines({ cwd: session.cwd }, rest))
      break
    case 'skills': {
      const skills = await listSkills()
      printLines(skills.length ? skills.map((skill) => `${bold(skill.id)}${skill.description ? ` — ${skill.description}` : ''}`) : [dim('No saved skills yet. Use /skill save <name> after an answer, or create one in desktop Plugins → Skills.')])
      break
    }
    case 'skill': {
      const action = rest.shift()?.toLowerCase()
      if (action !== 'save') {
        fail('Use /skill save <name>. Skills can be removed in desktop Plugins → Skills.')
        break
      }
      if (!session.lastExchange) {
        fail('There is no answer in this chat to save yet. Ask something first.')
        break
      }
      const name = (rest.join(' ') || session.lastExchange.request).toLowerCase()
        .normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/g, '')
      if (!name) {
        fail('Add a skill name: /skill save <name>.')
        break
      }
      const description = session.lastExchange.request.replace(/\s+/g, ' ').trim().slice(0, 300).replace(/"/g, '\\"')
      const content = ['---', 'description: ' + JSON.stringify(description), '---', '', '# ' + name.replace(/-/g, ' '), '', 'Use these instructions when the request is relevant.', '', session.lastExchange.answer.trim(), ''].join('\n')
      await saveSkillFromChat(name, content)
      info(`Saved global skill ${bold(name)}. It's available in every Caspian chat on this device.`)
      break
    }
    case 'handoff':
      printLines(await handoffLines({ cwd: session.cwd }, arg || undefined))
      break
    case 'usage': {
      const sessionFlag = /--session[= ](\S+)/.exec(arg)?.[1]
      printLines(await usageReportLines({ cwd: session.cwd }, { all: /--all\b/.test(arg), session: sessionFlag ?? (arg === 'this' ? session.id : undefined) }))
      break
    }
    case 'tasks':
      printLines(await tasksCommand(splitArgs(arg), { ...taskDeps, inSession: true }))
      break
    case 'new':
      resumeHint(session)
      await closeStore(session)
      session.id = newSessionId()
      await openStore(session)
      session.createdAt = new Date().toISOString()
      session.turns = []
      session.spentUsd = 0
      session.history = []
      session.lastExchange = undefined
      info('Fresh conversation. The repo context (.caspian/context.md) carries over — edit or delete it to reset.')
      break
    default:
      fail(`Unknown command /${cmd}. /help lists them.`)
  }
  return true
}

let migrated = false

/** Brings the project's old context file and sessions into the store (store/migrate.ts) — says
 *  so the one time it does anything. Never fatal. */
async function migrateOnce(cwd: string): Promise<void> {
  if (migrated) return
  migrated = true
  const m = await migrateProject(cwd).catch(() => ({ memories: 0, sessions: 0 }))
  if (m.memories || m.sessions) {
    const what = [m.sessions && `${m.sessions} earlier session${m.sessions === 1 ? '' : 's'}`, m.memories && `${m.memories} memor${m.memories === 1 ? 'y' : 'ies'} from .caspian/context.md`].filter(Boolean)
    info(dim(`Moved ${what.join(' and ')} into ${projectDir(projectRoot(cwd))} (the old files are left as they were).`))
  }
}

/** Opens `session`'s record in the project store. Never fatal: without it, requests still run. */
async function openStore(session: Session): Promise<void> {
  if (session.dryRun) return
  await migrateOnce(session.cwd)
  session.store = await SessionStore.open({ cwd: session.cwd, sessionId: session.id, tool: session.agent, caspianVersion: VERSION }).catch(() => undefined)
}

/** Ends `session`'s record: a handoff if it ran anything since the last one, then session_end. */
async function closeStore(session: Session): Promise<void> {
  const store = session.store
  if (!store) return
  if (store.runsSinceHandoff() > 0) await withSpinner('Writing a handoff', () => store.makeHandoff(summarizerFor(session))).catch(() => undefined)
  await store.close().catch(() => undefined)
}

/** Lets the background context refresh land before the process exits. */
async function finishContext(session: Session): Promise<void> {
  if (session.contextUpdate) await withSpinner('Updating context', () => session.contextUpdate!)
  await flushUsage() // the usage bars' last write
  await flushCalibration() // what the last change took, for the next pre-flight
  await closeStore(session) // the handoff, session_end, the index's last word
  const table = await getModelTable()
  await flushSavings(baselineFor(session, table), table) // this session into the all-time totals
}

/** `/cost`: this session's and all-time savings against the single-tool baseline. */
async function savingsLines(session: Session): Promise<string[]> {
  const table = await getModelTable()
  const baseline = baselineFor(session, table)
  if (!baseline) return [dim('Savings: no baseline to compare with — set "baseline" in config.json to a priced model.')]
  const s = sessionSavings(baseline, table)
  const all = allTimeSavings()
  const session_ = bothSidesText(s, baseline)
  const allTime = all ? bothSidesText(all, baseline) : []
  const lines = [
    `${bold('Savings')} ${dim(`vs running everything on ${agentInfo(baseline.agent).label} · ${modelName(baseline.model)}`)}`,
    `  This session: ${session_.length ? session_.join(' · ') : dim('nothing counted yet')}`
  ]
  if (allTime.length) lines.push(`  All time:     ${allTime.join(' · ')} ${dim(`since ${all!.since}`)}`)
  lines.push(dim('  Subscriptions show plan usage (tokens of the baseline model); API keys show dollars, at list prices.'))
  lines.push(dim("  Same token counts priced both ways, so it's approximate; a request sent again right after earns no saving."))
  const unpriced = s.api.unpriced + s.plan.unpriced
  if (unpriced) lines.push(dim(`  ${unpriced} call${unpriced === 1 ? '' : 's'} left out (the tool reports no tokens, or the model has no price).`))
  return lines
}

/** How wide the exit's dividers and wrapped text are: the terminal, up to 100 columns. */
const exitWidth = (): number => Math.min(process.stderr.columns || process.stdout.columns || 80, 100) - 1

/** The exit report: the session's numbers. Nothing when no request ran. */
async function sessionReport(session: Session): Promise<string[][]> {
  const table = await getModelTable()
  const baseline = baselineFor(session, table)
  const report = buildReport({ savings: baseline && { baseline, totals: sessionSavings(baseline, table) } })
  return requestTotal(report) ? [reportLines(report)] : []
}

/** With the desktop app installed, a session that got something done is left there as a
 *  temporary project (desktop.ts) — on this machine only. */
async function desktopDraft(session: Session): Promise<string[] | null> {
  const h = session.store?.lastHandoff
  if (!h || !completedRequests() || !desktopDraftsEnabled(session.config) || !desktopInstalled()) return null
  const saved = await writeDraft({
    version: 1,
    id: session.id,
    createdAt: new Date().toISOString(),
    cwd: session.repo.root,
    name: path.basename(session.repo.root) || 'Caspian session',
    requests: completedRequests(),
    tools: [...new Set(callTotals().map((c) => agentInfo(c.agent).label))],
    goals: h.goals,
    decisions: h.decisions,
    files: h.files,
    openTasks: h.openTasks
  }).catch(() => null)
  if (!saved) return null
  // Everything under the ◆ line is indented, wrapped lines included.
  const width = exitWidth() - 2
  const [first, ...rest] = wordWrap('Left this session in the Caspian app as a draft project. Open it there to turn it into a real one.', width)
  return [
    `${cyan('◆')} ${first}`,
    ...rest.map((l) => `  ${l}`),
    ...wordWrap('Stays on this machine. Turn off: "desktopDrafts": false in config.json (or /settings), or CASPIAN_DESKTOP_DRAFTS=0.', width).map((l) => `  ${dim(l)}`)
  ]
}

/** The line under the input box. */
function statusLine(session: Session): string {
  const mode = session.allowShell ? `${yellow('⏵⏵ edits + shell')}` : `${cyan('⏵⏵')} edits only`
  const parts = [`${mode} ${dim('(shift+tab to switch)')}`]
  if (session.autopilot === 'off') parts.push('autopilot off')
  if (!session.preflight) parts.push('pre-flight off')
  if (session.engine) parts.push(`on ${engineText(session.engine)}`)
  else if (session.forcedModel) parts.push(`model pinned: ${modelName(session.forcedModel)}`)
  else if (session.pinnedAgent) parts.push(`tool pinned: ${agentInfo(session.agent).label}`)
  if (session.spentUsd > 0) parts.push(`${formatUsd(session.spentUsd)} billed this session`)
  parts.push('/help')
  return `  ${parts.join(dim(' · '))}`
}

/** Shown in the empty box as `Try "…" (tab)`; Tab or → fills it in. */
const SUGGESTIONS = ['explain how auth works here', 'fix the failing test', 'add input validation to the signup form', 'where is the config loaded?']

/** Words that do something in the session — shown in cyan as they're typed. */
const KEYWORDS: ReadonlySet<string> = new Set([
  'exit',
  'clear',
  ...['settings', 'import', 'agents', 'plugins', 'models', 'image', 'video', 'use', 'model', 'refine', 'feedback', 'autopilot', 'preflight', 'shell', 'context', 'memory', 'skills', 'skill', 'handoff', 'usage', 'tasks', 'new', 'sessions', 'clear', 'cost', 'help', 'exit', 'quit', 'q'].map(
    (c) => `/${c}`
  ),
  // `/<tool>` and `/<model>` (one request sent there).
  ...AGENTS.flatMap((a) => [a.name, ...a.knownModels]).map((c) => `/${c}`)
])
const highlightInput = (text: string): string => highlightKeyword(text, KEYWORDS, cyan)

/** What typing a /command shows above the box: its format and what it does. */
const COMMAND_SPECS: readonly CommandSpec[] = [
  { name: '/import', args: '<file-or-folder|list|show id|library>', description: 'import other AI chats, context and skills without duplicates' },
  { name: '/settings', args: '', description: 'autopilot, default tool, pre-flight, savings baseline, OpenRouter key' },
  { name: '/use', args: `<${AGENTS.map((a) => a.name).join('|')}|auto>`, description: 'every request on one tool (auto: caspian picks)' },
  { name: '/model', args: '<id|auto>', description: 'pin a model for every request (auto: routing back on)' },
  { name: '/refine', args: '<request>', description: 'reword the request first, then run it' },
  { name: '/autopilot', args: '<on|off>', description: 'triage each request to pick the model and tool' },
  { name: '/preflight', args: '<on|off>', description: 'approve each change before it runs' },
  { name: '/shell', args: '<on|off>', description: 'let tools run tests, builds, git during changes' },
  { name: '/agents', args: '', description: 'the AI tools found on this machine' },
  { name: '/cost', args: '', description: 'what this session billed and saved' },
  { name: '/context', args: '', description: 'what every request is given: memory + last handoff' },
  { name: '/memory', args: '[list|show <name>|delete <name>]', description: "the project's memory" },
  { name: '/skills', args: '', description: 'list reusable skills shared across chats and devices' },
  { name: '/skill', args: 'save <name>', description: 'save the last answer as a global skill; remove skills in desktop Plugins → Skills' },
  { name: '/handoff', args: '[id]', description: 'the latest handoff summary' },
  { name: '/usage', args: '[--all|--session <id>]', description: 'which models ran, how often and when' },
  { name: '/tasks', args: '[add|show|run|pause|resume|done|rm]', description: 'requests that run in the background, on a schedule or from a backlog' },
  { name: '/new', args: '', description: 'start a fresh conversation' },
  { name: '/sessions', args: '', description: "this project's sessions" },
  { name: '/feedback', args: '<what to tell us>', description: 'draft a GitHub issue for the Caspian team' },
  { name: '/clear', args: '', description: 'empty the screen' },
  { name: '/help', args: '', description: 'every command and option' },
  { name: '/exit', args: '', description: 'leave' },
  // `/<tool> <request>` and `/<model> <request>`: one request sent there.
  ...AGENTS.map((a) => ({ name: `/${a.name}`, args: '<request>', description: `this request on ${a.label} (autopilot picks its model)` })),
  ...AGENTS.flatMap((a) =>
    a.knownModels.map((m) => ({ name: `/${m.toLowerCase()}`, args: '<request>', description: `this request on ${modelName(m)} (${a.label})` }))
  )
  // One entry per name, the first winning — as in parseTarget, /codex is the tool, not Devin's model.
].filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i)
const inputHints = (text: string): string[] => commandHints(text, COMMAND_SPECS, cyan)

/** What Tab cycles through after a command that takes a fixed set of values. */
const COMMAND_VALUES: Readonly<Record<string, readonly string[]>> = {
  '/use': [...AGENTS.map((a) => a.name), 'auto'],
  '/model': ['auto', ...AGENTS.flatMap((a) => a.knownModels)].filter((m, i, all) => all.indexOf(m) === i),
  '/autopilot': ['on', 'off'],
  '/preflight': ['on', 'off'],
  '/shell': ['on', 'off'],
  '/memory': ['list', 'show', 'delete'],
  '/usage': ['--all', '--session'],
  '/tasks': ['add', 'show', 'run', 'log', 'pause', 'resume', 'done', 'rm', 'status']
}
const inputCompletions = (text: string): string[] => commandCompletions(text, COMMAND_SPECS, COMMAND_VALUES)

/** Repaints the pinned header (a no-op outside the interactive session). */
let refreshHeader = (): void => undefined
/** Empties the conversation area under the header (a no-op outside the interactive session). */
let clearScreen = (): void => undefined

/** Full screen (screen.ts): the header pinned on top, the conversation scrolling under it. */
async function repl(session: Session): Promise<void> {
  const screen = enterFullScreen((compact) => headerLines(VERSION, session.cwd, session, compact))
  refreshHeader = screen.refresh
  clearScreen = screen.clear
  // "(active)" and the usage bars follow every tool call.
  const stopActivity = onAgentActivity(screen.refresh)
  const stopUsage = onUsageChange(screen.refresh)
  // A newer release: a line in the header. Asked of npm in the background on every new session.
  void checkForUpdate(VERSION, { fresh: true }).then((notice) => {
    setUpdateNotice(notice)
    screen.refresh()
  })
  // Who's signed in, for the header — the same checks routing uses, so they run once.
  for (const a of AGENTS) {
    if (!findExecutable(a.id)) continue
    void accessOf(session, a.id)
      .then((access) => {
        setToolAccess(a.id, access)
        screen.refresh()
      })
      .catch(() => undefined)
  }
  try {
    if (session.turns.length) printTranscript(session.turns)
    await conversation(session, screen)
  } finally {
    stopActivity()
    stopUsage()
    refreshHeader = () => undefined
    clearScreen = () => undefined
    screen.close()
  }
}

async function conversation(session: Session, screen: FullScreen): Promise<void> {
  // Up-arrow reaches a resumed session's requests too.
  const history: string[] = [...session.history]
  let overlayFrame: InputOverlay | null = null
  let redrawPrompt = (): void => undefined
  let closePrompt = (): void => undefined
  let currentStop: AbortController | undefined
  const queue: string[] = []
  let working = false
  let shouldQuit = false
  let promptPaused = false
  let resumePrompt: (() => void) | undefined

  const processLine = async (text: string): Promise<boolean> => {
    // `clear`: an empty conversation area under the header (the conversation itself goes on).
    if (/^\/?clear$/i.test(text)) {
      clearScreen()
      return true
    }
    if (history[history.length - 1] !== text) history.push(text)
    process.stdout.write(`${dim('❯')} ${highlightInput(text)}\n\n`)
    if (text.toLowerCase() === 'exit') return false
    const refine = /^\/refine(?:\s+([\s\S]*))?$/i.exec(text)
    if (refine && !refine[1]?.trim()) {
      fail('Type the request after it: /refine <request>. It gets reworded, you pick which to send, then it runs.')
      process.stdout.write('\n')
      return true
    }
    const [, word = '', rest = ''] = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text) ?? []
    const feedback = !refine && word.toLowerCase() === 'feedback'
    const target: RequestTarget | null = refine || feedback || !text.startsWith('/') ? null : parseTarget(word, session.config)
    if ((feedback || target) && !rest.trim()) {
      fail(feedback
        ? 'Type what you want to tell us after it: /feedback <what to tell us>.'
        : `Type the request after it: /${word} <request>.${target!.model ? '' : ` (/use ${word} sends every request there.)`}`)
      process.stdout.write('\n')
      return true
    }
    if (text.startsWith('/') && !refine && !feedback && !target) {
      const keepGoing = await slashCommand(text, session)
      process.stdout.write('\n')
      return keepGoing
    }
    const stop = new AbortController()
    currentStop = stop
    const onStop = (): void => stop.abort()
    process.on('SIGINT', onStop)
    try {
      const ran = feedback
        ? await sendFeedback(session, rest.trim(), VERSION, stop.signal)
        : await runRequest(session, refine ? refine[1].trim() : target ? rest.trim() : text, {
            refine: !!refine, signal: stop.signal, target: target ?? undefined
          })
      if (!feedback) recordOutcome(ran ? 'completed' : 'cancelled')
      if (!ran) {
        info(dim('Cancelled.'))
      }
    } catch (err) {
      if (!feedback) recordOutcome(stop.signal.aborted ? 'stopped' : 'failed')
      if (stop.signal.aborted) {
        info(yellow('■ Stopped.'))
      } else fail(err instanceof Error ? err.message : String(err))
    } finally {
      process.off('SIGINT', onStop)
      if (currentStop === stop) currentStop = undefined
    }
    process.stdout.write('\n')
    return true
  }

  const pump = async (): Promise<void> => {
    if (working) return
    working = true
    redrawPrompt()
    while (queue.length && !shouldQuit) {
      const text = queue.shift()!
      redrawPrompt()
      const [, word = ''] = /^\/(\S+)/.exec(text) ?? []
      const routedRequest = word && word.toLowerCase() !== 'refine' && word.toLowerCase() !== 'feedback' && !!parseTarget(word, session.config)
      const isCommand = text.startsWith('/') && !routedRequest && !['refine', 'feedback'].includes(word.toLowerCase())
      if (isCommand) promptPaused = true
      try {
        if (!(await processLine(text))) shouldQuit = true
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err))
      } finally {
        if (isCommand) {
          promptPaused = false
          resumePrompt?.()
          resumePrompt = undefined
        }
      }
    }
    working = false
    redrawPrompt()
    if (shouldQuit) closePrompt()
  }

  while (!shouldQuit) {
    while (promptPaused) await new Promise<void>((resolve) => { resumePrompt = resolve })
    if (shouldQuit) break
    const suggestion = SUGGESTIONS[history.length % SUGGESTIONS.length]
    const line = await readInputBox({
      placeholder: `Try "${suggestion}" (tab)`,
      suggestion,
      history,
      status: () => statusLine(session),
      onShiftTab: () => {
        session.allowShell = !session.allowShell
      },
      highlight: highlightInput,
      hints: (text) => [
        ...(working ? [dim('Working — Enter queues · Esc stops the current request')] : []),
        ...queue.map((item, i) => `${dim(`Queued ${i + 1}:`)} ${item}`),
        ...inputHints(text)
      ],
      complete: inputCompletions,
      overlay: (frame) => {
        overlayFrame = frame
        screen.setOverlay(() => overlayFrame)
      },
      refreshOverlay: screen.refresh,
      onRedrawReady: (redraw) => { redrawPrompt = redraw },
      onCloseReady: (close) => { closePrompt = close },
      onEscape: () => currentStop?.abort()
    })
    if (line === null) {
      shouldQuit = true
      currentStop?.abort()
      if (working) await new Promise<void>((resolve) => {
        const wait = (): void => {
          if (working) setTimeout(wait, 20)
          else resolve()
        }
        wait()
      })
      return
    }
    const text = line.trim()
    if (!text) continue
    queue.push(text)
    void pump()
  }
}

/**
 * One background task's request (taskCommands.ts), unattended: a session of its own in the
 * task's folder, recorded in that project's store like any other, with every confirmation
 * skipped — so read-only unless the task was added with --edits.
 */
async function executeTask(task: Task, signal: AbortSignal): Promise<TaskExecution> {
  if (!existsSync(task.cwd)) throw new Error(`Its folder is gone: ${task.cwd}`)
  const config = await readConfig()
  const session: Session = {
    id: newSessionId(),
    createdAt: new Date().toISOString(),
    turns: [],
    agent: pickAgent(task.agent, config),
    config,
    repo: await inspectRepo(task.cwd),
    cwd: task.cwd,
    history: [],
    yes: true,
    dryRun: false,
    forcedModel: task.model,
    allowShell: task.edits && task.shell,
    projectMcp: config.projectMcp === true,
    projectSettings: config.projectSettings === true,
    preflight: false,
    spentUsd: 0,
    autopilot: autopilotMode(config.autopilot),
    pinnedAgent: !!task.agent,
    access: {}
  }
  await openStore(session)
  onTextCall((e) => session.store?.aux(e))
  try {
    const ran = await runRequest(session, task.request, { signal, readOnly: !task.edits })
    const last = session.turns[session.turns.length - 1]
    return {
      answer: last?.answer ?? '',
      files: last?.files ?? [],
      tool: last && (last.engine ?? agentInfo(last.agent).label),
      model: last?.model,
      sessionId: session.turns.length ? session.id : undefined,
      costUsd: session.spentUsd || undefined,
      cancelled: !ran
    }
  } finally {
    await finishContext(session)
  }
}

const taskDeps: TaskDeps = { version: VERSION, execute: executeTask }

async function readStdin(): Promise<string> {
  let text = ''
  process.stdin.setEncoding('utf-8')
  for await (const chunk of process.stdin) text += chunk
  return text
}

async function main(): Promise<number> {
  // Called by bash inside a tool's run, not by people (see compact.ts).
  const [internal, ...rest] = process.argv.slice(2)
  // stdout is a pipe there: let each write drain before process.exit.
  const print = (text: string): Promise<void> => new Promise((resolve) => (text ? process.stdout.write(text, () => resolve()) : resolve()))
  if (internal === '__hook') {
    await print(await runHook(await readStdin()))
    return 0
  }
  if (internal === '__compact') {
    const { text, code } = await runCompact(rest[0], rest[1], rest[2])
    await print(text && `${text}\n`)
    return code
  }

  // Background tasks have options of their own (taskCommands.ts).
  if (internal === 'models') return modelsCommand(rest)
  if (internal === 'plugins') return pluginsCommand(rest)
  if (internal === 'image' || internal === 'video') return mediaCommand(internal, rest)

  if (internal === 'tasks') {
    const lines = await tasksCommand(rest, taskDeps)
    if (lines.length) await printReport(lines)
    return 0
  }

  const { values, positionals } = parseArgs({
    args: bareResumeFlag(process.argv.slice(2)),
    allowPositionals: true,
    allowNegative: true,
    options: {
      continue: { type: 'boolean', short: 'c' },
      resume: { type: 'string', short: 'r' },
      agent: { type: 'string', short: 'a' },
      model: { type: 'string', short: 'm' },
      refine: { type: 'boolean' },
      autopilot: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      shell: { type: 'boolean' },
      'project-mcp': { type: 'boolean' },
      'project-settings': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      session: { type: 'string' },
      all: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' }
    }
  })
  if (values.help) {
    info(HELP)
    return 0
  }
  if (values.version) {
    info(VERSION)
    return 0
  }

  const config = await readConfig()
  // The project store's commands. `resume [id]` falls through to the session below.
  const [command, ...args] = positionals
  const here = { cwd: process.cwd() }
  if (command === 'import') {
    await importCommand(args, here.cwd, !!values.yes)
    return 0
  }
  // The old in-repo context file and ~/.caspian/sessions come over once, before anything reads.
  if (['sessions', 'memory', 'handoff', 'usage', 'resume'].includes(command) || values.continue || values.resume !== undefined) await migrateOnce(here.cwd)
  if (command === 'sessions' && !args.length) {
    await printReport(await sessionsLines(here))
    return 0
  }
  if (command === 'memory') {
    await printReport(await memoryLines(here, args))
    return 0
  }
  if (command === 'handoff' && args.length <= 1) {
    await printReport(await handoffLines(here, args[0]))
    return 0
  }
  if (command === 'usage' && !args.length) {
    await printReport(await usageReportLines(here, { session: values.session, all: values.all }))
    return 0
  }
  const resumeCommand = command === 'resume' && args.length <= 1
  if (resumeCommand) values.resume = args[0] ?? ''
  if (positionals.length === 1 && COMMANDS.has(positionals[0])) {
    await runCommand(positionals[0], config)
    return 0
  }
  const useEngine = positionals[0] === 'use' && positionals.length >= 2 ? parseEngine(positionals[1]) : null
  if (useEngine) {
    const model = positionals[2] ?? defaultEngineModel(useEngine)
    if (!model) throw new Error(useEngine === 'open-source' ? 'No open-source model is set up yet: caspian models' : `Every OpenRouter model is turned off. ${TURNED_OFF_HINT}`)
    const engine: Engine = { kind: useEngine, model }
    const problem = await engineProblem(engine)
    if (problem) info(yellow(`! ${problem} — saved anyway.`))
    config.engine = engine
    await writeConfig(config)
    info(`Default: ${bold(engineText(engine))}, with caspian's built-in agent. caspian use <tool> goes back to a tool.`)
    return 0
  }
  if (positionals.length === 2 && positionals[0] === 'use' && parseAgentId(positionals[1])) {
    const id = await useAgent(positionals[1], config)
    info(`Default tool: ${bold(agentInfo(id).label)}.`)
    return 0
  }

  const engine = await pickEngine(values.agent, values.model, config)
  const agent = engine ? (AGENTS.find((a) => findExecutable(a.id))?.id ?? 'claude-code') : pickAgent(values.agent, config)
  if (!engine && values.model && !modelEnabled(agent, values.model)) throw new Error(`${values.model} is turned off for ${agentInfo(agent).label}. ${TURNED_OFF_HINT}`)
  const cwd = process.cwd()
  const session: Session = {
    id: newSessionId(),
    createdAt: new Date().toISOString(),
    turns: [],
    agent,
    config,
    repo: await inspectRepo(cwd),
    cwd,
    history: [],
    yes: !!values.yes,
    dryRun: !!values['dry-run'],
    forcedModel: engine ? undefined : values.model,
    engine,
    allowShell: values.shell ?? config.allowShell ?? false,
    projectMcp: values['project-mcp'] ?? config.projectMcp === true,
    projectSettings: values['project-settings'] ?? config.projectSettings === true,
    preflight: config.preflight ?? true,
    spentUsd: 0,
    autopilot: values.autopilot === false ? 'off' : autopilotMode(config.autopilot),
    pinnedAgent: !!values.agent,
    access: {}
  }

  if (values.continue || values.resume !== undefined) {
    const saved = await sessionToResume(cwd, values.resume || undefined, !!values.continue)
    if (!saved) return 1
    restore(session, saved)
  }

  // The transcript and the project's index; caspian's own calls (triage, refine…) go in too.
  await openStore(session)
  onTextCall((e) => session.store?.aux(e))

  const request = resumeCommand ? '' : positionals.join(' ').trim()
  if (request) {
    // Once a day for one-shot runs: asked alongside the request, read when it's done.
    const update = checkForUpdate(VERSION)
    const ran = await runRequest(session, request, { refine: !!values.refine })
    await finishContext(session)
    printUpdateNotice(await update)
    return ran ? 0 : 1
  }
  if (!interactive()) {
    fail('No request given, and this isn\'t an interactive terminal. Run `caspian "<request>"`.')
    return 2
  }
  await repl(session)
  await finishContext(session)
  // The exit: the report, the desktop draft and how to resume, divided.
  const blocks = [...(await sessionReport(session)), (await desktopDraft(session)) ?? [], resumeLines(session)].filter((b) => b.length)
  const divider = rule(exitWidth())
  blocks.forEach((b, i) => printLines(i ? [divider, ...b] : b))
  printUpdateNotice(await cachedUpdateNotice(VERSION))
  return 0
}

/** The update notice under the output, after the session's screen is gone. */
function printUpdateNotice(notice: string | null): void {
  if (notice) info(cyan(`↑ ${notice}`))
}


main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${red('✗')} ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
)
