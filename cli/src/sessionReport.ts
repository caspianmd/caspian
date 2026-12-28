import { agentInfo, modelName, type AgentId } from './agents.js'
import { callTotals, redoneCount, type Baseline, type CallTotal, type Paid, type Savings } from './savings.js'
import type { Tier } from './triage.js'
import { bold, dim, formatDuration, formatTokens, formatUsd } from './ui.js'

/**
 * The session report: a table shown when an interactive session ends — how many requests, how
 * they ended, which tier / tool / model ran them, tokens, and what that saved. It is built from
 * in-memory counters and never leaves this computer.
 */

/** Breaks `text` at spaces so no line is longer than `width` (a single longer word stays whole). */
export function wordWrap(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line)
      line = word
    } else line = line ? `${line} ${word}` : word
  }
  if (line) lines.push(line)
  return lines
}

export type Outcome = 'completed' | 'cancelled' | 'stopped' | 'failed'

const outcomes: Record<Outcome, number> = { completed: 0, cancelled: 0, stopped: 0, failed: 0 }
const tiers: Record<Tier | 'none', number> = { fast: 0, balanced: 0, capable: 0, none: 0 }
const startedAt = Date.now()

/** How a request ended (feedback emails don't count). */
export function recordOutcome(o: Outcome): void {
  outcomes[o]++
}

/** Requests this session that ran to the end. */
export const completedRequests = (): number => outcomes.completed

/** The tier a request was routed by; null: no triage (autopilot off, pinned, or it failed). */
export function recordTier(tier: Tier | null): void {
  tiers[tier ?? 'none']++
}

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places

export interface Report {
  durationSec: number
  requests: Record<Outcome, number> & { redone: number }
  tiers: Record<Tier | 'none', number>
  calls: { tool: AgentId; model: string; paid: Paid; calls: number; inputTokens: number; outputTokens: number }[]
  savings: {
    baseline: string
    api: { actualUsd: number; baselineUsd: number }
    plan: { actualUsd: number; baselineUsd: number; savedTokens: number }
    unpriced: number
  } | null
}

export interface ReportInput {
  savings: { baseline: Baseline; totals: Record<Paid, Savings> } | null
  /** For tests; the session's own counters otherwise. */
  counters?: { outcomes: Record<Outcome, number>; tiers: Record<Tier | 'none', number>; redone: number; calls: CallTotal[]; durationSec: number }
}

export function buildReport(input: ReportInput): Report {
  const c = input.counters ?? { outcomes, tiers, redone: redoneCount(), calls: callTotals(), durationSec: Math.round((Date.now() - startedAt) / 1000) }
  const s = input.savings
  return {
    durationSec: c.durationSec,
    requests: { ...c.outcomes, redone: c.redone },
    tiers: { ...c.tiers },
    calls: c.calls.map((t) => ({ tool: t.agent, model: t.model, paid: t.paid, calls: t.calls, inputTokens: t.inputTokens, outputTokens: t.outputTokens })),
    savings: s && {
      baseline: s.baseline.model,
      api: { actualUsd: round(s.totals.api.actualUsd, 6), baselineUsd: round(s.totals.api.baselineUsd, 6) },
      plan: { actualUsd: round(s.totals.plan.actualUsd, 6), baselineUsd: round(s.totals.plan.baselineUsd, 6), savedTokens: Math.round(s.totals.plan.savedTokens) },
      unpriced: s.totals.api.unpriced + s.totals.plan.unpriced
    }
  }
}

export const requestTotal = (r: Report): number => r.requests.completed + r.requests.cancelled + r.requests.stopped + r.requests.failed

/** Label/value rows in a box, borders dim — the same look as the pre-flight table. */
function boxLines(rows: [string, string][]): string[] {
  const lw = Math.max(...rows.map(([l]) => l.length))
  const vw = Math.max(...rows.map(([, v]) => v.length))
  const line = (l: string, m: string, r: string): string => dim(`${l}${'─'.repeat(lw + 2)}${m}${'─'.repeat(vw + 2)}${r}`)
  const bar = dim('│')
  return [
    line('┌', '┬', '┐'),
    ...rows.map(([l, v]) => `${bar} ${dim(l.padEnd(lw))} ${bar} ${v.padEnd(vw)} ${bar}`),
    line('└', '┴', '┘')
  ]
}

/** The report as shown at exit, as a table. */
export function reportLines(r: Report): string[] {
  const q = r.requests
  const ended = [`${q.completed} done`, q.stopped && `${q.stopped} stopped`, q.cancelled && `${q.cancelled} cancelled`, q.failed && `${q.failed} failed`, q.redone && `${q.redone} sent again`]
  const rows: [string, string][] = [
    ['Requests', ended.filter(Boolean).join(' · ')],
    ['Time', formatDuration(r.durationSec)]
  ]
  const routed = (['fast', 'balanced', 'capable', 'none'] as const).filter((t) => r.tiers[t]).map((t) => `${t === 'none' ? 'no triage' : t} ${r.tiers[t]}`)
  if (routed.length) rows.push(['Routing', routed.join(' · ')])
  for (const c of r.calls) {
    rows.push([`${agentInfo(c.tool).label} · ${modelName(c.model)}`, `${c.calls} call${c.calls === 1 ? '' : 's'} · ${formatTokens(c.inputTokens + c.outputTokens)} tokens`])
  }
  const s = r.savings
  if (s) {
    const parts: string[] = []
    if (s.plan.actualUsd > 0) {
      const t = s.plan.savedTokens
      parts.push(`~${formatTokens(Math.abs(t))} ${modelName(s.baseline)} tokens ${t >= 0 ? 'saved' : 'more'}`)
    }
    if (s.api.actualUsd > 0) {
      const d = s.api.baselineUsd - s.api.actualUsd
      parts.push(`~${formatUsd(Math.abs(d))} ${d >= 0 ? 'less' : 'more'} than ${modelName(s.baseline)}`)
    }
    if (parts.length) rows.push(['Savings', parts.join(' · ')])
  }
  return [bold('Session report'), ...boxLines(rows)]
}
