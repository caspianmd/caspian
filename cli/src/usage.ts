import { readJsonFileSync } from './jsonFile.js'
import { statSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { AgentId } from './agents.js'
import { CASPIAN_HOME, writeJson } from './config.js'

/**
 * What each tool has used, and how close it is to its plan's limits — the header's usage bars,
 * and what routing checks before sending a tool more work (`headroom`).
 * Fed by every tool call caspian makes (requests, triage, context refreshes), from whatever
 * the tool itself reports:
 *
 * - limits: Claude Code reports its plan windows (5-hour and 7-day: % used, reset time) in its
 *   stream output. Codex doesn't print them headless, but writes them to its session file
 *   (`codexSessionLimits`), read after each run. The others report none.
 * - tokens: input + output tokens per call, totalled per day.
 * - rates: how many of caspian's tokens one percent of each window holds, learned from how far
 *   the window moved between readings — so a task's estimate can be checked against what's left.
 *
 * Kept in ~/.caspian/usage.json so the bars show the last known state as soon as a session opens.
 * The desktop app reads and writes the same file for its own calls on these tools
 * (src/main/canvas/planLimits.ts), so each sees what the other learned — keep the shape in step.
 */

export interface LimitWindow {
  /** "5h", "week", … */
  name: string
  /** 0–1. */
  used: number
  /** Unix seconds; when the window starts over. */
  resetsAt?: number
}

export interface AgentUsage {
  limits?: { windows: LimitWindow[]; at: number }
  /** Tokens per local day, "YYYY-MM-DD" → total. Only the last few days are kept. */
  tokensByDay?: Record<string, number>
  /** Per window name: tokens per 1% of it, and the reading it's being measured from. */
  rates?: Record<string, WindowRate>
}

export interface WindowRate {
  /** Tokens caspian's calls used per 1% of the window; unset until it has moved enough. */
  perPct?: number
  /** The reading measured from: its `used` and reset time, and caspian's tokens since. */
  fromUsed: number
  resetsAt?: number
  tokens: number
}

type UsageFile = Partial<Record<AgentId, AgentUsage>>

const usagePath = (): string => path.join(CASPIAN_HOME, 'usage.json')
const KEEP_DAYS = 8

let state: UsageFile | null = null
/** The file's mtime when last read or written: the desktop app writes it too
 *  (src/main/canvas/planLimits.ts), so a change on disk is read again. */
let seenMtime = 0
/** Writes queued and not yet done — the in-memory state is ahead of the file meanwhile. */
let pending = 0
const listeners = new Set<() => void>()

const mtimeOf = (): number => {
  try {
    return statSync(usagePath()).mtimeMs
  } catch {
    return 0
  }
}

function readState(): UsageFile {
  seenMtime = mtimeOf()
  return readJsonFileSync<UsageFile>(usagePath()) ?? {}
}

function load(): UsageFile {
  if (!state || (!pending && mtimeOf() !== seenMtime)) state = readState()
  return state
}

/** Called whenever new usage lands; returns an unsubscribe function. */
export function onUsageChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function usageOf(agent: AgentId): AgentUsage {
  return load()[agent] ?? {}
}

export const today = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

let saving: Promise<void> = Promise.resolve()

/** Applies `change` now, and writes it — queued, so two quick updates can't interleave. If the
 *  desktop app wrote the file meanwhile, the change goes on top of what it wrote, not over it. */
function update(change: (s: UsageFile) => void): void {
  change(load())
  pending++
  saving = saving
    .then(async () => {
      if (mtimeOf() !== seenMtime) {
        state = readState()
        change(state)
      }
      await writeJson(usagePath(), state)
      seenMtime = mtimeOf()
    })
    .catch(() => undefined)
    .finally(() => pending--)
  for (const fn of listeners) fn()
}

export function recordLimits(agent: AgentId, windows: LimitWindow[]): void {
  if (!windows.length) return
  update((s) => {
    s[agent] = { ...s[agent], limits: { windows, at: Date.now() }, rates: learnRates(s[agent]?.rates ?? {}, windows) }
  })
}

export function recordTokens(agent: AgentId, tokens: number): void {
  if (!(tokens > 0)) return
  update((s) => {
    const byDay = { ...(s[agent]?.tokensByDay ?? {}) }
    const key = today()
    byDay[key] = (byDay[key] ?? 0) + Math.round(tokens)
    for (const day of Object.keys(byDay).sort().slice(0, -KEEP_DAYS)) delete byDay[day]
    const rates = Object.fromEntries(Object.entries(s[agent]?.rates ?? {}).map(([k, r]) => [k, { ...r, tokens: r.tokens + Math.round(tokens) }]))
    s[agent] = { ...s[agent], tokensByDay: byDay, rates }
  })
}

/** A window has to move this much (0.02 = 2 points) before its rate is measured — less is
 *  mostly rounding. */
const RATE_MIN_MOVE = 0.02
/** Codex's reset time drifts by a few seconds between readings of the same window. */
const RESET_SLACK_S = 300

/**
 * A new reading against each window's last: once it has moved RATE_MIN_MOVE, the tokens
 * caspian used meanwhile per point moved is blended into its rate, and measuring starts again.
 * Use outside caspian moves a window too, which only makes the rate smaller — so the fit check
 * errs towards "won't fit". A reset (or a reading with no caspian tokens behind it) starts over.
 */
export function learnRates(rates: Record<string, WindowRate>, windows: LimitWindow[]): Record<string, WindowRate> {
  const out = { ...rates }
  for (const w of windows) {
    const r = rates[w.name]
    const fresh: WindowRate = { perPct: r?.perPct, fromUsed: w.used, resetsAt: w.resetsAt, tokens: 0 }
    const reset = !r || w.used < r.fromUsed || (w.resetsAt !== undefined && r.resetsAt !== undefined && Math.abs(w.resetsAt - r.resetsAt) > RESET_SLACK_S)
    if (reset) {
      out[w.name] = fresh
      continue
    }
    const moved = w.used - r.fromUsed
    if (moved < RATE_MIN_MOVE) continue
    if (r.tokens > 0) {
      const sample = r.tokens / (moved * 100)
      fresh.perPct = Math.round(r.perPct ? (r.perPct + sample) / 2 : sample)
    }
    out[w.name] = fresh
  }
  return out
}

/** Lets a pending write finish before the process exits. */
export function flushUsage(): Promise<void> {
  return saving
}

/** For tests: forget the in-memory copy (the next read loads the file again). */
export function resetUsageCache(): void {
  state = null
}

// ---- Reading what the tools report ---------------------------------------------------------

const CLAUDE_WINDOW_NAMES: Record<string, string> = { five_hour: '5h', seven_day: 'week', seven_day_opus: 'week (Opus)' }

/** Claude Code's `rate_limit_event` (stream-json): `rate_limit_info.unifiedWindows`. */
export function claudeLimits(info: unknown): LimitWindow[] {
  const windows = (info as { unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }> } | null)?.unifiedWindows
  if (!windows || typeof windows !== 'object') return []
  return Object.entries(windows)
    .filter(([, w]) => typeof w?.utilization === 'number')
    .map(([key, w]) => ({ name: CLAUDE_WINDOW_NAMES[key] ?? key.replace(/_/g, ' '), used: w.utilization!, resetsAt: w.resetsAt }))
}

/** Codex reports `rate_limits: { primary, secondary }` (used_percent, window_minutes, resets_at
 *  or resets_in_seconds) somewhere in its JSON events — found wherever it sits. */
export function codexLimits(event: unknown, now = Date.now()): LimitWindow[] {
  const found = findKey(event, 'rate_limits', 6) as Record<string, unknown> | undefined
  if (!found || typeof found !== 'object') return []
  const out: LimitWindow[] = []
  for (const slot of ['primary', 'secondary']) {
    const w = found[slot] as { used_percent?: number; window_minutes?: number; resets_at?: number; resets_in_seconds?: number } | undefined
    if (!w || typeof w.used_percent !== 'number') continue
    const minutes = w.window_minutes ?? 0
    const name = minutes >= 60 * 24 * 6 ? 'week' : minutes >= 60 ? `${Math.round(minutes / 60)}h` : slot
    const resetsAt = w.resets_at ?? (typeof w.resets_in_seconds === 'number' ? Math.round(now / 1000 + w.resets_in_seconds) : undefined)
    out.push({ name, used: w.used_percent / 100, resetsAt })
  }
  return out
}

/** Headless `codex exec` leaves its limit windows out of `--json`, but writes them to its session
 *  file, `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl` (local date, and the run
 *  may have started the day before): the last `rate_limits` there. Empty when it isn't found. */
export async function codexSessionLimits(threadId: string, now = new Date()): Promise<LimitWindow[]> {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')
  for (const d of [now, new Date(now.getTime() - 86_400_000)]) {
    const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    const name = (await fs.readdir(dir).catch((): string[] => [])).find((f) => f.endsWith(`${threadId}.jsonl`))
    if (!name) continue
    const lines = (await fs.readFile(path.join(dir, name), 'utf-8').catch(() => '')).split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limits":{')) continue
      try {
        const windows = codexLimits(JSON.parse(lines[i]), now.getTime())
        if (windows.length) return windows
      } catch {
        /* a half-written line */
      }
    }
    return []
  }
  return []
}

function findKey(value: unknown, key: string, depth: number): unknown {
  if (!value || typeof value !== 'object' || depth < 0) return undefined
  const obj = value as Record<string, unknown>
  if (key in obj) return obj[key]
  for (const v of Object.values(obj)) {
    const hit = findKey(v, key, depth - 1)
    if (hit !== undefined) return hit
  }
  return undefined
}

/** Token totals from the usage objects tools print (Claude Code, Codex, Gemini, Grok shapes). */
export function tokensFrom(usage: unknown): number {
  const u = usage as Record<string, number> | null
  if (!u || typeof u !== 'object') return 0
  const n = (k: string): number => (typeof u[k] === 'number' ? u[k] : 0)
  return (
    n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens') + n('output_tokens') + // Claude, Codex, Grok
    n('promptTokenCount') + n('candidatesTokenCount') + // Gemini
    n('prompt') + n('candidates') // Gemini CLI stats
  )
}

// ---- Showing it ------------------------------------------------------------------------------

export const BAR_WIDTH = 12

/** The window that's closest to running out (an expired window counts as reset to 0). */
export function tightest(windows: LimitWindow[], nowSec = Date.now() / 1000): LimitWindow | undefined {
  const live = windows.map((w) => (w.resetsAt && w.resetsAt < nowSec ? { ...w, used: 0 } : w))
  return live.sort((a, b) => b.used - a.used)[0]
}

/** A window this full counts as used up: routing skips the tool, pre-flight warns. */
export const NEARLY_OUT = 0.95

export interface Headroom {
  ok: boolean
  /** Why not: "week 97% used", "needs ~12% of 5h, 8% left". */
  why?: string
}

/** Whether a tool has room for `needTokens` more (0 = just "isn't nearly out"), from its last
 *  limit reading and learned rates. No reading → ok: there's nothing to go on, and a run that
 *  hits the limit still takes the tool out (copilot.ts). */
export function headroom(u: AgentUsage, needTokens = 0, now = new Date()): Headroom {
  const nowSec = now.getTime() / 1000
  const live = (u.limits?.windows ?? []).map((w) => (w.resetsAt && w.resetsAt < nowSec ? { ...w, used: 0 } : w))
  for (const w of [...live].sort((a, b) => b.used - a.used)) {
    if (w.used >= NEARLY_OUT) return { ok: false, why: `${w.name} ${Math.round(w.used * 100)}% used` }
    const perPct = u.rates?.[w.name]?.perPct
    if (!needTokens || !perPct) continue
    const needPct = needTokens / perPct
    const leftPct = (1 - w.used) * 100
    if (needPct > leftPct) return { ok: false, why: `needs ~${Math.ceil(needPct)}% of ${w.name}, ${Math.round(leftPct)}% left` }
  }
  return { ok: true }
}

/** The used and unused parts of a thin bar for 0–1: ["━━━━━━━━", "────"]. */
export function barParts(fraction: number, width = BAR_WIDTH): [string, string] {
  const filled = Math.max(0, Math.min(width, Math.round(fraction * width)))
  return ['━'.repeat(filled), '─'.repeat(width - filled)]
}

/** "━━━━━━━━────" for 0–1. */
export function bar(fraction: number, width = BAR_WIDTH): string {
  return barParts(fraction, width).join('')
}

export function formatReset(resetsAt: number, now = new Date()): string {
  const d = new Date(resetsAt * 1000)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (today(d) === today(now)) return hm
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hm}`
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

export interface UsageLine {
  /** 0–1 for the bar, or null when the tool reports no limits. */
  fraction: number | null
  /** "week 96% · 5h 40% · resets Tue 18:00 · as of 25m ago · 1.2M tokens via caspian today" */
  text: string
}

/** Limits read longer ago than this get "as of …": the plan is shared with the user's own
 *  sessions of the tool, which caspian doesn't see, so the figure only refreshes on its calls. */
const STALE_MS = 5 * 60_000

function age(ms: number): string {
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `${mins}m`
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h`
  return `${Math.round(mins / 1440)}d`
}

/** What one tool's bar shows. */
export function usageLine(u: AgentUsage, now = new Date(), noLimits = 'no limit data yet'): UsageLine {
  const nowSec = now.getTime() / 1000
  const tokensToday = u.tokensByDay?.[today(now)] ?? 0
  // Only what caspian's own calls used (cache reads included) — not the account's total.
  const tokens = tokensToday ? `${formatTokens(tokensToday)} tokens via caspian today` : ''
  const windows = u.limits?.windows ?? []
  const top = tightest(windows, nowSec)
  if (!top) return { fraction: null, text: [u.limits ? '' : noLimits, tokens].filter(Boolean).join(' · ') }
  const parts = windows
    .map((w) => (w.resetsAt && w.resetsAt < nowSec ? { ...w, used: 0 } : w))
    .sort((a, b) => b.used - a.used)
    .map((w) => `${w.name} ${Math.round(w.used * 100)}%`)
  if (top.resetsAt && top.used > 0) parts.push(`resets ${formatReset(top.resetsAt, now)}`)
  const readAt = u.limits?.at ?? 0
  if (readAt && now.getTime() - readAt > STALE_MS) parts.push(`as of ${age(now.getTime() - readAt)} ago`)
  if (tokens) parts.push(tokens)
  return { fraction: top.used, text: parts.join(' · ') }
}
