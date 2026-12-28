/** The headings Caspian itself relies on in a project's context file. The Context editor locks these lines (the
 *  text under them is the user's to edit), and the main process's checker and prompt builders read the same list —
 *  so what the UI protects is exactly what the app depends on. */

/** `context.md` — `## ` sections, in order. */
export const PRODUCT_CONTEXT_HEADINGS = ['Brief', 'Decisions', 'Current state', 'Change log', 'Notes'] as const

export type LockPredicate = (line: string) => boolean

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const isProductContextLocked: LockPredicate = (line) =>
  new RegExp(`^## (${PRODUCT_CONTEXT_HEADINGS.map(escapeRe).join('|')})\\s*$`).test(line)

// ---- Splitting a document into locked lines and editable stretches ------------------------------------------

export type Segment = { kind: 'locked'; text: string } | { kind: 'edit'; text: string }

const FENCE = /^ {0,3}(`{3,}|~{3,})/

/** Splits `text` into alternating locked lines (the frontmatter block, when asked, and every heading `isLocked`
 *  recognises) and the editable text between them. Every locked heading is followed by an editable stretch — empty
 *  if need be — so there is always somewhere to type under it. Headings inside a code fence are ordinary text.
 *  `joinSegments(splitLocked(t))` gives back `t`. */
export function splitLocked(text: string, isLocked: LockPredicate, opts?: { frontmatter?: boolean }): Segment[] {
  const lines = text.split('\n')
  const segs: Segment[] = []
  let i = 0
  if (opts?.frontmatter && lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, n) => n > 0 && l.trim() === '---')
    if (close > 0) {
      segs.push({ kind: 'locked', text: lines.slice(0, close + 1).join('\n') })
      i = close + 1
    }
  }
  let buffer: string[] = []
  let fence: string | null = null
  const flush = (force: boolean): void => {
    if (buffer.length > 0 || force) segs.push({ kind: 'edit', text: buffer.join('\n') })
    buffer = []
  }
  for (; i < lines.length; i++) {
    const line = lines[i]
    const f = line.match(FENCE)
    if (f) {
      if (fence === null) fence = f[1][0]
      else if (f[1][0] === fence) fence = null
    }
    if (fence === null && !f && isLocked(line)) {
      flush(segs.length > 0 && segs[segs.length - 1].kind === 'locked')
      segs.push({ kind: 'locked', text: line })
    } else {
      buffer.push(line)
    }
  }
  flush(segs.length > 0 && segs[segs.length - 1].kind === 'locked')
  return segs
}

export function joinSegments(segs: Segment[]): string {
  return segs.map((s) => s.text).join('\n')
}

/** True when `value` (what someone typed into an editable stretch) contains a line the app locks — typing or
 *  pasting a managed heading there is refused, so a locked line can't be created or duplicated by accident. */
export function touchesLocked(value: string, isLocked: LockPredicate): boolean {
  let fence: string | null = null
  for (const line of value.split('\n')) {
    const f = line.match(FENCE)
    if (f) {
      if (fence === null) fence = f[1][0]
      else if (f[1][0] === fence) fence = null
      continue
    }
    if (fence === null && isLocked(line)) return true
  }
  return false
}
