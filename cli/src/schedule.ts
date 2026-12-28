/**
 * When a background task runs (tasks.ts): once at a time, every N minutes, or on a cron
 * expression — `--daily 09:00`, `--weekdays 09:00` and `--weekly mon 09:00` are cron
 * underneath. All in local time. Pure functions, so they're testable with a fixed "now".
 */

export type Schedule =
  /** Once, at `at` (ISO). */
  | { kind: 'at'; at: string }
  /** Every `minutes`, counted from `from` (ISO) — so runs keep their rhythm after a missed one. */
  | { kind: 'every'; minutes: number; from: string }
  /** Five fields: minute hour day-of-month month day-of-week. */
  | { kind: 'cron'; expr: string }

const UNIT_MINUTES: Record<string, number> = { m: 1, min: 1, mins: 1, minute: 1, minutes: 1, h: 60, hr: 60, hour: 60, hours: 60, d: 1440, day: 1440, days: 1440, w: 10080, week: 10080, weeks: 10080 }

/** `30m`, `2h`, `1d`, `1w`, `90 minutes` → minutes. Null when it isn't one. */
export function parseDuration(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]+)?\s*$/i.exec(text)
  if (!m) return null
  const per = UNIT_MINUTES[(m[2] ?? 'm').toLowerCase()]
  const minutes = Math.round(Number(m[1]) * (per ?? NaN))
  return Number.isFinite(minutes) && minutes > 0 ? minutes : null
}

/** `9`, `09:00`, `9am`, `9:30pm`, `21:15` → hour and minute. Null when it isn't a time. */
export function parseClock(text: string): { hour: number; minute: number } | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(text)
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2] ?? 0)
  const half = m[3]?.toLowerCase()
  if (half) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (half === 'pm' ? 12 : 0)
  }
  return hour <= 23 && minute <= 59 ? { hour, minute } : null
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** `mon`, `Monday`, `tues` → 0–6 (Sunday 0). */
export function parseDay(text: string): number | null {
  const i = DAYS.indexOf(text.trim().toLowerCase().slice(0, 3))
  return i < 0 ? null : i
}

const atClock = (d: Date, c: { hour: number; minute: number }): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate(), c.hour, c.minute, 0, 0)

/**
 * A one-off time: `in 2h`, `9am` (today, or tomorrow once it's passed), `tomorrow 9am`,
 * `fri 17:00` (the next Friday), `2026-10-20 09:00`, or any ISO date. Null when it can't tell.
 */
export function parseWhen(text: string, now = new Date()): Date | null {
  const t = text.trim().toLowerCase()
  const rel = /^in\s+(.+)$/.exec(t)
  if (rel) {
    const minutes = parseDuration(rel[1])
    return minutes ? new Date(now.getTime() + minutes * 60_000) : null
  }
  const date = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](.+))?$/.exec(t)
  if (date) {
    const clock = date[4] ? parseClock(date[4].replace(/(:\d{2}):\d{2}(\.\d+)?z?$/, '$1')) : { hour: 9, minute: 0 }
    if (!clock) {
      const iso = new Date(text)
      return Number.isNaN(iso.getTime()) ? null : iso
    }
    return new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), clock.hour, clock.minute)
  }
  const [first, ...rest] = t.split(/\s+/)
  const clockText = rest.join(' ')
  if (first === 'today' || first === 'tomorrow') {
    const clock = clockText ? parseClock(clockText) : { hour: 9, minute: 0 }
    if (!clock) return null
    const d = atClock(now, clock)
    if (first === 'tomorrow') d.setDate(d.getDate() + 1)
    return d
  }
  const day = parseDay(first)
  if (day !== null && /^[a-z]+$/.test(first)) {
    const clock = clockText ? parseClock(clockText) : { hour: 9, minute: 0 }
    if (!clock) return null
    const d = atClock(now, clock)
    d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7))
    if (d <= now) d.setDate(d.getDate() + 7)
    return d
  }
  const clock = parseClock(t)
  if (clock) {
    const d = atClock(now, clock)
    if (d <= now) d.setDate(d.getDate() + 1)
    return d
  }
  return null
}

// ---- cron ---------------------------------------------------------------------------------------

interface CronFields {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  /** Day-of-month / day-of-week given (not `*`): when both are, either one matching is enough. */
  domSet: boolean
  dowSet: boolean
}

function cronField(text: string, min: number, max: number, names?: string[]): Set<number> {
  const out = new Set<number>()
  const value = (v: string): number => {
    const named = names?.indexOf(v.toLowerCase().slice(0, 3)) ?? -1
    const n = named >= 0 ? named + min : Number(v)
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`"${v}" is out of range (${min}–${max})`)
    return n
  }
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/')
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1) throw new Error(`bad step in "${part}"`)
    let lo: number
    let hi: number
    if (range === '*') [lo, hi] = [min, max]
    else if (range.includes('-')) [lo, hi] = range.split('-').map(value) as [number, number]
    else [lo, hi] = [value(range), stepText === undefined ? value(range) : max]
    if (lo > hi) throw new Error(`"${range}" runs backwards`)
    for (let n = lo; n <= hi; n += step) out.add(n)
  }
  return out
}

/** Throws with the reason when `expr` isn't a five-field cron expression. */
export function parseCron(expr: string): CronFields {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) throw new Error('a cron expression has five fields: minute hour day-of-month month day-of-week')
  const dow = cronField(parts[4], 0, 7, DAYS)
  if (dow.has(7)) dow.add(0) // 7 is Sunday too
  return {
    minute: cronField(parts[0], 0, 59),
    hour: cronField(parts[1], 0, 23),
    dom: cronField(parts[2], 1, 31),
    month: cronField(parts[3], 1, 12, MONTHS),
    dow,
    domSet: parts[2] !== '*',
    dowSet: parts[4] !== '*'
  }
}

function dayMatches(f: CronFields, d: Date): boolean {
  if (!f.month.has(d.getMonth() + 1)) return false
  const dom = f.dom.has(d.getDate())
  const dow = f.dow.has(d.getDay())
  if (f.domSet && f.dowSet) return dom || dow
  return dom && dow
}

/** The first minute after `after` that `expr` matches — searched up to a year ahead. */
export function nextCron(expr: string, after: Date): Date | null {
  const f = parseCron(expr)
  const d = new Date(after.getTime())
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1)
  const limit = after.getTime() + 366 * 24 * 60 * 60_000
  while (d.getTime() <= limit) {
    if (!dayMatches(f, d)) {
      d.setDate(d.getDate() + 1)
      d.setHours(0, 0, 0, 0)
      continue
    }
    if (!f.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0)
      continue
    }
    if (f.minute.has(d.getMinutes())) return d
    d.setMinutes(d.getMinutes() + 1)
  }
  return null
}

// ---- schedules ----------------------------------------------------------------------------------

/** What `caspian tasks add` was given. At most one of them. */
export interface ScheduleFlags {
  /** Any of the others in words: "daily 09:00", "every 2h", "weekly mon 9am", "cron 0 9 * * *",
   *  "at tomorrow 9am", "backlog" (the desktop app and its Copilot send this). */
  when?: string
  at?: string
  every?: string
  daily?: string
  weekdays?: string
  weekly?: string
  cron?: string
}

/** The flags → a schedule; null with no flag (a backlog task). Throws with what to type instead. */
export function scheduleFromFlags(flags: ScheduleFlags, now = new Date()): Schedule | null {
  const given = (Object.keys(flags) as (keyof ScheduleFlags)[]).filter((k) => flags[k] !== undefined)
  if (given.length > 1) throw new Error(`Pick one schedule — got ${given.map((g) => `--${g}`).join(' and ')}.`)
  if (flags.when !== undefined) return scheduleFromWhen(flags.when, now)
  if (flags.at !== undefined) {
    const at = parseWhen(flags.at, now)
    if (!at) throw new Error(`Can't read --at "${flags.at}". Try "in 2h", "tomorrow 9am", "fri 17:00" or "2026-10-20 09:00".`)
    if (at <= now) throw new Error(`--at "${flags.at}" is in the past.`)
    return { kind: 'at', at: at.toISOString() }
  }
  if (flags.every !== undefined) {
    const minutes = parseDuration(flags.every)
    if (!minutes) throw new Error(`Can't read --every "${flags.every}". Try 30m, 2h, 1d or 1w.`)
    if (minutes < 5) throw new Error('--every is at least 5m — tasks run whole tool sessions.')
    return { kind: 'every', minutes, from: now.toISOString() }
  }
  const clockOf = (flag: string, text: string): { hour: number; minute: number } => {
    const c = parseClock(text)
    if (!c) throw new Error(`Can't read --${flag} "${text}". Try 09:00, 9am or 18:30.`)
    return c
  }
  if (flags.daily !== undefined) {
    const c = clockOf('daily', flags.daily)
    return { kind: 'cron', expr: `${c.minute} ${c.hour} * * *` }
  }
  if (flags.weekdays !== undefined) {
    const c = clockOf('weekdays', flags.weekdays)
    return { kind: 'cron', expr: `${c.minute} ${c.hour} * * 1-5` }
  }
  if (flags.weekly !== undefined) {
    const [dayText = '', ...clock] = flags.weekly.trim().split(/\s+/)
    const day = parseDay(dayText)
    if (day === null) throw new Error(`Can't read --weekly "${flags.weekly}". Try "mon 09:00".`)
    const c = clock.length ? clockOf('weekly', clock.join(' ')) : { hour: 9, minute: 0 }
    return { kind: 'cron', expr: `${c.minute} ${c.hour} * * ${day}` }
  }
  if (flags.cron !== undefined) {
    try {
      parseCron(flags.cron)
    } catch (err) {
      throw new Error(`Can't read --cron "${flags.cron}": ${err instanceof Error ? err.message : String(err)}.`)
    }
    return { kind: 'cron', expr: flags.cron.trim() }
  }
  return null
}

/**
 * `--when` text → a schedule: "backlog" / "none" (null), "every 2h", "daily 09:00",
 * "weekdays 9am", "weekly mon 09:00" (or "mondays 09:00"), "cron 0 9 * * 1-5",
 * "at tomorrow 9am" / "once fri 17:00" — or a bare time like "in 2h". Throws like the flags do.
 */
export function scheduleFromWhen(text: string, now = new Date()): Schedule | null {
  const t = text.trim()
  const [head = '', ...restWords] = t.split(/\s+/)
  const rest = restWords.join(' ')
  const word = head.toLowerCase()
  if (!t || word === 'backlog' || word === 'none' || word === 'never') return null
  if (word === 'every') return scheduleFromFlags({ every: rest }, now)
  if (word === 'daily' || word === 'everyday') return scheduleFromFlags({ daily: rest || '09:00' }, now)
  if (word === 'weekdays') return scheduleFromFlags({ weekdays: rest || '09:00' }, now)
  if (word === 'weekly') return scheduleFromFlags({ weekly: rest || 'mon 09:00' }, now)
  if (word === 'cron') return scheduleFromFlags({ cron: rest }, now)
  if (word === 'at' || word === 'once') return scheduleFromFlags({ at: rest }, now)
  // "mondays 09:00" / "every monday" → weekly.
  if (/s$/.test(word) && parseDay(word) !== null && word.length > 3) return scheduleFromFlags({ weekly: `${word} ${rest}`.trim() }, now)
  return scheduleFromFlags({ at: t }, now)
}

/** When `s` next runs after `after`; null once a one-off has had its time. */
export function nextRun(s: Schedule, after: Date): Date | null {
  if (s.kind === 'at') {
    const at = new Date(s.at)
    return at > after ? at : null
  }
  if (s.kind === 'every') {
    const step = s.minutes * 60_000
    const from = Date.parse(s.from)
    const k = Math.max(1, Math.floor((after.getTime() - from) / step) + 1)
    return new Date(from + k * step)
  }
  return nextCron(s.expr, after)
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** "every 2h", "daily 09:00", "weekdays 09:00", "Mondays 09:00", "cron 0 8,17 * * *", "once, Tue 20 Oct 09:00". */
export function describeSchedule(s: Schedule | null): string {
  if (!s) return 'no schedule'
  if (s.kind === 'at') return `once, ${shortDate(new Date(s.at))}`
  if (s.kind === 'every') {
    const m = s.minutes
    return `every ${m % 10080 === 0 ? `${m / 10080}w` : m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`}`
  }
  const simple = /^(\d+) (\d+) \* \* (\*|1-5|[0-6])$/.exec(s.expr)
  if (simple) {
    const time = `${pad(Number(simple[2]))}:${pad(Number(simple[1]))}`
    if (simple[3] === '*') return `daily ${time}`
    if (simple[3] === '1-5') return `weekdays ${time}`
    return `${DAY_NAMES[Number(simple[3])]}s ${time}`
  }
  return `cron ${s.expr}`
}

/** "Tue 20 Oct 09:00" — local time. */
export function shortDate(d: Date): string {
  const day = DAYS[d.getDay()]
  const month = MONTHS[d.getMonth()]
  return `${day[0].toUpperCase()}${day.slice(1)} ${d.getDate()} ${month[0].toUpperCase()}${month.slice(1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
