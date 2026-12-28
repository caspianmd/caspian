/**
 * Full-screen mode for the interactive session: the header stays pinned at the top while the
 * conversation under it scrolls — mouse wheel, PgUp/PgDn, Shift+↑/↓ — through all of it.
 *
 * A terminal can't do that on its own (lines that scroll out of a partial scroll region are
 * gone), so caspian keeps the conversation itself. While the session runs, everything written
 * to stdout/stderr goes into `Term`, a small in-memory terminal with no height limit that
 * understands the cursor moves and erases the input box, menus and spinners use. Each frame
 * draws the header plus the visible slice of `Term`, wrapped at the current width — so a
 * resize just redraws, never garbles. It runs on the alternate screen; leaving it puts the
 * terminal back the way it was.
 *
 * Mouse reporting is on (to see the wheel), so caspian does selection itself: click-drag
 * highlights, letting go copies (OSC 52 plus the system clipboard tool), Ctrl+C with a
 * selection copies too, right-click pastes. Shift+drag still gives the terminal's own.
 */

import { spawn } from 'child_process'
import { charWidth } from './textWidth.js'
import { clip, type InputOverlay } from './prompt.js'
import { dim } from './ui.js'

const ESC = '\x1b'
/** History kept, in lines; the oldest go past this. */
const MAX_LINES = 5000
const WHEEL_LINES = 3
/** Below this many conversation rows, the header drops its logo. */
const MIN_VIEW_ROWS = 8

// ── Character widths ─────────────────────────────────────────────────────────

export { charWidth } from './textWidth.js'

// ── Styles (SGR), interned so each cell holds a small number ────────────────

interface Sgr {
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
  strike: boolean
  fg: string
  bg: string
}

const PLAIN: Sgr = { bold: false, dim: false, italic: false, underline: false, inverse: false, strike: false, fg: '', bg: '' }

function sgrKey(s: Sgr): string {
  const p: string[] = []
  if (s.bold) p.push('1')
  if (s.dim) p.push('2')
  if (s.italic) p.push('3')
  if (s.underline) p.push('4')
  if (s.inverse) p.push('7')
  if (s.strike) p.push('9')
  if (s.fg) p.push(s.fg)
  if (s.bg) p.push(s.bg)
  return p.join(';')
}

/** Applies one `ESC[…m`'s parameters. */
function applySgr(s: Sgr, params: string): Sgr {
  const n = params === '' ? [0] : params.split(';').map((x) => (x === '' ? 0 : Number(x)))
  const r = { ...s }
  for (let i = 0; i < n.length; i++) {
    const c = n[i]
    if (c === 0) Object.assign(r, PLAIN)
    else if (c === 1) r.bold = true
    else if (c === 2) r.dim = true
    else if (c === 3) r.italic = true
    else if (c === 4) r.underline = true
    else if (c === 7) r.inverse = true
    else if (c === 9) r.strike = true
    else if (c === 22) r.bold = r.dim = false
    else if (c === 23) r.italic = false
    else if (c === 24) r.underline = false
    else if (c === 27) r.inverse = false
    else if (c === 29) r.strike = false
    else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) r.fg = String(c)
    else if (c === 39) r.fg = ''
    else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) r.bg = String(c)
    else if (c === 49) r.bg = ''
    else if (c === 38 || c === 48) {
      const take = n[i + 1] === 5 ? 2 : n[i + 1] === 2 ? 4 : 0
      const value = [c, ...n.slice(i + 1, i + 1 + take)].join(';')
      if (c === 38) r.fg = value
      else r.bg = value
      i += take
    }
  }
  return r
}

// ── The in-memory terminal ───────────────────────────────────────────────────

export interface Line {
  cells: string[]
  styles: number[]
  /** Bumped on every change — the wrap cache's key. */
  ver: number
  /** This row is the overflow of the one above (it auto-wrapped). Drawing joins them again
   *  and re-wraps at the current width, which is what makes a resize reflow. */
  cont: boolean
}

const newLine = (cont = false): Line => ({ cells: [], styles: [], ver: 0, cont })

/**
 * A terminal of unlimited height: nothing scrolls away, so a widget that moves up three lines
 * and clears always finds what it drew. It wraps at the width of the moment, like a real one —
 * readline counts on that when it moves back over a long prompt — but remembers which rows are
 * wraps, so drawing can undo and redo them at a new width. Line feed also returns the
 * carriage, as a terminal with output processing does.
 */
export class Term {
  constructor(private readonly cols: () => number = () => Number.POSITIVE_INFINITY) {}

  lines: Line[] = [newLine()]
  cy = 0
  cx = 0
  cursorVisible = true
  private sgr: Sgr = PLAIN
  private style = 0
  private saved = { cy: 0, cx: 0 }
  private pending = ''
  readonly styleOpen: string[] = ['']
  private styleIds = new Map<string, number>([['', 0]])

  write(data: string): void {
    const s = this.pending + data
    this.pending = ''
    for (let i = 0; i < s.length; ) {
      const ch = s[i]
      if (ch === ESC) {
        const used = this.escape(s, i)
        if (used === 0) {
          this.pending = s.slice(i) // a sequence cut off at the chunk's end
          return
        }
        i += used
        continue
      }
      const cp = s.codePointAt(i)!
      const char = String.fromCodePoint(cp)
      i += char.length
      if (char === '\n') this.lineFeed()
      else if (char === '\r') this.cx = 0
      else if (char === '\b') this.cx = Math.max(0, this.cx - 1)
      else if (char === '\t') {
        const to = (Math.floor(this.cx / 8) + 1) * 8
        while (this.cx < to) this.put(' ')
      } else if (cp >= 0x20 && cp !== 0x7f) this.put(char)
    }
  }

  private line(): Line {
    return this.lines[this.cy]
  }

  private put(ch: string): void {
    // Past the right edge: wrap first (a full row followed by \n doesn't, as in a terminal).
    if (this.cx >= this.cols()) {
      this.cy++
      this.cx = 0
      if (this.cy === this.lines.length) this.lines.push(newLine(true))
      else if (!this.lines[this.cy].cont) {
        this.lines[this.cy].cont = true
        this.lines[this.cy].ver++
      }
      this.trim()
    }
    const l = this.line()
    while (l.cells.length < this.cx) {
      l.cells.push(' ')
      l.styles.push(0)
    }
    l.cells[this.cx] = ch
    l.styles[this.cx] = this.style
    l.ver++
    this.cx++
  }

  private lineFeed(): void {
    this.cy++
    this.cx = 0
    if (this.cy === this.lines.length) this.lines.push(newLine())
    this.trim()
  }

  private trim(): void {
    if (this.lines.length > MAX_LINES) {
      const drop = this.lines.length - MAX_LINES
      this.lines.splice(0, drop)
      this.cy -= drop
      this.saved.cy = Math.max(0, this.saved.cy - drop)
    }
  }

  private truncate(l: Line, at: number): void {
    if (l.cells.length > at) {
      l.cells.length = at
      l.styles.length = at
      l.ver++
    }
    // A row erased from its start is no longer anyone's overflow.
    if (at === 0 && l.cont) {
      l.cont = false
      l.ver++
    }
  }

  /** Handles the escape sequence at `s[i]`; returns its length, or 0 when it's incomplete. */
  private escape(s: string, i: number): number {
    const next = s[i + 1]
    if (next === undefined) return 0
    if (next === '[') {
      let j = i + 2
      while (j < s.length && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++
      if (j >= s.length) return 0
      this.csi(s.slice(i + 2, j), s[j])
      return j - i + 1
    }
    if (next === ']') {
      // OSC (titles, hyperlinks): skipped up to BEL or ESC \.
      for (let j = i + 2; j < s.length; j++) {
        if (s[j] === '\x07') return j - i + 1
        if (s[j] === ESC && s[j + 1] === '\\') return j - i + 2
      }
      return 0
    }
    if (next === '7') this.saved = { cy: this.cy, cx: this.cx }
    else if (next === '8') {
      this.cy = Math.min(this.saved.cy, this.lines.length - 1)
      this.cx = this.saved.cx
    } else if (next === '(' || next === ')') return s.length > i + 2 ? 3 : 0
    return 2
  }

  private csi(params: string, final: string): void {
    if (params.startsWith('?')) {
      if (params === '?25') this.cursorVisible = final === 'h'
      return
    }
    const n = Number(params.split(';')[0]) || 0
    const count = Math.max(1, n)
    switch (final) {
      case 'm': {
        this.sgr = applySgr(this.sgr, params)
        const key = sgrKey(this.sgr)
        let id = this.styleIds.get(key)
        if (id === undefined) {
          id = this.styleOpen.length
          this.styleOpen.push(`${ESC}[${key}m`)
          this.styleIds.set(key, id)
        }
        this.style = id
        return
      }
      case 'A':
        this.cy = Math.max(0, this.cy - count)
        return
      case 'B':
        this.cy = Math.min(this.lines.length - 1, this.cy + count)
        return
      case 'C':
        this.cx += count
        return
      case 'D':
        this.cx = Math.max(0, this.cx - count)
        return
      case 'E':
      case 'F':
        this.cy = final === 'E' ? Math.min(this.lines.length - 1, this.cy + count) : Math.max(0, this.cy - count)
        this.cx = 0
        return
      case 'G':
        this.cx = count - 1
        return
      case 'K': {
        const l = this.line()
        if (n === 0) this.truncate(l, this.cx)
        else if (n === 1) {
          for (let k = 0; k <= this.cx && k < l.cells.length; k++) {
            l.cells[k] = ' '
            l.styles[k] = 0
          }
          l.ver++
        } else this.truncate(l, 0)
        return
      }
      case 'J':
        if (n === 0) {
          this.truncate(this.line(), this.cx)
          this.lines.length = this.cy + 1
        }
        return
      case 's':
        this.saved = { cy: this.cy, cx: this.cx }
        return
      case 'u':
        this.cy = Math.min(this.saved.cy, this.lines.length - 1)
        this.cx = this.saved.cx
        return
    }
    // Absolute positioning, scroll regions and the rest: nothing in the session uses them.
  }
}

// ── Wrapping and the visible window ──────────────────────────────────────────

export interface Row {
  text: string
  width: number
}

const wrapCache = new WeakMap<Line, { ver: number; cols: number; rows: Row[]; starts: number[] }>()

/** One line as screen rows of at most `cols` columns, styled; `starts[r]` is row r's first cell. */
function wrap(l: Line, cols: number, styleOpen: string[]): { rows: Row[]; starts: number[] } {
  const hit = wrapCache.get(l)
  if (hit && hit.ver === l.ver && hit.cols === cols) return hit
  const rows: Row[] = []
  const starts: number[] = [0]
  let text = ''
  let width = 0
  let style = 0
  const endRow = (): void => {
    rows.push({ text: style ? `${text}${ESC}[0m` : text, width })
    text = ''
    width = 0
    style = 0
  }
  for (let k = 0; k < l.cells.length; k++) {
    const w = charWidth(l.cells[k])
    if (width + w > cols && width > 0) {
      endRow()
      starts.push(k)
    }
    const st = l.styles[k] ?? 0
    if (st !== style) {
      text += `${ESC}[0m${styleOpen[st]}`
      style = st
    }
    text += l.cells[k]
    width += w
  }
  endRow()
  const entry = { ver: l.ver, cols, rows, starts }
  wrapCache.set(l, entry)
  return entry
}

const joinCache = new WeakMap<Line, { key: string; line: Line }>()

/** Rows h..i (a row and its wraps) as one line; the same object while none of them change. */
function joined(lines: Line[], h: number, i: number): Line {
  const parts = lines.slice(h, i + 1)
  const key = parts.map((l) => l.ver).join(',')
  const hit = joinCache.get(lines[h])
  if (hit && hit.key === key) return hit.line
  const line: Line = { cells: parts.flatMap((l) => l.cells), styles: parts.flatMap((l) => l.styles), ver: 0, cont: false }
  joinCache.set(lines[h], { key, line })
  return line
}

export interface View {
  rows: Row[]
  /** Where the cursor is in `rows`, or null when it's off screen or hidden. */
  cursor: { row: number; col: number } | null
  /** Rows below the window (0 = following the end). */
  below: number
}

/**
 * The `height` rows to show, `offset` rows up from the end (clamped to the top). Short content
 * sits at the top of the window, like a fresh terminal.
 */
export function viewOf(term: Term, cols: number, height: number, offset: number): View {
  const need = height + Math.max(0, offset)
  const tail: Row[] = []
  let cursorAt: { fromEnd: number; col: number } | null = null
  // Trailing empty lines past the cursor aren't content.
  let last = term.lines.length - 1
  while (last > term.cy && term.lines[last].cells.length === 0) last--
  let reachedTop = true
  for (let i = last; i >= 0; ) {
    if (tail.length >= need) {
      reachedTop = false
      break
    }
    // A row and the rows it wrapped into are one line again, re-wrapped at today's width.
    let h = i
    while (h > 0 && term.lines[h].cont) h--
    const line = h === i ? term.lines[i] : joined(term.lines, h, i)
    const { rows, starts } = wrap(line, cols, term.styleOpen)
    if (term.cy >= h && term.cy <= i && term.cursorVisible) {
      let cx = term.cx
      for (let k = h; k < term.cy; k++) cx += term.lines[k].cells.length
      let r = 0
      while (r + 1 < starts.length && starts[r + 1] <= cx) r++
      const before = line.cells.slice(starts[r], cx).reduce((a, c) => a + charWidth(c), 0)
      const pad = Math.max(0, cx - line.cells.length)
      cursorAt = { fromEnd: tail.length + (rows.length - 1 - r), col: Math.min(cols - 1, before + pad) }
    }
    for (let r = rows.length - 1; r >= 0; r--) tail.push(rows[r])
    i = h - 1
  }
  tail.reverse()
  const total = tail.length
  const maxOffset = reachedTop ? Math.max(0, total - height) : offset
  const off = Math.min(Math.max(0, offset), maxOffset)
  const end = total - off
  const start = Math.max(0, end - height)
  const rows = tail.slice(start, end)
  let cursor: View['cursor'] = null
  if (cursorAt) {
    const idx = total - 1 - cursorAt.fromEnd
    if (idx >= start && idx < end) cursor = { row: idx - start, col: cursorAt.col }
  }
  return { rows, cursor, below: off }
}

// ── Input: scrolling keys and the mouse wheel never reach the widgets ───────

export type ScrollAction = { lines: number } | { pages: number }

/** Left-button selection and right-click, at 0-based screen cells. */
export interface MouseAction {
  type: 'down' | 'drag' | 'up' | 'right'
  row: number
  col: number
}

/** Takes the scroll and mouse input out of a chunk of stdin; returns what's left for the
 *  widgets, what to scroll, and the clicks and drags. */
export function takeScrollInput(s: string): { rest: string; scroll: ScrollAction[]; mouse: MouseAction[] } {
  const scroll: ScrollAction[] = []
  const mouse: MouseAction[] = []
  let rest = ''
  for (let i = 0; i < s.length; ) {
    if (s.startsWith(`${ESC}[<`, i)) {
      const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s.slice(i))
      if (m) {
        const b = Number(m[1]) & ~28 // modifier bits off
        const at = { row: Number(m[3]) - 1, col: Number(m[2]) - 1 }
        if (b === 64) scroll.push({ lines: WHEEL_LINES })
        else if (b === 65) scroll.push({ lines: -WHEEL_LINES })
        else if (b === 32) mouse.push({ type: 'drag', ...at }) // moved with the left button held
        else if (b === 0) mouse.push({ type: m[4] === 'M' ? 'down' : 'up', ...at })
        else if (b === 2 && m[4] === 'M') mouse.push({ type: 'right', ...at })
        i += m[0].length
        continue
      }
    }
    if (s.startsWith(`${ESC}[M`, i) && i + 6 <= s.length) {
      const b = (s.charCodeAt(i + 3) - 32) & ~28
      if (b === 64) scroll.push({ lines: WHEEL_LINES })
      else if (b === 65) scroll.push({ lines: -WHEEL_LINES })
      i += 6
      continue
    }
    const key = [
      [`${ESC}[5~`, { pages: 1 }],
      [`${ESC}[6~`, { pages: -1 }],
      [`${ESC}[1;2A`, { lines: 1 }],
      [`${ESC}[1;2B`, { lines: -1 }]
    ].find(([seq]) => s.startsWith(seq as string, i)) as [string, ScrollAction] | undefined
    if (key) {
      scroll.push(key[1])
      i += key[0].length
      continue
    }
    rest += s[i++]
  }
  return { rest, scroll, mouse }
}

// ── Selection and the clipboard ──────────────────────────────────────────────

export interface Point {
  row: number
  col: number
}

const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '')

/** The part of `text` between columns `from` (inclusive) and `to` (exclusive), by width. */
function sliceColumns(text: string, from: number, to: number): string {
  let col = 0
  let out = ''
  for (const ch of text) {
    const w = charWidth(ch)
    if (col >= from && col + w <= to) out += ch
    col += w
    if (col >= to) break
  }
  return out
}

/** `a`..`b` in reading order, both ends included. */
export function ordered(a: Point, b: Point): [Point, Point] {
  return a.row < b.row || (a.row === b.row && a.col <= b.col) ? [a, b] : [b, a]
}

/** The selected text of a frame (rows of plain text), one line per row, trailing spaces off. */
export function selectedText(rows: string[], a: Point, b: Point): string {
  const [s, e] = ordered(a, b)
  const out: string[] = []
  for (let r = s.row; r <= e.row && r < rows.length; r++) {
    const from = r === s.row ? s.col : 0
    const to = r === e.row ? e.col + 1 : Number.POSITIVE_INFINITY
    out.push(sliceColumns(rows[r] ?? '', from, to).trimEnd())
  }
  return out.join('\n')
}

/** A frame row with the selected columns in reverse video (the row loses its colours). */
function highlightRow(plain: string, from: number, to: number): string {
  let col = 0
  let out = ''
  let on = false
  for (const ch of plain) {
    const inside = col >= from && col < to
    if (inside !== on) {
      out += inside ? `${ESC}[7m` : `${ESC}[27m`
      on = inside
    }
    out += ch
    col += charWidth(ch)
  }
  // A selection past the end of the text still shows, as a highlighted space.
  if (!on && to > col && from <= col) out += `${ESC}[7m `
  return `${out}${ESC}[0m`
}

/** The system clipboard tool, for terminals that ignore OSC 52. */
function nativeCopy(text: string): void {
  const run = (cmd: string, args: string[], input: Buffer): boolean => {
    try {
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
      child.on('error', () => undefined)
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(input)
      return true
    } catch {
      return false
    }
  }
  if (process.platform === 'win32') {
    // clip.exe takes UTF-16 as is — a byte-order mark would end up in the clipboard.
    run('clip', [], Buffer.from(text, 'utf16le'))
  } else if (process.platform === 'darwin') run('pbcopy', [], Buffer.from(text, 'utf-8'))
  else if (process.env.WAYLAND_DISPLAY) run('wl-copy', [], Buffer.from(text, 'utf-8'))
  else run('xclip', ['-selection', 'clipboard'], Buffer.from(text, 'utf-8'))
}

/** The clipboard's text, for right-click paste; '' when it can't be read. */
function nativePaste(): Promise<string> {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw']]
      : process.platform === 'darwin'
        ? ['pbpaste', []]
        : process.env.WAYLAND_DISPLAY
          ? ['wl-paste', ['--no-newline']]
          : ['xclip', ['-selection', 'clipboard', '-o']]
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd as string, args as string[], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      let out = ''
      child.stdout?.setEncoding('utf-8')
      child.stdout?.on('data', (d: string) => (out += d))
      child.on('error', () => resolve(''))
      child.on('close', () => resolve(out.replace(/\r\n/g, '\n').replace(/\n$/, '')))
    } catch {
      resolve('')
    }
  })
}

// ── The session's screen ─────────────────────────────────────────────────────

export interface FullScreen {
  /** Redraw soon — after a header change. */
  refresh: () => void
  /** Empties the conversation area (the header stays). */
  clear: () => void
  setOverlay: (render: (() => InputOverlay | null) | null) => void
  close: () => void
}

type Write = typeof process.stdout.write

/**
 * Takes over the terminal until `close()`: alternate screen, mouse wheel, every write captured.
 * `header(compact)` gives the pinned lines; compact (no logo) when the window is short.
 */
export function enterFullScreen(header: (compact: boolean) => string[]): FullScreen {
  const out = process.stdout
  const err = process.stderr
  const stdin = process.stdin
  const realWrite = out.write.bind(out) as (s: string) => boolean
  let term = new Term(() => out.columns || 80)
  let offset = 0
  let prev: string[] = []
  let timer: NodeJS.Timeout | null = null
  let closed = false
  /** The last frame as plain text, row by row — what a selection copies. */
  let plain: string[] = []
  /** Click-drag selection, in screen cells; `dragging` until the button comes up. */
  let sel: { a: Point; b: Point } | null = null
  let dragging = false
  let toast: { text: string; timer: NodeJS.Timeout } | null = null
  let overlay: (() => InputOverlay | null) | null = null
  let overlayDragging = false

  const draw = (): void => {
    timer = null
    if (closed) return
    const cols = out.columns || 80
    const height = out.rows || 24
    const overlayFrame = overlay?.() ?? null
    let head = header(false)
    if (height - head.length - (overlayFrame?.lines.length ?? 0) < MIN_VIEW_ROWS) head = header(true)
    head = head.slice(0, Math.max(0, height - 1)).map((l) => clip(l, cols - 1))
    const overlayLines = overlayFrame?.lines.slice(-Math.max(0, height - head.length - 1)).map((l) => clip(l, cols - 1)) ?? []
    const viewRows = Math.max(0, height - head.length - overlayLines.length)
    const view = viewOf(term, cols, viewRows, offset)
    offset = view.below
    // Each row's content; a row is only cleared to the edge when it stops short of it.
    const rows: { text: string; full: boolean }[] = head.map((l) => ({ text: l, full: false }))
    for (let r = 0; r < viewRows; r++) {
      const row = view.rows[r]
      rows.push(row ? { text: row.text, full: row.width >= cols } : { text: '', full: false })
    }
    if (view.below > 0) {
      const note = dim(`  ↓ ${view.below} more line${view.below === 1 ? '' : 's'} · scroll down, or type to jump back`)
      rows[rows.length - 1] = { text: clip(note, cols - 1), full: false }
    }
    for (const line of overlayLines) rows.push({ text: line, full: false })
    plain = rows.map((r) => stripAnsi(r.text))
    if (sel) {
      const [s, e] = ordered(sel.a, sel.b)
      for (let r = s.row; r <= e.row && r < rows.length; r++) {
        const from = r === s.row ? s.col : 0
        const to = r === e.row ? e.col + 1 : cols
        rows[r] = { text: highlightRow(plain[r], from, to), full: false }
      }
    }
    if (toast) {
      const note = ` ${toast.text} `
      const pad = Math.max(0, cols - 1 - note.length - stripAnsi(rows[0].text).length)
      rows[0] = { text: `${rows[0].text}${' '.repeat(pad)}${ESC}[7m${note}${ESC}[0m`, full: false }
    }
    const frame = rows.map((r) => (r.full ? r.text : `${r.text}${ESC}[K`))
    let s = `${ESC}[?2026h${ESC}[?25l`
    for (let r = 0; r < frame.length; r++) if (frame[r] !== prev[r]) s += `${ESC}[${r + 1};1H${ESC}[0m${frame[r]}`
    const cur = view.cursor
    if (overlayFrame && overlayLines.length) {
      const skipped = overlayFrame.lines.length - overlayLines.length
      if (overlayFrame.cursor.row >= skipped) s += `${ESC}[${height - overlayLines.length + overlayFrame.cursor.row - skipped + 1};${overlayFrame.cursor.col + 1}H${ESC}[?25h`
    } else if (cur && view.below === 0) s += `${ESC}[${head.length + cur.row + 1};${cur.col + 1}H${ESC}[?25h`
    s += `${ESC}[?2026l`
    prev = frame
    realWrite(s)
  }

  const schedule = (): void => {
    if (!timer && !closed) timer = setTimeout(draw, 16)
  }

  const capture = (stream: NodeJS.WriteStream): (() => void) => {
    const original = stream.write
    stream.write = ((chunk: string | Uint8Array, enc?: unknown, cb?: unknown): boolean => {
      term.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'))
      schedule()
      const done = typeof enc === 'function' ? enc : cb
      if (typeof done === 'function') process.nextTick(done as () => void)
      return true
    }) as Write
    return () => {
      stream.write = original
    }
  }

  const scrollBy = (actions: ScrollAction[]): void => {
    const page = Math.max(1, (out.rows || 24) - 10)
    for (const a of actions) offset = Math.max(0, offset + ('lines' in a ? a.lines : a.pages * page))
    sel = null // it was in screen cells, and the text under them just moved
    draw()
  }

  const showToast = (text: string): void => {
    if (toast) clearTimeout(toast.timer)
    toast = {
      text,
      timer: setTimeout(() => {
        toast = null
        schedule()
      }, 1800)
    }
    schedule()
  }

  /** OSC 52 for the terminal (Windows Terminal, iTerm2, kitty, WezTerm…) and the system tool. */
  const copy = (text: string): void => {
    if (!text) return
    realWrite(`${ESC}]52;c;${Buffer.from(text, 'utf-8').toString('base64')}\x07`)
    nativeCopy(text)
    const n = [...text].length
    showToast(`✓ Copied ${n} character${n === 1 ? '' : 's'}`)
  }

  const onMouse = (actions: MouseAction[]): void => {
    for (const m of actions) {
      const frame = overlay?.() ?? null
      let compactHead = header(false)
      if ((out.rows || 24) - compactHead.length - (frame?.lines.length ?? 0) < MIN_VIEW_ROWS) compactHead = header(true)
      const visibleOverlayRows = Math.min(frame?.lines.length ?? 0, Math.max(0, (out.rows || 24) - compactHead.length - 1))
      const overlayTop = (out.rows || 24) - visibleOverlayRows
      if (m.type !== 'right' && frame && ((m.type === 'down' && m.row >= overlayTop) || overlayDragging)) {
        if (m.type === 'down') overlayDragging = true
        frame.onMouse(m.type, m.row - overlayTop + Math.max(0, frame.lines.length - visibleOverlayRows), m.col)
        if (m.type === 'up') overlayDragging = false
        continue
      }
      const at = { row: m.row, col: m.col }
      if (m.type === 'down') {
        sel = { a: at, b: at }
        dragging = true
      } else if (m.type === 'drag' && dragging && sel) sel.b = at
      else if (m.type === 'up' && dragging && sel) {
        dragging = false
        sel.b = at
        // A click without a drag only clears.
        if (sel.a.row === sel.b.row && sel.a.col === sel.b.col) sel = null
        else copy(selectedText(plain, sel.a, sel.b))
      } else if (m.type === 'right') {
        sel = null
        void nativePaste().then((text) => {
          if (text && stdin.listenerCount('data') > 0) realEmit('data', Buffer.from(`\x1b[200~${text}\x1b[201~`, 'utf-8'))
        })
      }
    }
    draw()
  }

  // stdin stays raw and flowing the whole time — the wheel works while a tool runs — so the
  // widgets' own setRawMode(false)/pause() are no-ops until close.
  const realSetRawMode = stdin.setRawMode.bind(stdin)
  const realPause = stdin.pause.bind(stdin)
  const realEmit = stdin.emit.bind(stdin)
  stdin.setRawMode = ((): NodeJS.ReadStream => stdin) as unknown as typeof stdin.setRawMode
  stdin.pause = ((): NodeJS.ReadStream => stdin) as typeof stdin.pause
  stdin.emit = ((event: string | symbol, ...args: unknown[]): boolean => {
    if (event !== 'data') return realEmit(event, ...args)
    const chunk = args[0]
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf-8')
    const { rest, scroll, mouse } = takeScrollInput(text)
    if (scroll.length) scrollBy(scroll)
    if (mouse.length) onMouse(mouse)
    if (!rest) return true
    // With text selected, Ctrl+C copies it instead of interrupting; any other key drops it.
    if (sel && !dragging) {
      if (rest === '\u0003') {
        copy(selectedText(plain, sel.a, sel.b))
        sel = null
        schedule()
        return true
      }
      sel = null
      schedule()
    }
    if (offset > 0) {
      offset = 0 // typing jumps back to the end
      schedule()
    }
    // No widget listening (something is running): Esc or Ctrl+C stops it — the signal raw
    // mode swallowed.
    if (stdin.listenerCount('data') === 0) {
      if ((rest === ESC || rest.includes('\u0003')) && process.listenerCount('SIGINT') > 0) process.emit('SIGINT')
      return true
    }
    return realEmit('data', typeof chunk === 'string' ? rest : Buffer.from(rest, 'utf-8'))
  }) as typeof stdin.emit

  const restoreOut = capture(out)
  const restoreErr = capture(err)
  const onResize = (): void => {
    prev = []
    realWrite(`${ESC}[2J`)
    draw()
  }
  out.on('resize', onResize)

  // Alternate screen, mouse reporting with drags (SGR encoding), cleared.
  realWrite(`${ESC}[?1049h${ESC}[?2004h${ESC}[?1000h${ESC}[?1002h${ESC}[?1006h${ESC}[2J`)
  realSetRawMode(true)
  stdin.resume()
  draw()

  const close = (): void => {
    if (closed) return
    closed = true
    if (timer) clearTimeout(timer)
    if (toast) clearTimeout(toast.timer)
    out.off('resize', onResize)
    process.off('exit', close)
    restoreOut()
    restoreErr()
    stdin.setRawMode = realSetRawMode as typeof stdin.setRawMode
    stdin.pause = realPause as typeof stdin.pause
    stdin.emit = realEmit as typeof stdin.emit
    realWrite(`${ESC}[?2026l${ESC}[?2004l${ESC}[?1006l${ESC}[?1002l${ESC}[?1000l${ESC}[0m${ESC}[?25h${ESC}[?1049l`)
    realSetRawMode(false)
    realPause()
  }
  process.on('exit', close)
  const clear = (): void => {
    term = new Term(() => out.columns || 80)
    offset = 0
    sel = null
    dragging = false
    prev = []
    realWrite(`${ESC}[2J`)
    draw()
  }
  const setOverlay = (render: (() => InputOverlay | null) | null): void => {
    overlay = render
    schedule()
  }
  return { refresh: schedule, clear, setOverlay, close }
}
