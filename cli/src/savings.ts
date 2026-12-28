import { readJsonFileSync } from './jsonFile.js'
import path from 'path'
import { AGENTS, agentInfo, modelName, type AgentId, type Billing } from './agents.js'
import { CASPIAN_HOME, writeJson, type Config } from './config.js'
import { priceModel, type ModelTable } from './estimate.js'
import { modelForTier } from './routing.js'
import { formatTokens, formatUsd } from './ui.js'

/**
 * What caspian saved: every model call it makes (triage, the run itself, context refreshes,
 * /refine, /feedback) is priced at API list prices twice — on the model that ran, and on the
 * baseline, the model you'd otherwise leave a single tool on (your default tool's capable model,
 * or `baseline` in config.json). Saved = baseline − actual, summed.
 *
 * - Money only where money is spent: calls on an API key show dollars; calls on a subscription
 *   (or a tool whose billing caspian can't tell) show plan usage instead — baseline-model tokens
 *   saved and the percentage — since a plan has no per-request charge.
 * - The same token counts are priced on both sides, so it's an approximation: another model
 *   might have used more or fewer.
 * - A request sent again right after (same text, typically on a stronger model) means the first
 *   try didn't do it: its calls still count as spent, but earn no baseline — the baseline
 *   would have needed only one run.
 * - Calls whose tool reports no tokens, or whose model the table can't price, are left out of
 *   both sides and counted, so the total never rests on default rates.
 *
 * This session's calls live in memory; the all-time totals in ~/.caspian/savings.json.
 */

/** How a call is paid: per token ("api"), or out of a plan (a subscription, or can't tell). */
export type Paid = 'api' | 'plan'

export interface Call {
  agent: AgentId
  model?: string
  inputTokens: number
  outputTokens: number
  /** The request it belongs to (0: none — e.g. /feedback). */
  request: number
}

export interface Savings {
  actualUsd: number
  baselineUsd: number
  /** What was saved, as tokens of the baseline model: per call, its tokens × the share of the
   *  baseline's price that wasn't spent. Negative when a pricier model ran. */
  savedTokens: number
  /** Calls left out: no token counts, or a model the table can't price. */
  unpriced: number
}

export interface Baseline {
  agent: AgentId
  model: string
}

const savingsPath = (): string => path.join(CASPIAN_HOME, 'savings.json')

const calls: Call[] = []
/** Requests whose calls earn no baseline (sent again right after). */
const redone = new Set<number>()
let requestNo = 0
let lastRequest: { no: number; text: string } | null = null
/** Calls not yet added to the all-time file. */
let unsaved: Call[] = []
/** How each tool pays, as access detection finds it (copilot.ts's accessOf). */
const billingOf = new Map<AgentId, Billing>()

/** Starts a request; its calls (until the next one) are counted against it. */
export function startRequest(text: string): number {
  const t = text.trim().replace(/\s+/g, ' ').toLowerCase()
  requestNo++
  if (lastRequest && lastRequest.text === t) redone.add(lastRequest.no)
  lastRequest = { no: requestNo, text: t }
  return requestNo
}

/** The request being counted now. */
export const currentRequest = (): number => requestNo

/** What access detection found: only "api" puts a tool's calls on the money side. */
export function setBilling(agent: AgentId, billing: Billing): void {
  billingOf.set(agent, billing)
}

/** A finished model call. Calls outside a request (/feedback) count too. */
export function recordCall(agent: AgentId, model: string | undefined, usage: { inputTokens: number; outputTokens: number } | undefined, request = requestNo): void {
  const call: Call = {
    agent,
    model,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    request
  }
  calls.push(call)
  unsaved.push(call)
}

/** The model a single tool would otherwise run: `baseline` in config.json (a model id), else
 *  the default tool's capable model. Null when neither can be priced. */
export function baselineOf(config: Config, defaultAgent: AgentId, table: ModelTable): Baseline | null {
  const wanted = config.baseline?.trim()
  if (wanted) {
    const owner = AGENTS.find((a) => a.knownModels.includes(wanted) || Object.values(config.models?.[a.id] ?? {}).includes(wanted)) ?? agentInfo(defaultAgent)
    return priceModel(table, owner.id, wanted).pricedAs ? { agent: owner.id, model: wanted } : null
  }
  const model = modelForTier(config, defaultAgent, 'capable')
  return model && priceModel(table, defaultAgent, model).pricedAs ? { agent: defaultAgent, model } : null
}

const costOf = (table: ModelTable, agent: AgentId, model: string | undefined, c: Pick<Call, 'inputTokens' | 'outputTokens'>): number | null => {
  const m = priceModel(table, agent, model)
  if (!m.pricedAs) return null
  return (c.inputTokens * m.pricing.inputPerM + c.outputTokens * m.pricing.outputPerM) / 1_000_000
}

const empty = (): Savings => ({ actualUsd: 0, baselineUsd: 0, savedTokens: 0, unpriced: 0 })

/** Pure: `list` priced against `baseline`. Exported for tests. */
export function savingsOf(list: readonly Call[], baseline: Baseline, table: ModelTable, redoneRequests: ReadonlySet<number> = new Set()): Savings {
  const s = empty()
  for (const c of list) {
    const actual = c.inputTokens || c.outputTokens ? costOf(table, c.agent, c.model, c) : null
    if (actual === null) {
      s.unpriced++
      continue
    }
    s.actualUsd += actual
    const base = redoneRequests.has(c.request) ? 0 : (costOf(table, baseline.agent, baseline.model, c) ?? 0)
    s.baselineUsd += base
    const tokens = c.inputTokens + c.outputTokens
    // A redone request earns nothing and costs its whole token count in baseline terms.
    s.savedTokens += base > 0 ? tokens * (1 - actual / base) : -tokens
  }
  return s
}

/** Which side a call is on — decided when totals are made, not when it was recorded, since the
 *  first triage call can land before the tool's billing is known. */
const paidOf = (c: Call): Paid => (billingOf.get(c.agent) === 'api' ? 'api' : 'plan')

/** This session's calls (or one request's), on the money side and the plan side. */
export function sessionSavings(baseline: Baseline, table: ModelTable, request?: number): Record<Paid, Savings> {
  const mine = request === undefined ? calls : calls.filter((c) => c.request === request)
  return {
    api: savingsOf(mine.filter((c) => paidOf(c) === 'api'), baseline, table, redone),
    plan: savingsOf(mine.filter((c) => paidOf(c) === 'plan'), baseline, table, redone)
  }
}

export interface CallTotal {
  agent: AgentId
  model: string
  paid: Paid
  calls: number
  inputTokens: number
  outputTokens: number
}

/** This session's calls summed per tool, model and billing — counts and tokens only. */
export function callTotals(): CallTotal[] {
  const out = new Map<string, CallTotal>()
  for (const c of calls) {
    const paid = paidOf(c)
    const model = c.model ?? 'default'
    const key = `${c.agent}\0${model}\0${paid}`
    const t = out.get(key) ?? { agent: c.agent, model, paid, calls: 0, inputTokens: 0, outputTokens: 0 }
    t.calls++
    t.inputTokens += c.inputTokens
    t.outputTokens += c.outputTokens
    out.set(key, t)
  }
  return [...out.values()]
}

/** Requests sent again right after (the first try didn't do it). */
export const redoneCount = (): number => redone.size

export interface SavingsFile {
  api: Omit<Savings, 'unpriced'>
  plan: Omit<Savings, 'unpriced'>
  /** ISO date of the first run counted. */
  since: string
}

export function allTimeSavings(): SavingsFile | null {
  const f = readJsonFileSync<SavingsFile>(savingsPath())
  return f && typeof f.api?.actualUsd === 'number' && typeof f.plan?.actualUsd === 'number' ? f : null
}

/** Adds this session's calls since the last flush to the all-time totals. A request redone
 *  after the flush keeps its baseline there — the next session can't see it anyway. */
export async function flushSavings(baseline: Baseline | null, table: ModelTable): Promise<void> {
  if (!baseline || !unsaved.length) return
  const add = (paid: Paid, before: Omit<Savings, 'unpriced'> | undefined): Omit<Savings, 'unpriced'> => {
    const s = savingsOf(unsaved.filter((c) => paidOf(c) === paid), baseline, table, redone)
    return {
      actualUsd: (before?.actualUsd ?? 0) + s.actualUsd,
      baselineUsd: (before?.baselineUsd ?? 0) + s.baselineUsd,
      savedTokens: (before?.savedTokens ?? 0) + s.savedTokens
    }
  }
  const before = allTimeSavings()
  const next: SavingsFile = { api: add('api', before?.api), plan: add('plan', before?.plan), since: before?.since ?? new Date().toISOString().slice(0, 10) }
  unsaved = []
  await writeJson(savingsPath(), next).catch(() => undefined)
}

const percent = (s: Pick<Savings, 'actualUsd' | 'baselineUsd'>): number =>
  s.baselineUsd > 0 ? Math.round((Math.abs(s.baselineUsd - s.actualUsd) / s.baselineUsd) * 100) : 0

/** Money side: "~$0.42 less than Opus 5.5 (58%)", or "~$0.10 more than …" when a pricier
 *  model ran. Without a baseline: just "~$0.42 less (58%)". */
export function savingsText(s: Pick<Savings, 'actualUsd' | 'baselineUsd'>, baseline?: Baseline): string {
  const saved = s.baselineUsd - s.actualUsd
  const than = baseline ? ` than ${modelName(baseline.model)}` : ''
  if (Math.abs(saved) < 0.005) return baseline ? `about the same as ${modelName(baseline.model)}` : 'about the same'
  const pct = percent(s)
  return `~${formatUsd(Math.abs(saved))} ${saved > 0 ? 'less' : 'more'}${than}${pct ? ` (${pct}%)` : ''}`
}

/** Plan side, no money: "~19K Opus 5.5 tokens saved (80%)", or "~2K … tokens more (12%)". */
export function planSavingsText(s: Pick<Savings, 'actualUsd' | 'baselineUsd' | 'savedTokens'>, baseline: Baseline): string {
  const name = modelName(baseline.model)
  const tokens = Math.round(s.savedTokens)
  if (Math.abs(tokens) < 1) return `about the same plan usage as ${name}`
  const pct = percent(s)
  return `~${formatTokens(Math.abs(tokens))} ${name} tokens ${tokens > 0 ? 'saved' : 'more'}${pct ? ` (${pct}%)` : ''}`
}

/** Both sides that have anything, for a one-line summary. */
export function bothSidesText(s: Record<Paid, Pick<Savings, 'actualUsd' | 'baselineUsd' | 'savedTokens'>>, baseline: Baseline): string[] {
  const out: string[] = []
  if (s.plan.actualUsd > 0) out.push(planSavingsText(s.plan, baseline))
  if (s.api.actualUsd > 0) out.push(savingsText(s.api, baseline))
  return out
}

/** For tests. */
export function resetSavings(): void {
  calls.length = 0
  unsaved = []
  redone.clear()
  billingOf.clear()
  requestNo = 0
  lastRequest = null
}
