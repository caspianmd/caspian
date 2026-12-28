import { StringDecoder } from 'node:string_decoder'
import { charWidth } from './textWidth.js'
import { cyan, dim } from './ui.js'

/**
 * The interactive session's input box, Claude Code style:
 *
 *   ────────────────────────────────
 *   ❯ fix the flaky login test▌
 *   ────────────────────────────────
 *     ⏵⏵ edits only (shift+tab: allow shell) · Claude Code · …
 *
 * Typing a /command shows its format above the box (`hints`), like Claude Code's:
 *
 *   /use <tool|auto>   every request on one tool
 *   ────────────────────────────────
 *   ❯ /us▌
 *
 * A small line editor in raw mode — ←/→, Shift+←/→ and Shift+Home/End to select, Home/End
 * (Ctrl+A/E), Backspace/Delete, Ctrl+U/K/W,
 * ↑/↓ history, Shift+Tab hook, Ctrl+C clears (twice on an empty box quits), Ctrl+D quits.
 * Long input wraps inside the box; pasted line breaks are preserved.
 */

export const ESC = '\x1b'
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
export const visibleLength = (s: string): number => s.replace(ANSI, '').length

export function rule(cols: number): string {
  return dim('─'.repeat(Math.max(10, cols)))
}

/** Cuts styled text to `max` visible characters (styles may be cut short — the line ends with a reset). */
export function clip(s: string, max: number): string {
  if (visibleLength(s) <= max) return s
  let out = ''
  let seen = 0
  for (let i = 0; i < s.length && seen < max; ) {
    ANSI.lastIndex = i
    const m = ANSI.exec(s)
    if (m && m.index === i) {
      out += m[0]
      i += m[0].length
    } else {
      out += s[i++]
      seen++
    }
  }
  return `${out}\x1b[0m`
}

export interface EditorState {
  text: string
  cursor: number
  anchor?: number
}

/** Applies one key (or pasted run of text) to the editor. Returns what the caller must do. */
export function editKey(
  s: EditorState,
  key: string
): EditorState & { action?: 'submit' | 'interrupt' | 'eof' | 'up' | 'down' | 'shiftTab' | 'tab' } {
  const { text, cursor } = s
  const selected = s.anchor !== undefined && s.anchor !== cursor
  const start = selected ? Math.min(s.anchor!, cursor) : cursor
  const end = selected ? Math.max(s.anchor!, cursor) : cursor
  const removeSelection = (): EditorState => ({ text: text.slice(0, start) + text.slice(end), cursor: start })
  const move = (to: number, extend: boolean): EditorState => ({ text, cursor: to, ...(extend ? { anchor: s.anchor ?? cursor } : {}) })
  const pasted = key.startsWith(`${ESC}[200~`)
  if (pasted) key = key.slice(6, -6)
  if (!pasted) switch (key) {
    case '\r':
    case '\n':
      return { ...s, action: 'submit' }
    case '\u0003':
      return { ...s, action: 'interrupt' }
    case '\u0004':
      return selected ? removeSelection() : text ? { text: text.slice(0, cursor) + text.slice(cursor + 1), cursor } : { ...s, action: 'eof' }
    case '\u007f':
    case '\b':
      return selected ? removeSelection() : cursor ? { text: text.slice(0, cursor - 1) + text.slice(cursor), cursor: cursor - 1 } : s
    case `${ESC}[1;2D`:
      return move(Math.max(0, cursor - 1), true)
    case `${ESC}[1;2C`:
      return move(Math.min(text.length, cursor + 1), true)
    case `${ESC}[1;2H`:
    case `${ESC}[7;2~`:
      return move(0, true)
    case `${ESC}[1;2F`:
    case `${ESC}[8;2~`:
      return move(text.length, true)
    case `${ESC}[3~`:
      return selected ? removeSelection() : { text: text.slice(0, cursor) + text.slice(cursor + 1), cursor }
    case `${ESC}[D`:
    case `${ESC}OD`:
    case '\u0002':
      return move(Math.max(0, cursor - 1), false)
    case '\t':
      return { ...s, action: 'tab' }
    case `${ESC}[C`:
    case `${ESC}OC`:
    case '\u0006':
      // On an empty box, → takes the suggestion, like Tab.
      return text ? move(Math.min(text.length, cursor + 1), false) : { ...s, action: 'tab' }
    case `${ESC}[H`:
    case `${ESC}OH`:
    case `${ESC}[1~`:
    case '\u0001':
      return move(0, false)
    case `${ESC}[F`:
    case `${ESC}OF`:
    case `${ESC}[4~`:
    case '\u0005':
      return move(text.length, false)
    case '\u0015': // Ctrl+U: delete to start
      return selected ? removeSelection() : { text: text.slice(cursor), cursor: 0 }
    case '\u000b': // Ctrl+K: delete to end
      return selected ? removeSelection() : { text: text.slice(0, cursor), cursor }
    case '\u0017': {
      // Ctrl+W: delete the word before the cursor
      if (selected) return removeSelection()
      const before = text.slice(0, cursor).replace(/\S+\s*$/, '')
      return { text: before + text.slice(cursor), cursor: before.length }
    }
    case `${ESC}[A`:
    case `${ESC}OA`:
      return { ...s, action: 'up' }
    case `${ESC}[B`:
    case `${ESC}OB`:
      return { ...s, action: 'down' }
    case `${ESC}[Z`:
      return { ...s, action: 'shiftTab' }
  }
  if (!pasted && key.startsWith(ESC)) return s // some other escape sequence — ignore
  // Normalize pasted line endings, preserving newlines and dropping other control characters.
  const insert = key.replace(/\r\n|\r/g, '\n').replace(/\t/g, ' ').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
  if (!insert) return s
  if (selected) return { text: text.slice(0, start) + insert + text.slice(end), cursor: start + insert.length }
  return { text: text.slice(0, cursor) + insert + text.slice(cursor), cursor: cursor + insert.length }
}

/** Splits one stdin chunk into keys: escape sequences whole, a paste as one run of text. */
export function splitKeys(chunk: string): string[] {
  const keys: string[] = []
  let textRun = ''
  const flush = (): void => {
    if (textRun) keys.push(textRun === '\n' ? `${ESC}[200~${textRun}${ESC}[201~` : textRun)
    textRun = ''
  }
  for (let i = 0; i < chunk.length; ) {
    const ch = chunk[i]
    if (ch === ESC) {
      flush()
      const m = /^\x1b(\[<\d+;\d+;\d+[Mm]|\[[0-9;]*[~A-Za-z]|O[A-Za-z])/.exec(chunk.slice(i))
      const seq = m ? m[0] : ESC
      keys.push(seq)
      i += seq.length
    } else if (ch < ' ' || ch === '\x7f') {
      // Unbracketed multi-character pastes preserve even a trailing newline; Enter alone submits.
      const isPasteBreak = (ch === '\r' || ch === '\n') && chunk.length > 1 && !/^[\r\n]+$/.test(chunk) && !chunk.includes(ESC)
      if (ch === '\t' && chunk.length > 1) {
        textRun += ' ' // a tab inside a paste is spacing; the Tab key alone fills the suggestion
      } else if (isPasteBreak) {
        textRun += '\n'
        if (ch === '\r' && chunk[i + 1] === '\n') i++
      } else {
        flush()
        keys.push(ch)
      }
      i++
    } else {
      textRun += ch
      i++
    }
  }
  flush()
  return keys
}

/** Buffers bracketed pastes across stdin chunks, including split delimiter sequences. */
export function createKeyDecoder(): (chunk: string, flushEscape?: boolean) => string[] {
  let pending = ''
  const start = `${ESC}[200~`
  const end = `${ESC}[201~`
  return (chunk, flushEscape = false) => {
    pending += chunk
    const keys: string[] = []
    while (pending) {
      if (pending.startsWith(start)) {
        const stop = pending.indexOf(end, start.length)
        if (stop < 0) break
        keys.push(pending.slice(0, stop + end.length))
        pending = pending.slice(stop + end.length)
        continue
      }
      const pasteAt = pending.indexOf(start)
      if (pasteAt >= 0) {
        keys.push(...splitKeys(pending.slice(0, pasteAt)))
        pending = pending.slice(pasteAt)
        continue
      }
      let held = 0
      for (let n = flushEscape ? 2 : 1; n < start.length; n++) {
        if (pending.endsWith(start.slice(0, n))) held = n
      }
      keys.push(...splitKeys(pending.slice(0, pending.length - held)))
      pending = held ? pending.slice(-held) : ''
      break
    }
    return keys
  }
}

export interface InputRow {
  text: string
  start: number
  end: number
}

/** Visual rows retain source offsets for cursor placement and mouse selection. */
export function wrapInput(text: string, width: number): InputRow[] {
  width = Math.max(2, width)
  const rows: InputRow[] = []
  let start = 0
  let col = 0
  let i = 0
  for (const ch of text) {
    if (ch === '\n') {
      rows.push({ text: text.slice(start, i), start, end: i })
      i++
      start = i
      col = 0
      continue
    }
    const w = charWidth(ch)
    if (col + w > width) {
      rows.push({ text: text.slice(start, i), start, end: i })
      start = i
      col = 0
    }
    col += w
    i += ch.length
  }
  rows.push({ text: text.slice(start), start, end: text.length })
  // A cursor at the right edge needs its own continuation row.
  if (col === width) rows.push({ text: '', start: text.length, end: text.length })
  return rows
}

export function inputCursor(rows: InputRow[], cursor: number): { row: number; col: number } {
  let row = rows.length - 1
  while (row > 0 && rows[row].start > cursor) row--
  let col = 0
  for (const ch of rows[row].text.slice(0, cursor - rows[row].start)) col += charWidth(ch)
  return { row, col }
}

export function inputOffset(row: InputRow, col: number): number {
  let offset = row.start
  let cells = 0
  for (const ch of row.text) {
    const w = charWidth(ch)
    if (cells + w > col) break
    cells += w
    offset += ch.length
  }
  return offset
}

export interface InputBoxOptions {
  placeholder: string
  /** Text already in the box, cursor at its end — e.g. a request that was just stopped. */
  initial?: string
  /** What Tab (or →) fills into an empty box — the request the placeholder suggests. */
  suggestion?: string
  /** The line under the box — recomputed on every draw, so it reflects toggles. */
  status: () => string
  /** Earlier inputs, oldest first — ↑/↓ walk them. */
  history: string[]
  onShiftTab?: () => void
  /** Styles the visible input — e.g. colouring a command keyword. Must not change its length. */
  highlight?: (text: string) => string
  /** Lines shown above the box for what's typed so far — e.g. the format of a /command. */
  hints?: (text: string) => string[]
  /** Whole-line completions for what's typed, best first. The first shows greyed after the
   *  cursor; Tab fills it, Tab again the next (wrapping); → at the end takes the grey text. */
  complete?: (text: string) => string[]
  /** Draw the editor as a fixed full-screen overlay so output can continue above it. */
  overlay?: (frame: InputOverlay | null) => void
  refreshOverlay?: () => void
  onEscape?: () => void
  onRedrawReady?: (redraw: () => void) => void
  onCloseReady?: (close: () => void) => void
}

export interface InputOverlay {
  lines: string[]
  cursor: { row: number; col: number }
  onMouse: (type: 'down' | 'drag' | 'up' | 'right', row: number, col: number) => void
}

/**
 * Completions for `text`: while the command is typed ("/u"), every command starting with it.
 * Once it's a whole command that takes values ("/use", "/use ", "/use g"), its values that start
 * with what's typed: "/use claude", "/use codex", … Case-insensitive; nothing for requests.
 */
export function commandCompletions(text: string, specs: readonly CommandSpec[], argValues: Readonly<Record<string, readonly string[]>>): string[] {
  const m = /^(\/\S*)(?:(\s+)(\S*))?$/.exec(text)
  if (!m) return []
  const word = m[1].toLowerCase()
  const values = argValues[word] ?? []
  if (m[2] === undefined && !values.length) return specs.filter((c) => c.name.startsWith(word)).map((c) => c.name)
  const typed = (m[3] ?? '').toLowerCase()
  return values.filter((v) => v.toLowerCase().startsWith(typed)).map((v) => `${m[1]}${m[2] ?? ' '}${v}`)
}

/** The grey text after the cursor: the rest of the first completion, when it continues what's typed. */
export function ghostText(text: string, completions: readonly string[]): string {
  const first = completions[0]
  return first && first.length > text.length && first.toLowerCase().startsWith(text.toLowerCase()) ? first.slice(text.length) : ''
}

export interface CommandSpec {
  /** "/use" */
  name: string
  /** "<tool|auto>" — empty when it takes nothing. */
  args: string
  description: string
}

/** Most hint lines shown at once; the rest are summed up in a last line. */
export const MAX_HINTS = 8

/**
 * The hint lines for `text`: while the first word is being typed ("/u"), every command that
 * starts with it; once it's complete and followed by a space ("/use cl"), just that command's
 * format. Nothing for ordinary requests. Aligned, command in `color`, the rest dim.
 */
export function commandHints(text: string, specs: readonly CommandSpec[], color: (s: string) => string, max = MAX_HINTS): string[] {
  const m = /^(\/\S*)(\s?)/.exec(text)
  if (!m) return []
  const word = m[1].toLowerCase()
  const matches = m[2] ? specs.filter((c) => c.name === word) : specs.filter((c) => c.name.startsWith(word))
  if (!matches.length) return []
  const shown = matches.slice(0, matches.length > max ? max - 1 : max)
  const width = Math.max(...shown.map((c) => c.name.length + (c.args ? c.args.length + 1 : 0)))
  const lines = shown.map((c) => {
    const usage = c.args ? `${c.name} ${c.args}` : c.name
    return `  ${color(c.name)}${dim(usage.slice(c.name.length).padEnd(width - c.name.length))}   ${dim(c.description)}`
  })
  if (shown.length < matches.length) lines.push(dim(`  … ${matches.length - shown.length} more — keep typing`))
  return lines
}

/** Colours `text`'s leading keyword when it's one of `keywords` ("/settings", "exit", …): the
 *  word must be complete, so "/set" stays plain. A /command may take arguments after it; a bare
 *  word like "exit" only counts on its own — "exit the loop early" is a request, not a command. */
export function highlightKeyword(text: string, keywords: ReadonlySet<string>, color: (s: string) => string): string {
  const m = /^(\S+)(\s.*)?$/s.exec(text)
  if (!m || !keywords.has(m[1].toLowerCase())) return text
  if (!m[1].startsWith('/') && m[2]?.trim()) return text
  return color(m[1]) + (m[2] ?? '')
}

/** Shows the box and edits a wrapped, multiline request. The submitted text, or null to quit. */
export function readInputBox(o: InputBoxOptions): Promise<string | null> {
  const out = process.stdout
  const stdin = process.stdin
  let state: EditorState = { text: o.initial ?? '', cursor: (o.initial ?? '').length }
  let histIndex = o.history.length
  let draft = ''
  let firstRow = 0
  let cursorRow = 0
  let drawnCursorRow = 0
  let visibleRows: InputRow[] = []
  const decodeKeys = createKeyDecoder()
  const decoder = new StringDecoder('utf8')
  let armedExit = false
  let armTimer: NodeJS.Timeout | null = null
  let escapeTimer: NodeJS.Timeout | null = null
  let drawn = false
  /** Hint lines above the box at the last draw — how far up the next draw starts. */
  let hintRows = 0
  /** Tab cycling: the completions of the text Tab was first pressed on, the one filled in now,
   *  and the text that left — any other edit ends the cycle. */
  let cycle: { options: string[]; index: number; filled: string } | null = null
  let inputRow: number | null = null
  let mouseSelecting = false
  let mouseAnchor = 0

  const ghostOf = (): string => (state.text && o.complete ? ghostText(state.text, o.complete(state.text)) : '')

  /** Tab: the next completion when still cycling, else the first completion of what's typed;
   *  on an empty box with nothing to complete, the placeholder's suggestion. */
  const tab = (): void => {
    // One option has nothing to cycle to: complete afresh (e.g. "/us" → "/use", then its values).
    if (cycle && state.text === cycle.filled && cycle.options.length > 1) {
      cycle.index = (cycle.index + 1) % cycle.options.length
    } else {
      const options = state.text && o.complete ? o.complete(state.text) : []
      if (!options.length) {
        cycle = null
        if (!state.text && o.suggestion) state = { text: o.suggestion, cursor: o.suggestion.length }
        return
      }
      cycle = { options, index: 0, filled: '' }
    }
    const text = cycle.options[cycle.index]
    cycle.filled = text
    state = { text, cursor: text.length }
  }

  const cols = (): number => out.columns || 80

  const moveVertical = (direction: number): boolean => {
    const rows = wrapInput(state.text, Math.max(2, cols() - 3))
    const cursor = inputCursor(rows, state.cursor)
    const target = rows[cursor.row + direction]
    if (!target) return false
    let offset = inputOffset(target, cursor.col)
    // At a soft wrap the end offset belongs to the next row; stay on the target row.
    if (offset === target.end && rows[cursor.row + direction + 1]?.start === target.end && target.text) {
      offset -= [...target.text].at(-1)!.length
    }
    state = { text: state.text, cursor: offset }
    return true
  }

  const draw = (): void => {
    const width = cols()
    const avail = Math.max(2, width - 3) // prompt prefix plus a column for the cursor
    const rows = wrapInput(state.text, avail)
    const cursor = inputCursor(rows, state.cursor)
    const maxRows = Math.max(1, Math.floor((out.rows || 24) / 2) - 3)
    firstRow = Math.max(0, Math.min(firstRow, rows.length - maxRows))
    if (cursor.row < firstRow) firstRow = cursor.row
    if (cursor.row >= firstRow + maxRows) firstRow = cursor.row - maxRows + 1
    visibleRows = rows.slice(firstRow, firstRow + maxRows)
    cursorRow = cursor.row - firstRow
    const selStart = state.anchor === undefined ? state.cursor : Math.min(state.anchor, state.cursor)
    const selEnd = state.anchor === undefined ? state.cursor : Math.max(state.anchor, state.cursor)
    const inputLines = visibleRows.map((row, index) => {
      const lo = Math.max(selStart, row.start) - row.start
      const hi = Math.min(selEnd, row.end) - row.start
      let styled = row.text
      if (!state.text) styled = dim(o.placeholder.slice(0, avail))
      else if (lo < hi) styled = `${row.text.slice(0, lo)}${ESC}[7m${row.text.slice(lo, hi)}${ESC}[27m${row.text.slice(hi)}`
      else if (row.start === 0 && o.highlight) styled = o.highlight(row.text)
      if (row.end === state.text.length && state.cursor === state.text.length && state.anchor === undefined) {
        const used = [...row.text].reduce((n, ch) => n + charWidth(ch), 0)
        styled += dim(clip(ghostOf(), Math.max(0, avail - used)))
      }
      return `${firstRow + index === 0 ? cyan('\u276f') : ' '} ${styled}`
    })
    const status = armedExit ? dim('  Press Ctrl+C again to exit') : clip(o.status(), width - 1)

    const hints = (o.hints?.(state.text) ?? []).slice(0, Math.max(0, Math.floor((out.rows || 24) / 2) - 3 - visibleRows.length)).map((h) => clip(h, width - 1))

    if (o.overlay) {
      o.overlay({
        lines: [...hints, rule(width), ...inputLines, rule(width), status],
        cursor: { row: hints.length + 1 + cursorRow, col: 2 + cursor.col },
        onMouse: (type, row, col) => {
          const input = visibleRows[row - hints.length - 1]
          if (!input) {
            if (type === 'up') mouseSelecting = false
            return
          }
          const at = inputOffset(input, Math.max(0, col - 2))
          if (type === 'down') {
            mouseSelecting = true
            mouseAnchor = at
            state = { text: state.text, cursor: at }
          } else if (type === 'drag' && mouseSelecting) state = { text: state.text, cursor: at, anchor: mouseAnchor }
          else if (type === 'up' && mouseSelecting) {
            state = at === mouseAnchor ? { text: state.text, cursor: at } : { text: state.text, cursor: at, anchor: mouseAnchor }
            mouseSelecting = false
          }
          draw()
        }
      })
      o.refreshOverlay?.()
      drawn = true
      return
    }

    // From the input line back to the first hint line (or the top rule).
    if (drawn) out.write(`${ESC}[${1 + hintRows + drawnCursorRow}A\r${ESC}[J`)
    out.write(`${hints.map((h) => `${h}\n`).join('')}${rule(width)}\n${inputLines.join('\n')}\n${rule(width)}\n${status}`)
    hintRows = hints.length
    drawnCursorRow = cursorRow
    // Back up to the input line, onto the cursor.
    out.write(`${ESC}[${inputLines.length + 1 - cursorRow}A\r${ESC}[${2 + cursor.col}C`)
    out.write(`${ESC}[6n`)
    drawn = true
  }

  /** Removes the box (and its hints), leaving the cursor where the first of them was. */
  const erase = (): void => {
    if (o.overlay) {
      o.overlay(null)
      o.refreshOverlay?.()
      drawn = false
      hintRows = 0
      return
    }
    if (drawn) out.write(`${ESC}[${1 + hintRows + drawnCursorRow}A\r${ESC}[J`)
    drawn = false
    hintRows = 0
  }

  return new Promise((resolve) => {
    const done = (value: string | null): void => {
      stdin.off('data', onData)
      out.off('resize', draw)
      if (armTimer) clearTimeout(armTimer)
      if (escapeTimer) clearTimeout(escapeTimer)
      if (!o.overlay) out.write(`${ESC}[?2004l`)
      if (!o.overlay) out.write(`${ESC}[?1002l${ESC}[?1006l`)
      stdin.setRawMode(false)
      stdin.pause()
      erase()
      o.onCloseReady?.(() => undefined)
      resolve(value)
    }

    const onData = (buf: Buffer): void => {
      if (escapeTimer) clearTimeout(escapeTimer)
      // Give a lone Escape time to become a split paste delimiter.
      if (buf.length) escapeTimer = setTimeout(() => onData(Buffer.alloc(0)), 25)
      for (const key of decodeKeys(decoder.write(buf), buf.length === 0)) {
        if (key === ESC && o.onEscape) {
          o.onEscape()
          continue
        }
        const position = /^\x1b\[(\d+);\d+R$/.exec(key)
        if (position) {
          inputRow = Number(position[1]) - cursorRow
          continue
        }
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(key)
        if (mouse) {
          const button = Number(mouse[1])
          const col = Number(mouse[2])
          const row = Number(mouse[3])
          const release = mouse[4] === 'm'
          if (inputRow !== null && row >= inputRow && row < inputRow + visibleRows.length && col >= 3 && (button & 3) === 0) {
            const at = inputOffset(visibleRows[row - inputRow], col - 3)
            if (!release && !(button & 32)) {
              mouseSelecting = true
              mouseAnchor = at
              state = { text: state.text, cursor: at }
            } else if (!release && mouseSelecting) {
              state = { text: state.text, cursor: at, anchor: mouseAnchor }
            } else if (release && mouseSelecting) {
              state = at === mouseAnchor
                ? { text: state.text, cursor: at }
                : { text: state.text, cursor: at, anchor: mouseAnchor }
              mouseSelecting = false
            }
            draw()
          } else if (release) mouseSelecting = false
          continue
        }
        // → at the end of the line takes the grey completion.
        if ((key === `${ESC}[C` || key === `${ESC}OC` || key === '\u0006') && state.text && state.cursor === state.text.length) {
          const ghost = ghostOf()
          if (ghost) {
            state = { text: state.text + ghost, cursor: state.text.length + ghost.length }
            cycle = null
            continue
          }
        }
        const next = editKey(state, key)
        if (next.action !== 'interrupt' && armedExit) {
          armedExit = false
          if (armTimer) clearTimeout(armTimer)
        }
        switch (next.action) {
          case 'submit':
            return done(state.text)
          case 'eof':
            return done(null)
          case 'interrupt':
            if (state.text) {
              state = { text: '', cursor: 0 }
            } else if (armedExit) {
              return done(null)
            } else {
              armedExit = true
              armTimer = setTimeout(() => {
                armedExit = false
                draw()
              }, 2000)
            }
            break
          case 'up':
            if (moveVertical(-1)) break
            if (histIndex > 0) {
              if (histIndex === o.history.length) draft = state.text
              histIndex--
              state = { text: o.history[histIndex], cursor: o.history[histIndex].length }
            }
            break
          case 'down':
            if (moveVertical(1)) break
            if (histIndex < o.history.length) {
              histIndex++
              const t = histIndex === o.history.length ? draft : o.history[histIndex]
              state = { text: t, cursor: t.length }
            }
            break
          case 'shiftTab':
            o.onShiftTab?.()
            break
          case 'tab':
            tab()
            break
          default:
            state = { text: next.text, cursor: next.cursor, ...(next.anchor === undefined ? {} : { anchor: next.anchor }) }
        }
      }
      draw()
    }

    o.onRedrawReady?.(draw)
    o.onCloseReady?.(() => done(null))
    draw()
    out.on('resize', draw)
    stdin.setRawMode(true)
    if (!o.overlay) out.write(`${ESC}[?2004h`)
    if (!o.overlay) out.write(`${ESC}[?1002h${ESC}[?1006h`)
    stdin.resume()
    stdin.on('data', onData)
  })
}
