import assert from 'node:assert/strict'
import { test } from 'node:test'
import { charWidth, selectedText, takeScrollInput, Term, viewOf } from '../src/screen.js'

const plain = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
const text = (t: Term): string[] => t.lines.map((l) => l.cells.join(''))
const shown = (t: Term, cols: number, height: number, offset = 0): string[] => viewOf(t, cols, height, offset).rows.map((r) => plain(r.text))

/** The input box's draw, as prompt.ts writes it. */
function drawBox(t: Term, input: string, first: boolean): void {
  if (!first) t.write('\x1b[1A\r\x1b[J')
  t.write(`${'─'.repeat(20)}\n❯ ${input}\n${'─'.repeat(20)}\n  status`)
  t.write(`\x1b[2A\r\x1b[${2 + input.length}C`)
}

test('Term: redrawing the input box in place leaves one box, cursor on the input', () => {
  const t = new Term()
  t.write('earlier reply\n\n')
  drawBox(t, '', true)
  drawBox(t, 'fix', false)
  drawBox(t, 'fix it', false)
  assert.deepEqual(text(t), ['earlier reply', '', '─'.repeat(20), '❯ fix it', '─'.repeat(20), '  status'])
  assert.deepEqual([t.cy, t.cx], [3, 8])
  // Erasing it (submit) takes it away completely.
  t.write('\x1b[1A\r\x1b[J')
  assert.deepEqual(text(t), ['earlier reply', '', ''])
})

test('Term: a select menu redraws over itself, then collapses to its answer', () => {
  const t = new Term()
  const menu = (i: number): void => ['Run', 'Cancel'].forEach((o, k) => t.write(`\r\x1b[K${k === i ? '❯' : ' '} ${o}\n`))
  t.write('? Run this change?\n\x1b[?25l')
  menu(0)
  t.write('\x1b[2A')
  menu(1)
  assert.equal(t.cursorVisible, false)
  t.write('\x1b[3A\r\x1b[J? Run this change? Cancel\n\x1b[?25h')
  assert.deepEqual(text(t), ['? Run this change? Cancel', ''])
  assert.equal(t.cursorVisible, true)
})

test('Term: spinners rewrite one line; styles survive; split escape sequences are joined', () => {
  const t = new Term()
  t.write('\r⠋ Triage\x1b[K')
  t.write('\r⠙ Triage 3s\x1b[K')
  t.write('\r\x1b[K')
  t.write('\x1b[3')
  t.write('6mteal\x1b[39m plain')
  assert.deepEqual(text(t), ['teal plain'])
  const row = viewOf(t, 80, 5, 0).rows[0].text
  assert.match(row, /\x1b\[36mteal\x1b\[0m plain/)
})

test('viewOf: wraps at the window width, so a resize just re-wraps', () => {
  const t = new Term()
  t.write('abcdefghij\nxy')
  assert.deepEqual(shown(t, 20, 5), ['abcdefghij', 'xy'])
  assert.deepEqual(shown(t, 4, 5), ['abcd', 'efgh', 'ij', 'xy'])
  assert.deepEqual(viewOf(t, 4, 5, 0).cursor, { row: 3, col: 2 })
  // Wide characters take two columns and wrap whole.
  const w = new Term()
  w.write('日本語x')
  assert.deepEqual(shown(w, 5, 5), ['日本', '語x'])
  assert.equal(charWidth('日'), 2)
  assert.equal(charWidth('a'), 1)
})

test('Term wraps at the width of the moment, and drawing reflows it at a new width', () => {
  let cols = 5
  const t = new Term(() => cols)
  t.write('abcdefgh\n')
  assert.deepEqual(text(t), ['abcde', 'fgh', ''])
  assert.deepEqual([t.lines[0].cont, t.lines[1].cont], [false, true])
  // A full row followed by \n doesn't add an empty row.
  t.write('12345\nz')
  assert.deepEqual(text(t), ['abcde', 'fgh', '12345', 'z'])
  cols = 20
  assert.deepEqual(shown(t, 20, 10), ['abcdefgh', '12345', 'z'])
  assert.deepEqual(shown(t, 3, 10), ['abc', 'def', 'gh', '123', '45', 'z'])
})

test('Term: readline-style redraw over a wrapped prompt stays on its own lines', () => {
  const t = new Term(() => 10)
  t.write('kept\n')
  t.write('edit> a long refined prompt') // wraps over three rows
  // readline: back to the prompt's first row and column, clear down, redraw.
  t.write('\x1b[2A\x1b[1G\x1b[0J')
  t.write('edit> short')
  assert.deepEqual(text(t), ['kept', 'edit> shor', 't'])
  assert.deepEqual(shown(t, 40, 5), ['kept', 'edit> short'])
})

test('viewOf: follows the end, scrolls back, clamps at the top', () => {
  const t = new Term()
  t.write(Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'))
  assert.deepEqual(shown(t, 20, 3), ['line 7', 'line 8', 'line 9'])
  const up = viewOf(t, 20, 3, 4)
  assert.deepEqual(up.rows.map((r) => r.text), ['line 3', 'line 4', 'line 5'])
  assert.equal(up.below, 4)
  assert.equal(up.cursor, null) // the cursor's line is below the window
  const top = viewOf(t, 20, 3, 999)
  assert.deepEqual(top.rows.map((r) => r.text), ['line 0', 'line 1', 'line 2'])
  assert.equal(top.below, 7)
})

test('takeScrollInput: wheel, paging keys, clicks and drags come out, everything else stays', () => {
  assert.deepEqual(takeScrollInput('\x1b[<64;10;5M'), { rest: '', scroll: [{ lines: 3 }], mouse: [] })
  assert.deepEqual(takeScrollInput('\x1b[<65;10;5M\x1b[<0;3;4M\x1b[<32;6;4M\x1b[<0;6;4m'), {
    rest: '',
    scroll: [{ lines: -3 }],
    mouse: [
      { type: 'down', row: 3, col: 2 },
      { type: 'drag', row: 3, col: 5 },
      { type: 'up', row: 3, col: 5 }
    ]
  })
  assert.deepEqual(takeScrollInput('\x1b[<2;1;1M').mouse, [{ type: 'right', row: 0, col: 0 }])
  assert.deepEqual(takeScrollInput('a\x1b[5~b\x1b[1;2B'), { rest: 'ab', scroll: [{ pages: 1 }, { lines: -1 }], mouse: [] })
  assert.deepEqual(takeScrollInput('\x1b[A\t'), { rest: '\x1b[A\t', scroll: [], mouse: [] })
})

test('selectedText: one row, several rows, either drag direction, wide characters', () => {
  const rows = ['hello world', 'second line   ', 'third']
  assert.equal(selectedText(rows, { row: 0, col: 6 }, { row: 0, col: 10 }), 'world')
  assert.equal(selectedText(rows, { row: 0, col: 6 }, { row: 2, col: 2 }), 'world\nsecond line\nthi')
  assert.equal(selectedText(rows, { row: 2, col: 2 }, { row: 0, col: 6 }), 'world\nsecond line\nthi')
  assert.equal(selectedText(['日本語 ok'], { row: 0, col: 2 }, { row: 0, col: 5 }), '本語')
})

test('Term: hint lines above the box grow and shrink without leaving lines behind', () => {
  const t = new Term()
  t.write('earlier output\n')
  let rows = -1
  const draw = (input: string, hints: string[]): void => {
    if (rows >= 0) t.write(`\x1b[${1 + rows}A\r\x1b[J`)
    t.write(`${hints.map((h) => `${h}\n`).join('')}${'─'.repeat(20)}\n❯ ${input}\n${'─'.repeat(20)}\n  status`)
    t.write(`\x1b[2A\r\x1b[${2 + input.length}C`)
    rows = hints.length
  }
  draw('', [])
  draw('/', ['/settings', '/use <tool|auto>', '/model <id|auto>'])
  draw('/u', ['/use <tool|auto>'])
  const lines = text(t).map((l) => l.trimEnd()).filter(Boolean)
  assert.deepEqual(lines, ['earlier output', '/use <tool|auto>', '─'.repeat(20), '❯ /u', '─'.repeat(20), '  status'])
  draw('/use claude', [])
  assert.deepEqual(text(t).map((l) => l.trimEnd()).filter(Boolean), ['earlier output', '─'.repeat(20), '❯ /use claude', '─'.repeat(20), '  status'])
})
