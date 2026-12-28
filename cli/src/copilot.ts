import { localDecisionRoutes, runLocalDecision } from './localAutopilot.js'
import { spawnSync } from 'child_process'
import { projectMcpFile, repoConfigBlock, runAgent, shellBlock } from './agentRun.js'
import { ENGINE_LABEL, engineModelLabel, engineProblem, engineText, fixedPromptChars, runBuiltinAgent, type Engine } from './builtinAgent.js'
import { OPEN_SOURCE_MODELS } from './openSourceCatalog.js'
import { lookupKey, type PricedModel } from './estimate.js'
import { AGENTS, agentInfo, blockedBy, detectAccess, findExecutable, modelName, parseAgentId, withPlanOverride, type Access, type AgentId, type Billing, type Blocked } from './agents.js'
import type { Config } from './config.js'
import { CONTEXT_SUMMARY_SYSTEM_PROMPT, contextForPrompt, parseSummary } from './context.js'
import { pluginContextForPrompt, readPlugins, skillContextForPrompt } from './workspace.js'
import { missingPluginsFor, notConnectedNote, type ChatPluginId } from './pluginContext.js'
import { offerPlugins } from './pluginsCommand.js'
import { mediaForRequest } from './mediaCommand.js'
import { readModelAccess } from './modelAccess.js'
import { readMemory, writeMemory } from './store/memory.js'
import { runTextCall } from './textCall.js'
import { estimateChange, getModelTable, priceModel, type Estimate, type ModelTable } from './estimate.js'
import { chargedText, estimateHostedRun, estimateRangeText, newBill, stoppedText, TINY_USD, type HostedEstimate } from './hostedEstimate.js'
import { calibrate, calibrationFor, MIN_RUNS, recordRun } from './calibration.js'
import { baselineOf, bothSidesText, currentRequest, recordCall, sessionSavings, setBilling, startRequest, type Baseline } from './savings.js'
import type { SessionStore, Summarizer } from './store/session.js'
import { buildInjection, DEFAULT_BUDGET_TOKENS, type Injection } from './store/inject.js'
import type { SwitchReason, TranscriptEvent } from './store/events.js'
import type { RepoInfo } from './repo.js'
import type { Turn } from './sessions.js'
import { ensureRawDir } from './compact.js'
import { setToolAccess } from './header.js'
import { modelForTier, routeWithRoom, type Route } from './routing.js'
import { headroom, tightest, usageOf, type Headroom } from './usage.js'
import { refineRequest, TIERS, triage, UNDECIDED_TIER, type Tier, type Triage } from './triage.js'
import { recordTier } from './sessionReport.js'
import { ask, bold, cyan, dim, formatDuration, formatTokens, formatUsd, green, info, interactive, select, selectTable, tableLines, withSpinner, yellow } from './ui.js'

/**
 * One request, start to finish:
 *  0. only with `/refine <request>`: reword it on the cheap model, the user picks which to send;
 *  1. autopilot on: triage on the tool's cheap model (falling back across available tools if
 *     its quota is nearly out) — question vs change, FAST / BALANCED / CAPABLE, rough size
 *     Undecided = BALANCED;
 *  2. route: the tier picks the model, and — unless the user pinned a tool — which installed
 *     tool runs it (routing.ts). Autopilot off: the default tool's own default model;
 *  3. before every change, a pre-flight check to approve — turns, tokens, time (and cost when billed),
 *     on the routed model and the fast route;
 *  4. run the tool headless in the repo — out of sight — and show its reply, the tools it
 *     used, what changed and what it cost. A question runs read-only.
 */

export interface Session {
  /** Saved as `~/.caspian/sessions/<id>.json` after each request (sessions.ts). */
  id: string
  createdAt: string
  /** Every finished request and its reply, oldest first — what `--resume` restores. */
  turns: Turn[]
  agent: AgentId
  config: Config
  repo: RepoInfo
  cwd: string
  /** Requests already sent (as sent — refined ones reworded), oldest first. */
  history: string[]
  /** Skip every confirmation. */
  yes: boolean
  dryRun: boolean
  /** Pinned model — routing off. */
  forcedModel?: string
  /** Let the tool run shell commands (tests, builds, git…) during a change. */
  allowShell: boolean
  /** Load the repo's `.mcp.json` into Claude Code runs (`--project-mcp`; off by default). */
  projectMcp?: boolean
  /** Let tools load the repo's own settings, hooks included (`--project-settings`; off by default). */
  projectSettings?: boolean
  /** A pre-flight card to approve before every change (off: changes run at once). */
  preflight: boolean
  /** The last request and the tool's reply — so "do that" / "now the tests" work, whichever
   *  tool runs next. Everything older lives in `.caspian/context.md`. */
  lastExchange?: { request: string; answer: string }
  /** The context refresh after the last change, still running — awaited before the next
   *  request reads the context. */
  contextUpdate?: Promise<void>
  /** What this session actually cost — billed runs only (see AgentRunResult.costUsd). */
  spentUsd: number
  /** Autopilot: the tier picks the model and (unless pinned) the tool. Off: the default tool's
   *  own default model, every time. */
  autopilot: 'off' | 'on'
  /** The user picked the tool (`--agent`, `/use`): every request runs on it. Otherwise each
   *  request may go to another installed tool (see routing.ts). */
  pinnedAgent: boolean
  /** Each tool's login and billing, detected once per session on first need. */
  access: Partial<Record<AgentId, Promise<Access>>>
  /** The session's transcript and the project's index (store/session.ts); unset when the store
   *  couldn't be opened — requests run the same either way. */
  store?: SessionStore
  /** Requests run on OpenRouter or a downloaded open-source model, through caspian's built-in
   *  agent, instead of an installed tool (`/use pro`, `/use open-source`). Routing is off. */
  engine?: Engine
}

/** `agent`'s model for each tier (the session's own tool by default). */
export function modelsFor(session: Pick<Session, 'agent' | 'config'>, agent = session.agent): Record<Tier, string | undefined> {
  return {
    fast: modelForTier(session.config, agent, 'fast'),
    balanced: modelForTier(session.config, agent, 'balanced'),
    capable: modelForTier(session.config, agent, 'capable')
  }
}

const modelLabel = modelName

/** What savings are measured against: config's `baseline`, else the default tool's capable model. */
export const baselineFor = (session: Pick<Session, 'agent' | 'config'>, table: ModelTable): Baseline | null =>
  baselineOf(session.config, session.config.agent ?? session.agent, table)

/** Each tool's sign-in, plan and billing — detected once per session, with the user's
 *  `plans` setting on top, and narrowed when a run fails on its plan or limit. */
export function accessOf(session: Session, agent: AgentId): Promise<Access> {
  return (session.access[agent] ??= detectAccess(agent).then((a) => {
    const access = withPlanOverride(a, session.config.plans?.[agent])
    setBilling(agent, access.billing) // savings: dollars only for per-token billing
    return access
  }))
}

/** "Pro plan", "API key", … for the pre-flight's Billing row. */
function billingText(a: Access): string {
  if (a.billing === 'subscription') return a.plan ? `${a.plan} plan` : 'subscription'
  return BILLING_TEXT[a.billing]
}

/** The pre-flight's Plan limit row: "week 62% used", "! 5h 97% used", "not reported". */
function limitText(agent: AgentId, room: Headroom): string {
  if (!room.ok) return `! ${room.why}`
  const top = tightest(usageOf(agent).limits?.windows ?? [])
  if (top) return `${top.name} ${Math.round(top.used * 100)}% used`
  return agentInfo(agent).reportsLimits ? 'no data yet' : 'not reported'
}

/** How a tool pays — asked once per tool per session. */
export async function billingOf(session: Session, agent = session.agent): Promise<Billing> {
  return (await accessOf(session, agent)).billing
}

/** Where a request of `tier` runs: a pinned model or tool stays put; otherwise any installed,
 *  logged-in tool with room left on its plan for a change of `size` can take it (routing.ts). */
export async function routeFor(session: Session, tier: Tier, size: Size | null = null, mode: 'ask' | 'edit' = 'ask'): Promise<Route> {
  const home = session.agent
  if (session.forcedModel) return { agent: home, model: session.forcedModel, reason: 'pinned model' }
  if (session.autopilot === 'off') return { agent: home, reason: 'autopilot off' }
  const stay: Route = { agent: home, model: modelForTier(session.config, home, tier), reason: '' }
  if (session.pinnedAgent) return stay
  const installed = AGENTS.filter((a) => findExecutable(a.id)).map((a) => a.id)
  if (installed.length <= 1) return stay
  const access = await Promise.all(installed.map((id) => accessOf(session, id)))
  const usable = installed.map((agent, i) => ({ agent, ...access[i] })).filter((c) => c.usable && !shellBlock({ agent: c.agent, mode, allowShell: session.allowShell }) && !repoConfigBlock({ agent: c.agent, cwd: session.cwd, projectSettings: session.projectSettings }))
  if (!usable.length) return stay
  const candidates = await Promise.all(usable.map(async (c) => ({ ...c, room: await roomFor(session, c.agent, modelForTier(session.config, c.agent, tier), size) })))
  return routeWithRoom(tier, candidates, home, session.config, await getModelTable())
}

type Size = Pick<Triage, 'files' | 'lines'>

/** Tokens a change of `size` will take on a tool and model: the pre-flight's estimate, corrected
 *  by what that tool's past changes took. */
async function tokensFor(session: Session, size: Size, agent: AgentId, model: string | undefined): Promise<number> {
  const priced = priceModel(await getModelTable(), agent, model)
  const e = calibrate(estimateChange(size, session.repo, priced), calibrationFor(agent, model), priced.pricing)
  return e.inputTokens + e.outputTokens
}

/** Room left on a tool's plan limits for a change of `size`; no size: just "isn't nearly out". */
async function roomFor(session: Session, agent: AgentId, model: string | undefined, size: Size | null): Promise<Headroom> {
  return headroom(usageOf(agent), size ? await tokensFor(session, size, agent, model) : 0)
}

const routeLabel = (r: Route): string => `${agentInfo(r.agent).label} · ${modelLabel(r.model)}`

/** The size a pre-flight estimates when nothing sized the change. */
const ROUGH_SIZE = { files: 2, lines: 40 }

const TIER_TITLE: Record<Tier, string> = { fast: 'Fast', balanced: 'Balanced', capable: 'Capable' }

const BILLING_TEXT: Record<Billing, string> = { subscription: 'subscription', api: 'API key', unknown: "can't tell" }

/** The routes worth offering: one per tier, merged when two tiers land on the same model. The
 *  pick comes first in its tier's place. A pinned model or autopilot off: just the one route. */
async function preflightRoutes(session: Session, picked: Route, pickedTier: Tier, size: Size | null): Promise<{ route: Route; tiers: Tier[] }[]> {
  if (session.forcedModel || session.autopilot === 'off') return [{ route: picked, tiers: [pickedTier] }]
  const out: { route: Route; tiers: Tier[] }[] = []
  for (const tier of TIERS) {
    const route = tier === pickedTier ? picked : await routeFor(session, tier, size, 'edit')
    const same = out.find((o) => o.route.agent === route.agent && o.route.model === route.model)
    if (same) same.tiers.push(tier)
    else out.push({ route, tiers: [tier] })
  }
  return out
}

/**
 * Before every change (when pre-flight is on): a table with a column per route on offer — the
 * triage's pick marked "suggested" and selected — and rows for tool, model, billing and the
 * estimate (turns, tokens, time, cost). ←/→ picks a column, Enter runs it, Esc cancels. With
 * no triage size (autopilot off, the agent skipped it) the estimate rows say so. Null = cancelled.
 */
async function preflight(session: Session, t: Triage | null, picked: Route, pickedTier: Tier): Promise<Route | null> {
  const sized = !!t && t.lines > 0
  // Nothing sized it (autopilot off, the agent skipped it): estimate a typical small change instead.
  const size: Triage = sized ? t : { kind: 'change', tier: pickedTier, files: ROUGH_SIZE.files, lines: ROUGH_SIZE.lines }
  const options = await preflightRoutes(session, picked, pickedTier, sized ? t : null)
  const table = await getModelTable()
  const rows = ['Tool', 'Model', 'Billing', 'Plan limit', 'Turns', 'Tokens in', 'Tokens out', 'Time', 'Cost', 'Estimate']
  const columns = await Promise.all(
    options.map(async ({ route, tiers }, i) => {
      const access = await accessOf(session, route.agent)
      const room = await roomFor(session, route.agent, route.model, sized ? t : null)
      const suggested = route === picked
      const title = options.length > 1 ? `${tiers.map((x) => TIER_TITLE[x]).join(' / ')}${suggested ? ' (suggested)' : ''}` : 'This run'
      const priced = priceModel(table, route.agent, route.model)
      // The formula, corrected by what this tool's past changes actually took.
      const cal = calibrationFor(route.agent, route.model)
      const e = calibrate(estimateChange(size, session.repo, priced), cal, priced.pricing)
      const basis = cal.runs ? `from ${cal.runs} past run${cal.runs === 1 ? '' : 's'}` : `rough (${MIN_RUNS} runs to learn)`
      const cost =
        access.billing === 'api'
          ? `~${formatUsd(e.costUsd)}${priced.pricedAs ? '' : ' (default rates)'}`
          : access.billing === 'subscription'
            ? `on ${access.plan ? `${access.plan} plan` : 'subscription'}`
            : "can't tell"
      return {
        value: String(i),
        title,
        cells: [
          agentInfo(route.agent).label,
          modelLabel(route.model),
          billingText(access),
          limitText(route.agent, room),
          `~${e.turns}`,
          `~${formatTokens(e.inputTokens)}`,
          `~${formatTokens(e.outputTokens)}`,
          `~${formatDuration(e.seconds)}`,
          cost,
          basis
        ]
      }
    })
  )
  const what = sized
    ? `${t.files} file${t.files === 1 ? '' : 's'}, ~${t.lines} line${t.lines === 1 ? '' : 's'} changed (triage guess)`
    : `may edit files · rough estimate, nothing sized it${session.autopilot === 'off' ? ' (autopilot off)' : ''}`
  info(`\n${bold('Pre-flight')} ${dim(`— ${what}`)}`)
  info(dim('API keys are billed at list prices, before prompt caching; plans have no per-request charge.'))
  const start = Math.max(0, options.findIndex((o) => o.route === picked))
  if (session.yes || !interactive()) {
    for (const l of tableLines(rows, columns, start, process.stdout.columns || 80, false)) info(l)
    return picked
  }
  const choice = await selectTable('Run this change? /settings to turn off pre-flight', rows, columns, start)
  return choice === null ? null : options[Number(choice)].route
}

/** `/refine <request>` (or `--refine`): the request reworded on the cheap model, then the
 *  choice of refined, original or an edit of it. Null when the user cancelled. */
async function refined(session: Session, typed: string, background: string, signal?: AbortSignal): Promise<string | null> {
  const model = modelsFor(session).fast
  let text: string
  try {
    text = await withSpinner(`Refining on ${modelLabel(model)}`, () =>
      refineRequest({ agent: session.agent, model, background, history: session.history, message: typed, signal })
    )
  } catch (err) {
    if (signal?.aborted) throw new Error('Stopped.')
    info(yellow(`! Couldn't refine it, sending it as typed: ${err instanceof Error ? err.message : String(err)}`))
    return typed
  }
  if (text === typed) {
    info(dim('Already clear — sending it as typed.'))
    return typed
  }
  info(`${dim('Refined:')} ${text}`)
  if (session.yes || !interactive()) return text
  const picked = await select('Which prompt?', [
    { value: 'refined', label: 'Send refined' },
    { value: 'original', label: 'Send original', hint: typed.length > 60 ? `${typed.slice(0, 59)}…` : typed },
    { value: 'edit', label: 'Edit refined' },
    { value: 'cancel', label: 'Cancel' }
  ])
  if (picked === null || picked === 'cancel') return null
  if (picked === 'original') return typed
  if (picked === 'edit') {
    const edited = await ask(`${cyan('edit>')} `, text)
    return edited?.trim() || null
  }
  return text
}

/** One request sent somewhere in particular: `/claude <request>` (a tool) or
 *  `/claude-fable-5-1 <request>` (a model, on the tool that runs it). */
export interface RequestTarget {
  agent: AgentId
  /** Set for a model target: routing off for this request, like `/model`. */
  model?: string
}

/**
 * `claude` / `grok` / `claude-fable-5-1` … → where `/<word> <request>` sends the request, or
 * null when the word isn't a tool or a model caspian knows. Tool names win (`/codex` and
 * `/gemini` are the tools, though Devin has models by those names too). A model goes to the
 * tool it's set for in config.json or known on — the first installed one when several take it.
 */
export function parseTarget(word: string, config: Config, installed: (id: AgentId) => boolean = (id) => !!findExecutable(id)): RequestTarget | null {
  const agent = parseAgentId(word)
  if (agent) return { agent }
  const w = word.trim().toLowerCase()
  const owners = AGENTS.filter(
    (a) => a.knownModels.some((m) => m.toLowerCase() === w) || Object.values(config.models?.[a.id] ?? {}).some((m) => m?.toLowerCase() === w)
  )
  if (!owners.length) return null
  const owner = owners.find((a) => installed(a.id)) ?? owners[0]
  const model = owner.knownModels.find((m) => m.toLowerCase() === w) ?? Object.values(config.models?.[owner.id] ?? {}).find((m) => m?.toLowerCase() === w)!
  return { agent: owner.id, model }
}

/** Requests since the last handoff before a switch writes a new one. */
const HANDOFF_AFTER_RUNS = 2

/** The context every run gets, from the project store; null without one. */
async function injectionFor(session: Session): Promise<Injection | null> {
  if (!session.store) return null
  return buildInjection(session.store.projectDir, session.config.contextBudgetTokens ?? DEFAULT_BUDGET_TOKENS).catch(() => null)
}

/** A handoff's summary, on the session tool's cheap model. */
export function summarizerFor(session: Session): Summarizer {
  return async (system, prompt) => {
    const model = modelsFor(session).fast
    const reply = await runTextCall(session.agent, { system, prompt, maxTokens: 1500, model, timeoutMs: 120_000, purpose: 'handoff' })
    return { text: reply.text, model: model ?? null, tool: session.agent }
  }
}

/** Why a request runs where it does — the transcript's `model_switch` reason: the user's pick
 *  (a /<tool> or /<model> target, a pre-flight column, /model, /use, autopilot off), else routing's. */
export function switchReason(o: {
  target?: RequestTarget
  routing: Pick<Session, 'forcedModel' | 'pinnedAgent' | 'autopilot'>
  pickedOther: boolean
  routeReason: string
}): { reason: SwitchReason; detail: string } {
  if (o.target) return { reason: 'user', detail: `/${o.target.model ?? agentInfo(o.target.agent).name}` }
  if (o.pickedOther) return { reason: 'user', detail: 'pre-flight pick' }
  if (o.routing.forcedModel) return { reason: 'user', detail: '/model' }
  if (o.routing.pinnedAgent) return { reason: 'user', detail: '/use' }
  if (o.routing.autopilot === 'off') return { reason: 'user', detail: 'autopilot off' }
  return { reason: 'auto', detail: `routing: ${o.routeReason}` }
}

/** Returns false when the user cancelled. `refine`: reword it first (`/refine`). `target`: this
 *  request goes to that tool (autopilot still picks its model, pre-flight still asks) or that
 *  model (routing off for it, pre-flight still asks) — the session's own picks are untouched.
 *  `readOnly`: runs as a question whatever the triage says (a background task without --edits). */
export async function runRequest(
  session: Session,
  message: string,
  opts: { refine?: boolean; signal?: AbortSignal; target?: RequestTarget; readOnly?: boolean } = {}
): Promise<boolean> {
  const { signal, target } = opts
  const typed = message.trim()
  if (!typed) return false
  // Every model call from here (refine, triage, the run, the context refresh) counts toward it.
  startRequest(typed)
  if (!session.dryRun) session.store?.beginTurn(typed)
  if (target && !findExecutable(target.agent)) {
    const { label, installHint } = agentInfo(target.agent)
    throw new Error(`${label} isn't installed. ${installHint}`)
  }
  // Routing and triage see the target as if it were pinned; what the run leaves behind (turns,
  // history, cost, blocked tools) still lands on the real session.
  const routing: Session = target ? { ...session, agent: target.agent, pinnedAgent: true, forcedModel: target.model } : session
  if (session.contextUpdate) await withSpinner('Updating context', () => session.contextUpdate!)
  // The project's memory and last handoff, within the budget (store/inject.ts). Without a store,
  // the old in-repo context file, if there is one.
  // "Make a logo for this app": a picture or video, made on your OpenRouter key, not a coding task.
  // Not for a read-only background task (it would add files) or a dry run.
  if (!opts.readOnly && !session.dryRun && !target && (await mediaForRequest(typed, { cwd: session.cwd, canAsk: !session.yes && interactive(), yes: session.yes, signal }))) {
    return true
  }
  let injection = await injectionFor(session)
  let context = injection ? injection.text : await contextForPrompt(session.repo.root)
  // Plugins the request needs that aren't connected (asked about the inbox with Gmail off): offer
  // to connect each now — the CLI's version of the app's in-chat card. Unattended (a background
  // task, --yes) or declined, the model is told it can't see that, so it says so instead of guessing.
  let missing = await missingPluginsFor(typed, await readPlugins()).catch((): ChatPluginId[] => [])
  if (missing.length && !session.yes && !session.dryRun && interactive()) {
    missing = await offerPlugins(missing, async (q) =>
      (await select(q, [{ value: 'yes', label: 'Connect' }, { value: 'no', label: 'Continue without it' }], 0, { erase: true })) === 'yes'
    )
  }
  // Skills and plugins go to the tool that runs the request too, not just to triage.
  const extras =
    (await skillContextForPrompt()) +
    (await pluginContextForPrompt(typed)) +
    notConnectedNote(missing, 'they can connect it with `caspian plugins connect <name>` (or in the Caspian app\x27s Plugins), then ask again')
  const background = session.repo.background + context + extras

  let prompt = typed
  if (opts.refine) {
    const chosen = await refined(routing, typed, background, signal)
    if (chosen === null) return false
    prompt = chosen
  }

  // OpenRouter / an open-source model: the built-in agent, no routing.
  if (session.engine && !target) {
    return runEngineRequest(session, session.engine, typed === prompt ? typed : prompt, buildToolPrompt(context + extras, session.lastExchange, prompt), opts.readOnly ? 'ask' : 'edit', signal)
  }

  // Autopilot on: triage picks the tier (and so the model and tool). Off: no triage — the
  // default tool's own default model.
  let t: Triage | null = null
  if (routing.autopilot !== 'off' && !routing.forcedModel) {
    try {
      const routes = await localDecisionRoutes({ config: routing.config, inputTokens: Math.ceil((background.length + prompt.length) / 4), outputTokens: 500 })
      t = await withSpinner('Autopilot on your cheapest available model', () => runLocalDecision(routes, {
        system: '', prompt: '', maxTokens: 500, timeoutMs: 120000, signal
      }, (agent, request) => triage({ agent, model: request.model, background, history: session.history, message: prompt, signal })))
    } catch (err) {
      if (signal?.aborted) throw new Error('Stopped.')
      throw new Error(`Autopilot could not classify this request using your authenticated AI tools: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const tier: Tier = t?.tier ?? UNDECIDED_TIER
  recordTier(t?.tier ?? null)
  // Sized changes are checked against what's left on each plan; anything else only for being
  // nearly out.
  const size = t && t.kind === 'change' && t.lines > 0 ? t : null
  const mode = opts.readOnly || t?.kind === 'question' ? 'ask' : 'edit'
  let route = await routeFor(routing, tier, size, mode)
  if (target) route = { ...route, reason: `/${target.model ?? agentInfo(target.agent).name}` }

  const tierText = routing.forcedModel ? 'pinned' : routing.autopilot === 'off' ? '' : t ? t.tier : `${UNDECIDED_TIER}, no triage`
  const kindText = t ? (t.kind === 'question' ? 'question' : t.lines ? `change, ~${t.lines} line${t.lines === 1 ? '' : 's'}` : 'change') : ''
  info(`${green('→')} ${agentInfo(route.agent).label} · ${bold(modelLabel(route.model))} ${dim(`(${[tierText, kindText, route.reason].filter(Boolean).join(' · ')})`)}`)

  // Pre-flight (when on) before every change — anything that may edit files. Only a triaged
  // question (read-only) goes straight through.
  const suggested = route
  if (mode === 'edit' && session.preflight) {
    const chosen = await preflight(routing, t, route, tier)
    if (!chosen) return false
    route = chosen
  }
  // Going ahead on a tool that's low anyway — pinned, autopilot off, picked in pre-flight, or
  // every tool is low: say so, and let a limit hit take it out as usual.
  const room = await roomFor(session, route.agent, route.model, size)
  if (!room.ok) info(yellow(`! ${agentInfo(route.agent).label} may hit its plan limit: ${room.why}`))
  if (!session.dryRun) {
    const why = switchReason({ target, routing, pickedOther: route !== suggested, routeReason: route.reason || `${tier} tier` })
    const store = session.store
    // Moving to another tool or model mid-task: hand the work over first, so the new one starts
    // from a summary rather than cold — once a couple of requests have built up since the last.
    if (store?.willSwitch(route.agent, route.model) && store.runsSinceHandoff() >= HANDOFF_AFTER_RUNS) {
      await withSpinner('Writing a handoff', () => store.makeHandoff(summarizerFor(session))).catch(() => undefined)
      injection = await injectionFor(session)
      if (injection) context = injection.text
    }
    await store?.route(route.agent, route.model, why.reason, why.detail).catch(() => undefined)
    if (injection) store?.noteInjection(injection)
  }

  if (session.dryRun) {
    info(`${dim(`Dry run — would run (${mode === 'ask' ? 'read-only' : session.allowShell ? 'edits + shell' : 'edits'})`)} ${bold(routeLabel(route))}${dim(':')}\n${prompt}`)
    return true
  }

  if (signal?.aborted) throw new Error('Stopped.')
  // A change's formula estimate (the pre-flight's, before calibration), to set against what the
  // run really took — whether or not pre-flight was shown.
  const estimate =
    mode === 'edit'
      ? estimateChange(t && t.lines > 0 ? t : { ...ROUGH_SIZE }, session.repo, priceModel(await getModelTable(), route.agent, route.model))
      : undefined
  await execute(session, route.agent, prompt, buildToolPrompt(context + extras, session.lastExchange, prompt), route.model, mode, signal, estimate)
  return true
}

const LAST_ANSWER_CHARS = 2000

/** What the tool gets: the shared context, the previous turn, then the request. Every tool run
 *  is fresh — the context file is the memory, so any tool can pick up where another left off. */
export function buildToolPrompt(context: string, last: Session['lastExchange'], request: string): string {
  if (!context && !last) return request
  const prev = last
    ? `## Previous request in this session\n\n${last.request}\n\n### Reply to it\n\n${
        last.answer.length > LAST_ANSWER_CHARS ? `${last.answer.slice(0, LAST_ANSWER_CHARS)}…` : last.answer
      }\n\n`
    : ''
  return `${context}${prev}## Request\n\n${request}`
}

/** After a change: the cheap model folds what just happened into Decisions / Current state.
 *  Best-effort — a failure leaves the file as it was (the Change log line is already in). */
async function refreshMemory(session: Session, request: string, answer: string, files: string[]): Promise<void> {
  const store = session.store
  if (!store) return
  try {
    const dir = store.projectDir
    const [decisions, state] = await Promise.all([readMemory(dir, 'decisions'), readMemory(dir, 'current-state')])
    const prompt = [
      `## Decisions (current)\n${decisions?.body || '(none yet)'}`,
      `## Current state (current)\n${state?.body || '(none yet)'}`,
      `## Recent activity\n${recentActivity(store.events).join('\n') || '(none)'}`,
      `## Change just made\n${request}\n\nFiles changed: ${files.join(', ') || '(none reported)'}\n\nThe agent's report:\n${answer.slice(0, 4000)}`,
      'Reply in the ===DECISIONS===/===STATE=== format described.'
    ].join('\n\n')
    const model = modelsFor(session).fast
    const reply = await runTextCall(session.agent, {
      system: CONTEXT_SUMMARY_SYSTEM_PROMPT,
      prompt,
      maxTokens: 1500,
      model,
      timeoutMs: 120_000,
      purpose: 'context'
    })
    const summary = parseSummary(reply.text)
    if (!summary) return
    const by = { author: 'model' as const, model: model ?? null, tool: session.agent, session: session.id }
    await writeMemory(dir, {
      name: 'decisions',
      title: 'Decisions',
      description: 'Durable choices and constraints, and why',
      type: 'decision',
      body: summary.decisions || '_None yet._',
      ...by
    })
    await writeMemory(dir, { name: 'current-state', title: 'Current state', description: 'Where the work stands now', type: 'state', body: summary.state, ...by })
  } catch {
    /* best-effort */
  }
}

/** The last requests of this session and what each changed, oldest first — for the refresh. */
export function recentActivity(events: readonly TranscriptEvent[], max = 15): string[] {
  const out: string[] = []
  const requests = new Map<number, string>()
  for (const e of events) {
    if (e.type === 'user') requests.set(e.turn, e.text)
    if (e.type === 'run_end' && e.ok) {
      const req = (requests.get(e.turn) ?? '').replace(/\s+/g, ' ').slice(0, 300)
      const files = e.files.length ? ` [${e.files.slice(0, 6).join(', ')}${e.files.length > 6 ? ', …' : ''}]` : ''
      out.push(`- ${e.ts.slice(0, 16).replace('T', ' ')} · ${e.files.length ? 'changed' : 'asked'} · ${req}${files} (${e.tool}/${e.model ?? 'default'})`)
    }
  }
  return out.slice(-max)
}


/** Takes a tool out of routing for the rest of the session, and says so in the header. */
async function blockTool(session: Session, agent: AgentId, blocked: Blocked): Promise<void> {
  const before = await accessOf(session, agent).catch((): Access => ({ usable: true, billing: 'unknown' }))
  session.access[agent] = Promise.resolve({ ...before, usable: false, blocked })
  setToolAccess(agent, { ...before, usable: false, blocked })
  const { label } = agentInfo(agent)
  info(
    yellow(
      blocked === 'limit'
        ? `! ${label} hit its usage limit — caspian won't send it more this session.`
        : `! ${label}'s plan doesn't cover this — caspian won't offer it again. Set "plans" in config.json if that's wrong.`
    )
  )
}

/** `git status --porcelain` lines — compared before/after to see what a run changed. */
function gitStatus(root: string): Set<string> | null {
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf-8', windowsHide: true })
  return r.status === 0 ? new Set(r.stdout.split('\n').filter(Boolean)) : null
}

async function execute(
  session: Session,
  agent: AgentId,
  request: string,
  toolPrompt: string,
  model: string | undefined,
  mode: 'ask' | 'edit',
  signal?: AbortSignal,
  /** A change's uncalibrated estimate — recorded against the actuals when the run succeeds. */
  estimate?: Estimate
): Promise<void> {
  const { label } = agentInfo(agent)
  const before = session.repo.isGit ? gitStatus(session.repo.root) : null
  const started = Date.now()
  const rawDir =
    session.allowShell && session.config.compactOutput !== false ? await ensureRawDir(session.repo.root).catch(() => undefined) : undefined

  // Esc / Ctrl+C (the request's `signal`, or SIGINT outside a session) stops the tool.
  const ac = new AbortController()
  const onSigint = (): void => ac.abort()
  process.on('SIGINT', onSigint)
  if (signal?.aborted) ac.abort()
  signal?.addEventListener('abort', onSigint)

  // A spinner until the tool's first output (or throughout, for tools that only answer at the end).
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let frame = 0
  let spinner: NodeJS.Timeout | null = process.stderr.isTTY
    ? setInterval(() => {
        const secs = Math.floor((Date.now() - started) / 1000)
        process.stderr.write(`\r${cyan(frames[frame++ % frames.length])} ${dim(`${label} working… ${secs}s · Esc to stop`)}\x1b[K`)
      }, 100)
    : null
  const stopSpinner = (): void => {
    if (!spinner) return
    clearInterval(spinner)
    spinner = null
    process.stderr.write('\r\x1b[K')
  }

  let atLineStart = true
  let streamedText = false
  const write = (text: string): void => {
    stopSpinner()
    process.stdout.write(text)
    atLineStart = text.endsWith('\n')
  }

  if (projectMcpFile({ agent, cwd: session.cwd, projectMcp: session.projectMcp })) {
    info(yellow("! Project MCP is on: starting the servers in this repo's .mcp.json."))
  }

  session.store?.startRun(agent)
  try {
    const result = await runAgent({
      agent,
      prompt: toolPrompt,
      model,
      cwd: session.cwd,
      mode,
      allowShell: session.allowShell,
      projectMcp: session.projectMcp,
      projectSettings: session.projectSettings,
      rawDir,
      signal: ac.signal,
      onRawLine: session.store && ((line) => session.store?.feed(line)),
      onText: (text) => {
        streamedText = true
        // No blank lines piling up after a tool line.
        const t = atLineStart ? text.replace(/^\n+/, '') : text
        if (t) write(t)
      },
      onTool: (name, detail) => write(`${atLineStart ? '' : '\n'}${dim(`  ⎿ ${name}${detail ? ` ${detail}` : ''}`)}\n`)
    })
    stopSpinner()
    // Tools that don't stream hand over the whole answer at the end.
    if (!streamedText) write(result.text.trim())
    if (!atLineStart) write('\n')

    const answer = result.text.trim()
    session.history.push(request)
    session.lastExchange = { request, answer }
    if (result.costUsd !== undefined) session.spentUsd += result.costUsd

    // git's view when there is one (root-relative, catches every tool); else what the tool reported.
    const after = before ? gitStatus(session.repo.root) : null
    const changed = new Set<string>()
    if (before && after) {
      for (const line of after) if (!before.has(line)) changed.add(line.slice(3))
    } else {
      for (const f of result.edited) changed.add(f)
    }
    const files = [...changed]
    session.turns.push({ request, answer, agent, model, files, at: new Date().toISOString() })

    // The project's memory: when files changed, the cheap model brings Decisions and Current
    // state up to date — in the background, so the reply isn't held up; the next request waits
    // for it. (What was asked and changed is in the transcript already.)
    if (files.length) {
      session.contextUpdate = refreshMemory(session, request, answer, files)
        .catch(() => undefined)
        .finally(() => (session.contextUpdate = undefined))
    }

    const seconds = Math.round((Date.now() - started) / 1000)
    recordCall(agent, model, result.usage)
    await session.store
      ?.endRun({
        mode,
        ok: true,
        durationMs: Date.now() - started,
        usage: result.usage,
        turns: result.turns,
        files,
        costUsd: result.costUsd,
        reportedModel: result.reportedModel,
        finalText: result.text
      })
      .catch(() => undefined)
    // Teaches the next pre-flight. Only real changes: a "change" that touched nothing was a
    // question in disguise and would drag the estimates down.
    if (estimate && files.length) {
      recordRun({
        agent,
        model,
        at: Date.now(),
        estimate: { turns: estimate.turns, inputTokens: estimate.inputTokens, outputTokens: estimate.outputTokens, seconds: estimate.seconds },
        actual: { seconds, turns: result.turns, inputTokens: result.usage?.inputTokens, outputTokens: result.usage?.outputTokens }
      })
    }

    const parts = [formatDuration(seconds)]
    if (result.usage) parts.push(`${formatTokens(result.usage.inputTokens)} in / ${formatTokens(result.usage.outputTokens)} out`)
    if (result.costUsd !== undefined) parts.push(`${formatUsd(result.costUsd)} billed`)
    // This request so far (triage + run), against the single-tool baseline.
    const table = await getModelTable()
    const baseline = baselineFor(session, table)
    // Billing known by now, so this run's calls land on the right side: plan usage or dollars.
    await accessOf(session, agent).catch(() => undefined)
    if (baseline) parts.push(...bothSidesText(sessionSavings(baseline, table, currentRequest()), baseline))
    parts.push(files.length ? `changed ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` +${files.length - 8} more` : ''}` : 'no files changed')
    info(`${green('✓')} ${dim(parts.join(' · '))}`)
  } catch (err) {
    stopSpinner()
    if (!atLineStart) process.stdout.write('\n')
    // Its plan doesn't cover this, or its limit is used up: not offered again this session.
    await session.store
      ?.endRun({
        mode,
        ok: false,
        durationMs: Date.now() - started,
        files: [],
        error: ac.signal.aborted ? 'stopped' : (err instanceof Error ? err.message : String(err)).slice(0, 500),
        finalText: ''
      })
      .catch(() => undefined)
    const blocked = ac.signal.aborted ? null : blockedBy(err instanceof Error ? err.message : String(err))
    if (blocked) await blockTool(session, agent, blocked)
    throw err
  } finally {
    process.off('SIGINT', onSigint)
    signal?.removeEventListener('abort', onSigint)
  }
}

// ---- OpenRouter and open-source models (the built-in agent) --------------------------------

/** OpenRouter's vendor prefixes → the model table's vendors. */
const OPENROUTER_VENDORS: Record<string, string> = { anthropic: 'anthropic', openai: 'openai', google: 'gemini', 'x-ai': 'xai' }

/** What an engine's model costs and how fast it is, for the pre-flight. Open source is free and
 *  — on most computers — slow next to a hosted model. */
function enginePriced(table: ModelTable, e: Engine): PricedModel {
  if (e.kind === 'open-source') {
    const m = OPEN_SOURCE_MODELS.find((x) => x.id === e.model)
    return {
      pricing: { inputPerM: 0, outputPerM: 0, tokensPerSec: 15 },
      capability: { contextWindow: m?.contextTokens ?? 16384, maxOutputTokens: 8000 },
      pricedAs: e.model
    }
  }
  const [vendor, ...rest] = e.model.split('/')
  const v = OPENROUTER_VENDORS[vendor] ?? vendor
  const model = rest.join('/')
  // OpenRouter writes some versions with a dot ("claude-fable-5.1") where the table has a dash.
  const dashed = model.replace(/\./g, '-')
  const exact = (section: Record<string, unknown> | undefined): string => (section?.[model] || !section?.[dashed] ? model : dashed)
  const pk = lookupKey(table.pricing[v], exact(table.pricing[v]))
  const ck = lookupKey(table.capability[v], exact(table.capability[v]))
  // A model added from OpenRouter: the price it listed when it was added.
  const added = (readModelAccess().addedModels ?? []).find((m) => m.id === e.model && m.kind === 'text')
  const addedPricing =
    added?.inputPerM !== undefined && added.outputPerM !== undefined
      ? { inputPerM: added.inputPerM, outputPerM: added.outputPerM, tokensPerSec: table.defaultPricing.tokensPerSec }
      : null
  return {
    pricing: (pk && table.pricing[v][pk]) || addedPricing || table.defaultPricing,
    capability: (ck && table.capability[v][ck]) || table.defaultCapability,
    pricedAs: pk
  }
}

/** The estimate for an OpenRouter run, from the prompt about to be sent. */
export async function hostedEstimate(session: Session, e: Engine, toolPrompt: string, mode: 'ask' | 'edit'): Promise<HostedEstimate & { defaultRates: boolean }> {
  const priced = enginePriced(await getModelTable(), e)
  const est = estimateHostedRun({
    fixedChars: fixedPromptChars(session.cwd, mode, session.allowShell),
    promptChars: toolPrompt.length,
    repoTokens: session.repo.totalTokens,
    contextWindowTokens: priced.capability.contextWindow,
    maxOutputTokens: priced.capability.maxOutputTokens,
    prices: priced.pricing
  })
  // A model added from OpenRouter is priced from its own listing, not the table's defaults.
  const added = (readModelAccess().addedModels ?? []).some((m) => m.id === e.model && m.inputPerM !== undefined && m.outputPerM !== undefined)
  return { ...est, defaultRates: !priced.pricedAs && !added }
}

export const hostedCostText = (est: HostedEstimate & { defaultRates: boolean }): string =>
  `${estimateRangeText(est.costUsd.low, est.costUsd.high)}${est.defaultRates ? ' (no price listed for this model; default rates)' : ''}`

/** One-line OK. Only Enter or yes goes ahead; -y and runs without a terminal count as the OK. */
async function confirmLine(session: Session, line: string, question: string): Promise<boolean> {
  if (session.yes || !interactive()) {
    info(dim(line))
    return true
  }
  const answer = await ask(`${line} ${question} ${dim('[Y/n]')} `)
  return answer !== null && /^\s*(y(es)?)?\s*$/i.test(answer)
}

/** The pre-flight for an OpenRouter run. Anything that can edit files waits for your OK, on one
 *  line when it will most likely cost under 1¢. A read-only question that cheap just runs. */
export async function hostedPreflight(session: Session, e: Engine, est: HostedEstimate & { defaultRates: boolean }, mode: 'ask' | 'edit'): Promise<boolean> {
  const tiny = est.costUsd.typical < TINY_USD && !est.defaultRates
  const line = `Estimated cost: ${hostedCostText(est)}${tiny && est.costUsd.high >= TINY_USD ? ', most likely under 1¢' : ''}.`
  if (mode === 'ask') {
    if (!tiny) return confirmLine(session, line, 'Run this question?')
    info(dim(line))
    return true
  }
  if (tiny) return confirmLine(session, line, session.allowShell ? 'Run? It may edit files and run commands.' : 'Run? It may edit files.')
  const tokens = (r: { low: number; high: number }): string => `~${formatTokens(r.low)} to ~${formatTokens(r.high)}`
  const rows = ['Tool', 'Model', 'Billing', 'Steps', 'Tokens in', 'Tokens out', 'Cost']
  const cells = [
    ENGINE_LABEL[e.kind],
    engineModelLabel(e),
    'your OpenRouter credit',
    `${est.steps.low} to ${est.steps.high}`,
    tokens(est.inputTokens),
    tokens(est.outputTokens),
    estimateRangeText(est.costUsd.low, est.costUsd.high)
  ]
  info(`\n${bold('Pre-flight')} ${dim('— may edit files · estimate for this request; more steps cost more')}`)
  if (est.defaultRates) info(yellow(`! No price is listed for ${engineModelLabel(e)}, so this uses default rates and may be well off.`))
  const columns = [{ value: 'go', title: 'This run (estimate)', cells }]
  if (session.yes || !interactive()) {
    for (const l of tableLines(rows, columns, 0, process.stdout.columns || 80, false)) info(l)
    return true
  }
  return (await selectTable('Run this change? /settings to turn off pre-flight', rows, columns, 0)) !== null
}

/** The pre-flight for an open-source model: a plain warning that has to be accepted (even with
 *  pre-flight off), since it runs on this computer: slower, and usually weaker at code changes
 *  than a hosted model. False = cancelled. */
async function enginePreflight(session: Session, e: Engine): Promise<boolean> {
  const table = await getModelTable()
  const priced = enginePriced(table, e)
  const est = estimateChange({ ...ROUGH_SIZE }, session.repo, priced)
  const rows = ['Tool', 'Model', 'Billing', 'Turns', 'Tokens in', 'Tokens out', 'Time', 'Cost']
  const cells = [
    ENGINE_LABEL[e.kind],
    engineModelLabel(e),
    'Free, on this computer',
    `~${est.turns}`,
    `~${formatTokens(est.inputTokens)}`,
    `~${formatTokens(est.outputTokens)}`,
    `~${formatDuration(est.seconds)} or more`,
    '$0'
  ]
  info(`\n${bold('Pre-flight')} ${dim('— may edit files · rough estimate for a typical small change')}`)
  info(yellow(`! ${engineModelLabel(e)} runs on this computer. Expect it to be slow — about ${formatDuration(est.seconds)} or more,`))
  info(yellow('  depending on your GPU — and usually weaker at code changes than Claude, GPT or Gemini. Check what it changes.'))
  const columns = [{ value: 'go', title: 'This run', cells }]
  if (session.yes || !interactive()) {
    for (const l of tableLines(rows, columns, 0, process.stdout.columns || 80, false)) info(l)
    return true
  }
  const choice = await selectTable('Run this change on this computer?', rows, columns, 0)
  return choice !== null
}

async function runEngineRequest(session: Session, e: Engine, request: string, toolPrompt: string, mode: 'ask' | 'edit', signal?: AbortSignal): Promise<boolean> {
  const problem = await engineProblem(e)
  if (problem) throw new Error(problem)
  info(`${green('→')} ${engineText(e)} ${dim(`(built-in agent${mode === 'ask' ? ', read-only' : ''})`)}`)
  const hosted = e.kind === 'caspian-pro' ? await hostedEstimate(session, e, toolPrompt, mode) : null
  if (hosted) {
    if (session.preflight && !(await hostedPreflight(session, e, hosted, mode))) return false
  } else if (mode === 'edit' && !(await enginePreflight(session, e))) return false
  if (session.dryRun) {
    info(`${dim(`Dry run — would run (${mode === 'ask' ? 'read-only' : session.allowShell ? 'edits + shell' : 'edits'})`)} ${bold(engineText(e))}${dim(':')}\n${request}`)
    return true
  }

  const label = engineText(e)
  const before = session.repo.isGit ? gitStatus(session.repo.root) : null
  const started = Date.now()
  const ac = new AbortController()
  const onSigint = (): void => ac.abort()
  process.on('SIGINT', onSigint)
  if (signal?.aborted) ac.abort()
  signal?.addEventListener('abort', onSigint)

  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let frame = 0
  let spinner: NodeJS.Timeout | null = process.stderr.isTTY
    ? setInterval(() => {
        const secs = Math.floor((Date.now() - started) / 1000)
        process.stderr.write(`\r${cyan(frames[frame++ % frames.length])} ${dim(`${label} working… ${secs}s · Esc to stop`)}\x1b[K`)
      }, 100)
    : null
  const stopSpinner = (): void => {
    if (!spinner) return
    clearInterval(spinner)
    spinner = null
    process.stderr.write('\r\x1b[K')
  }
  let atLineStart = true
  const write = (text: string): void => {
    stopSpinner()
    process.stdout.write(text)
    atLineStart = text.endsWith('\n')
  }

  const bill = newBill()
  try {
    const result = await runBuiltinAgent({
      bill,
      engine: e,
      prompt: toolPrompt,
      cwd: session.cwd,
      mode,
      allowShell: session.allowShell,
      signal: ac.signal,
      onText: (text) => {
        const t = atLineStart ? text.replace(/^\n+/, '') : text
        if (t) write(t)
      },
      onTool: (name, detail) => write(`${atLineStart ? '' : '\n'}${dim(`  ⎿ ${name}${detail ? ` ${detail}` : ''}`)}\n`)
    })
    stopSpinner()
    if (!atLineStart) write('\n')

    const answer = result.text.trim()
    session.history.push(request)
    session.lastExchange = { request, answer }
    const after = before ? gitStatus(session.repo.root) : null
    const changed = new Set<string>()
    if (before && after) {
      for (const line of after) if (!before.has(line)) changed.add(line.slice(3))
    } else {
      for (const f of result.edited) changed.add(f)
    }
    const files = [...changed]
    session.turns.push({ request, answer, agent: session.agent, model: e.model, engine: ENGINE_LABEL[e.kind], files, at: new Date().toISOString() })
    if (files.length) {
      session.contextUpdate = refreshMemory(session, request, answer, files)
        .catch(() => undefined)
        .finally(() => (session.contextUpdate = undefined))
    }
    const parts = [formatDuration(Math.round((Date.now() - started) / 1000)), `${result.turns} step${result.turns === 1 ? '' : 's'}`]
    if (result.usage) parts.push(`${formatTokens(result.usage.inputTokens)} in / ${formatTokens(result.usage.outputTokens)} out`)
    parts.push(files.length ? `changed ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` +${files.length - 8} more` : ''}` : 'no files changed')
    info(`${green('✓')} ${dim(parts.join(' · '))}`)
    if (hosted) {
      const charged = result.usage?.costUsd
      if (charged !== undefined) session.spentUsd += charged
      info(dim(`  ${charged !== undefined ? `OpenRouter charged ${chargedText(charged)}` : 'OpenRouter did not report a cost'} · estimate was ${hostedCostText(hosted)}`))
    }
    return true
  } catch (err) {
    stopSpinner()
    if (!atLineStart) process.stdout.write('\n')
    const note = hosted && stoppedText(bill)
    if (note) {
      session.spentUsd += bill.usd
      info(yellow(note))
    }
    throw ac.signal.aborted ? new Error('Stopped.') : err
  } finally {
    process.off('SIGINT', onSigint)
    signal?.removeEventListener('abort', onSigint)
  }
}
