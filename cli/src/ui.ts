import { createInterface } from 'readline/promises'
import { splitKeys } from './prompt.js'

/** Terminal output helpers. Colour only on a TTY, and never when NO_COLOR is set. */

export const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR
const wrap = (open: number, close: number) => (s: string): string => (useColor ? `\x1b[${open}m${s}\x1b[${close}m` : s)
export const bold = wrap(1, 22)
export const dim = wrap(2, 22)
export const red = wrap(31, 39)
export const green = wrap(32, 39)
export const yellow = wrap(33, 39)
export const cyan = wrap(36, 39)

export const interactive = (): boolean => !!process.stdin.isTTY && !!process.stdout.isTTY

export function info(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

export function fail(msg: string): void {
  process.stderr.write(`${red('✗')} ${msg}\n`)
}

/** One line of input. A fresh readline each time, closed straight after, so stdin is free
 *  for the tool caspian hands the terminal to next. Null on Ctrl+C / Ctrl+D. */
export async function ask(question: string, prefill = ''): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: interactive() })
  const ac = new AbortController()
  rl.on('SIGINT', () => ac.abort())
  rl.on('close', () => ac.abort())
  try {
    const pending = rl.question(question, { signal: ac.signal })
    if (prefill) rl.write(prefill)
    return await pending
  } catch {
    return null
  } finally {
    rl.close()
  }
}

export interface SelectOption<T extends string> {
  value: T
  label: string
  hint?: string
}

/** What one keypress does in `select`: move, pick, cancel, or nothing. */
export function selectKey(key: string, index: number, count: number): { index: number } | { done: 'pick' | 'cancel' } | null {
  if (key === '\u001b[A' || key === '\u001bOA' || key === 'k') return { index: (index - 1 + count) % count }
  if (key === '\u001b[B' || key === '\u001bOB' || key === 'j' || key === '\t') return { index: (index + 1) % count }
  if (key === '\r' || key === '\n') return { done: 'pick' }
  if (key === '\u0003' || key === '\u001b' || key === 'q') return { done: 'cancel' }
  const n = Number(key)
  if (Number.isInteger(n) && n >= 1 && n <= count) return { index: n - 1 }
  return null
}

/**
 * A vertical menu: ↑/↓ (or j/k, or a number) moves, Enter picks, Esc / Ctrl+C cancels (null).
 * Afterwards it collapses to one line showing the pick — or, with `erase`, disappears entirely
 * (for a menu that's reopened in the same spot, like /settings). Not a TTY: the first option.
 */
export async function select<T extends string>(
  question: string,
  options: SelectOption<T>[],
  startAt = 0,
  opts: { erase?: boolean } = {}
): Promise<T | null> {
  if (!interactive()) return options[startAt]?.value ?? options[0].value
  const out = process.stdout
  let index = Math.min(Math.max(0, startAt), options.length - 1)
  // Hints line up in one column.
  const width = Math.max(...options.map((o) => o.label.length))
  const render = (first: boolean): void => {
    if (!first) out.write(`\x1b[${options.length}A`)
    options.forEach((o, i) => {
      const label = o.hint ? o.label.padEnd(width) : o.label
      const line = i === index ? `${cyan('❯')} ${cyan(label)}` : `  ${label}`
      out.write(`\r\x1b[K${line}${o.hint ? dim(`  ${o.hint}`) : ''}\n`)
    })
  }
  out.write(`${cyan('?')} ${bold(question)} ${dim('↑/↓ · Enter')}\n\x1b[?25l`)
  render(true)

  return new Promise((resolve) => {
    const stdin = process.stdin
    const finish = (picked: T | null): void => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      // Remove the menu; unless erasing, leave "? question · answer" in its place.
      out.write(`\x1b[${options.length + 1}A\r\x1b[J`)
      if (!opts.erase) {
        const chosen = picked === null ? dim('cancelled') : cyan(options[index].label)
        out.write(`${cyan('?')} ${bold(question)} ${chosen}\n`)
      }
      out.write('\x1b[?25h')
      resolve(picked)
    }
    const onData = (buf: Buffer): void => {
      // Keys typed fast (or pasted) can arrive in one chunk: each one counts.
      let moved = false
      for (const key of splitKeys(buf.toString('utf-8'))) {
        const r = selectKey(key, index, options.length)
        if (!r) continue
        if ('done' in r) return finish(r.done === 'pick' ? options[index].value : null)
        index = r.index
        moved = true
      }
      if (moved) render(false)
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

export interface TableColumn<T extends string> {
  value: T
  title: string
  /** One per row label, in order. */
  cells: string[]
}

/** What one keypress does in `selectTable`: ←/→ (and ↑/↓, Tab, a number) move over the
 *  columns and the Cancel button after them; Enter picks; Esc / q / Ctrl+C cancels. */
export function tableKey(key: string, index: number, count: number): { index: number } | { done: 'pick' | 'cancel' } | null {
  const slots = count + 1 // the columns, then Cancel
  if (key === '\u001b[D' || key === '\u001bOD' || key === '\u001b[A' || key === '\u001bOA' || key === 'h' || key === '\u001b[Z')
    return { index: (index - 1 + slots) % slots }
  if (key === '\u001b[C' || key === '\u001bOC' || key === '\u001b[B' || key === '\u001bOB' || key === 'l' || key === '\t')
    return { index: (index + 1) % slots }
  if (key === '\r' || key === '\n') return { done: index === count ? 'cancel' : 'pick' }
  if (key === '\u0003' || key === '\u001b' || key === 'q') return { done: 'cancel' }
  const n = Number(key)
  if (Number.isInteger(n) && n >= 1 && n <= count) return { index: n - 1 }
  return null
}

const cut = (s: string, w: number): string => (s.length <= w ? s : `${s.slice(0, Math.max(0, w - 1))}…`)

/** The table's lines: a header row of column titles, one row per label, borders, and the
 *  Cancel button under it. `selected` = the highlighted column (columns.length = Cancel,
 *  -1 = none); `buttons` false leaves the button line off (once it's decided). */
export function tableLines<T extends string>(
  rowLabels: string[],
  columns: TableColumn<T>[],
  selected: number,
  width: number,
  buttons = true
): string[] {
  const labelW = Math.max(...rowLabels.map((l) => l.length))
  const want = columns.map((c) => Math.max(c.title.length + 2, ...c.cells.map((x) => x.length)))
  // Borders: "│ " + label + " │ " + cell + " │ " … — 3 per column plus 4 for the label.
  const room = Math.max(6 * columns.length, width - 1 - (labelW + 4) - 3 * columns.length)
  const total = want.reduce((a, b) => a + b, 0)
  const colW = total <= room ? want : want.map((w) => Math.max(6, Math.floor((w / total) * room)))
  const line = (l: string, m: string, r: string): string => dim(`${l}${'─'.repeat(labelW + 2)}${colW.map((w) => `${m}${'─'.repeat(w + 2)}`).join('')}${r}`)
  const bar = dim('│')
  const cell = (text: string, i: number, w: number, isTitle: boolean): string => {
    const on = i === selected
    const shown = cut(text, w).padEnd(w)
    if (isTitle) return on ? cyan(bold(shown)) : shown
    return on ? cyan(shown) : shown
  }
  const out = [line('┌', '┬', '┐')]
  out.push(
    `${bar} ${''.padEnd(labelW)} ${columns.map((c, i) => `${bar} ${cell(`${i === selected ? '❯' : ' '} ${c.title}`, i, colW[i], true)} `).join('')}${bar}`
  )
  out.push(line('├', '┼', '┤'))
  rowLabels.forEach((label, r) => {
    out.push(`${bar} ${dim(label.padEnd(labelW))} ${columns.map((c, i) => `${bar} ${cell(c.cells[r] ?? '', i, colW[i], false)} `).join('')}${bar}`)
  })
  out.push(line('└', '┴', '┘'))
  if (buttons) {
    const cancel = selected === columns.length ? cyan(bold('❯ Cancel')) : '  Cancel'
    out.push(`  ${cancel}   ${dim('←/→ choose · Enter runs it · Esc cancels')}`)
  }
  return out
}

/**
 * Pick one column of a table, or Cancel: the pre-flight card. Afterwards the table stays, with
 * the pick highlighted, and "? question · answer" under it. Not a TTY: column `startAt`.
 */
export async function selectTable<T extends string>(
  question: string,
  rowLabels: string[],
  columns: TableColumn<T>[],
  startAt = 0
): Promise<T | null> {
  if (!interactive()) return columns[startAt]?.value ?? columns[0].value
  const out = process.stdout
  let index = Math.min(Math.max(0, startAt), columns.length - 1)
  let drawn = 0
  const render = (selected: number, buttons: boolean): void => {
    if (drawn) out.write(`\x1b[${drawn}A\r\x1b[J`)
    const lines = tableLines(rowLabels, columns, selected, out.columns || 80, buttons)
    out.write(`${lines.join('\n')}\n`)
    drawn = lines.length
  }
  out.write(`${cyan('?')} ${bold(question)}\n\x1b[?25l`)
  render(index, true)

  return new Promise((resolve) => {
    const stdin = process.stdin
    const onResize = (): void => render(index, true)
    const finish = (picked: T | null): void => {
      stdin.off('data', onData)
      out.off('resize', onResize)
      stdin.setRawMode(false)
      stdin.pause()
      render(picked === null ? -1 : index, false)
      out.write(`${cyan('?')} ${bold(question)} ${picked === null ? dim('cancelled') : cyan(columns[index].title)}\n\x1b[?25h`)
      resolve(picked)
    }
    const onData = (buf: Buffer): void => {
      let moved = false
      for (const key of splitKeys(buf.toString('utf-8'))) {
        const r = tableKey(key, index, columns.length)
        if (!r) continue
        if ('done' in r) return finish(r.done === 'pick' ? columns[index].value : null)
        index = r.index
        moved = true
      }
      if (moved) render(index, true)
    }
    out.on('resize', onResize)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

/** Password entry with nothing echoed. */
export async function askHidden(question: string): Promise<string | null> {
  if (!interactive()) return ask(question)
  process.stdout.write(question)
  return new Promise((resolve) => {
    const stdin = process.stdin
    let value = ''
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf-8')
    const done = (result: string | null): void => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write('\n')
      resolve(result)
    }
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(value)
        if (ch === '\u0003' || ch === '\u0004') return done(null)
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1)
        else if (ch >= ' ') value += ch
      }
    }
    stdin.on('data', onData)
  })
}

/** A spinner on stderr while `work` runs (plain text when not a TTY). */
export async function withSpinner<T>(label: string, work: () => Promise<T>): Promise<T> {
  if (!process.stderr.isTTY) {
    info(dim(`${label}…`))
    return work()
  }
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
  let i = 0
  const started = Date.now()
  const draw = (): void => {
    const secs = Math.floor((Date.now() - started) / 1000)
    process.stderr.write(`\r${cyan(frames[i++ % frames.length])} ${label}${secs >= 3 ? dim(` ${secs}s`) : ''}\x1b[K`)
  }
  draw()
  const timer = setInterval(draw, 100)
  try {
    return await work()
  } finally {
    clearInterval(timer)
    process.stderr.write('\r\x1b[K')
  }
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const m = Math.round(seconds / 60)
  return m < 60 ? `${m} min` : `${(m / 60).toFixed(1)} h`
}

export function formatUsd(n: number): string {
  return n < 0.01 ? '<$0.01' : n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`
}
