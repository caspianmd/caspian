import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { LOCAL_AGENTS, type LocalAgentId, type LocalToolUsage } from '../../../shared/ipc'

/**
 * How close each local AI tool is to its plan's limits, and whether it has room for a call —
 * so a tool that's nearly out is skipped for one that isn't (appSettings.ts
 * `resolveModelConfig`), and the confirm cards show a Plan limit row.
 *
 * Shared with the caspian CLI: the same file, `~/.caspian/usage.json` (CASPIAN_HOME when set),
 * in the same shape as `cli/src/usage.ts` — keep the two in step. Whatever either one learns
 * about a plan (a reading, the tokens behind it) the other sees on its next check. The file is
 * read fresh each time, and written read-modify-write, since the CLI may be writing it too.
 *
 * - limits: Claude Code reports its plan windows (5-hour, 7-day: % used, reset time) in its
 *   stream output; Codex writes them to its session file (`codexSessionLimits`). The others
 *   report none.
 * - tokens: input + output tokens per call, totalled per day.
 * - rates: how many of caspian's tokens one percent of each window holds, learned from how far
 *   the window moved between readings — so a call's estimate can be checked against what's left.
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

type UsageFile = Partial<Record<LocalAgentId, AgentUsage>>

const usagePath = (): string => path.join(process.env.CASPIAN_HOME || path.join(os.homedir(), '.caspian'), 'usage.json')
const KEEP_DAYS = 8

/** The tools that report their plan windows; the others never have a reading. */
export const REPORTS_LIMITS: ReadonlySet<LocalAgentId> = new Set(['claude-code', 'codex'])

async function readUsage(): Promise<UsageFile> {
  try {
    return JSON.parse(await fs.readFile(usagePath(), 'utf-8')) as UsageFile
  } catch {
    return {}
  }
}

export async function usageOf(agent: LocalAgentId): Promise<AgentUsage> {
  return (await readUsage())[agent] ?? {}
}

let saving: Promise<void> = Promise.resolve()

/** Read, change, write — queued, so two quick updates can't interleave. */
function update(change: (s: UsageFile) => void): Promise<void> {
  saving = saving.then(async () => {
    const s = await readUsage()
    change(s)
    const file = usagePath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(s, null, 2) + '\n', 'utf-8')
    await fs.rename(tmp, file)
  }).catch((err) => console.warn('[caspian] could not record plan usage:', err))
  return saving
}

const today = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function recordLimits(agent: LocalAgentId, windows: LimitWindow[]): Promise<void> {
  if (!windows.length) return saving
  return update((s) => {
    s[agent] = { ...s[agent], limits: { windows, at: Date.now() }, rates: learnRates(s[agent]?.rates ?? {}, windows) }
  })
}

export function recordTokens(agent: LocalAgentId, tokens: number): Promise<void> {
  if (!(tokens > 0)) return saving
  return update((s) => {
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

/** A new reading against each window's last — as `learnRates` in cli/src/usage.ts. */
function learnRates(rates: Record<string, WindowRate>, windows: LimitWindow[]): Record<string, WindowRate> {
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

/** Codex's `rate_limits: { primary, secondary }` (used_percent, window_minutes, resets_at or
 *  resets_in_seconds), wherever it sits in an event. */
function codexLimits(event: unknown, now = Date.now()): LimitWindow[] {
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

function findKey(value: unknown, key: string, depth: number): unknown {
  if (!value || typeof value !== 'object' || depth < 0) return undefined
  const obj = value as Record<string, unknown>
  if (key in obj) return obj[key]
  for (const v of Object.values(obj)) {
    const found = findKey(v, key, depth - 1)
    if (found !== undefined) return found
  }
  return undefined
}

/** Codex's session file for a run, `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl`
 *  (local date, and the run may have started the day before); null when it isn't there. */
export async function codexSessionFile(threadId: string, now = new Date()): Promise<string | null> {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions')
  for (const d of [now, new Date(now.getTime() - 86_400_000)]) {
    const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    const name = (await fs.readdir(dir).catch((): string[] => [])).find((f) => f.endsWith(`${threadId}.jsonl`))
    if (name) return path.join(dir, name)
  }
  return null
}

/** Headless `codex exec` leaves its limit windows out of `--json`, but writes them to its session
 *  file: the last `rate_limits` there. Empty when it has none. */
export async function codexSessionLimits(file: string, now = Date.now()): Promise<LimitWindow[]> {
  const lines = (await fs.readFile(file, 'utf-8').catch(() => '')).split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"rate_limits":{')) continue
    try {
      const windows = codexLimits(JSON.parse(lines[i]), now)
      if (windows.length) return windows
    } catch {
      /* a half-written line */
    }
  }
  return []
}

// ---- Room left -----------------------------------------------------------------------------

/** A window this full counts as used up: the tool is skipped, the confirm card warns. */
export const NEARLY_OUT = 0.95

export interface Headroom {
  ok: boolean
  /** Why not: "week 97% used", "needs ~12% of 5h, 8% left". */
  why?: string
}

/** Windows past their reset time count as empty. */
function liveWindows(u: AgentUsage, nowSec: number): LimitWindow[] {
  return (u.limits?.windows ?? []).map((w) => (w.resetsAt && w.resetsAt < nowSec ? { ...w, used: 0 } : w))
}

/** Whether a tool has room for `needTokens` more (0 = just "isn't nearly out"), from its last
 *  limit reading and learned rates. No reading → ok: there's nothing to go on. */
export function headroom(u: AgentUsage, needTokens = 0, now = new Date()): Headroom {
  for (const w of liveWindows(u, now.getTime() / 1000).sort((a, b) => b.used - a.used)) {
    if (w.used >= NEARLY_OUT) return { ok: false, why: `${w.name} ${Math.round(w.used * 100)}% used` }
    const perPct = u.rates?.[w.name]?.perPct
    if (!needTokens || !perPct) continue
    const needPct = needTokens / perPct
    const leftPct = (1 - w.used) * 100
    if (needPct > leftPct) return { ok: false, why: `needs ~${Math.ceil(needPct)}% of ${w.name}, ${Math.round(leftPct)}% left` }
  }
  return { ok: true }
}

/** The confirm card's Plan limit row: "week 62% used", "5h 97% used", "not reported". */
export function limitText(agent: LocalAgentId, u: AgentUsage, room: Headroom, now = new Date()): string {
  if (!room.ok && room.why) return room.why
  const top = liveWindows(u, now.getTime() / 1000).sort((a, b) => b.used - a.used)[0]
  if (top) return `${top.name} ${Math.round(top.used * 100)}% used`
  return REPORTS_LIMITS.has(agent) ? 'no data yet' : 'not reported'
}

export const labelOf = (id: LocalAgentId): string => LOCAL_AGENTS.find((a) => a.id === id)?.label ?? id

/** Each installed tool's plan usage for the Token Usage drawer — what the CLI's header bars show
 *  (cli/src/header.ts `usageLines`), from the same file. */
export async function localToolUsage(installed: (id: LocalAgentId) => boolean, now = new Date()): Promise<LocalToolUsage[]> {
  const file = await readUsage()
  const nowSec = now.getTime() / 1000
  return LOCAL_AGENTS.filter((a) => installed(a.id)).map((a) => {
    const u = file[a.id] ?? {}
    return {
      id: a.id,
      label: a.label,
      reportsLimits: REPORTS_LIMITS.has(a.id),
      windows: liveWindows(u, nowSec).sort((x, y) => y.used - x.used),
      limitsAt: u.limits?.at,
      tokensToday: u.tokensByDay?.[today(now)] ?? 0
    }
  })
}
