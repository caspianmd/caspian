import { useMemo, useState } from 'react'
import { joinSegments, splitLocked, touchesLocked, type LockPredicate } from '@shared/contextSchema'
import { Icon } from './icons'
import { MarkdownEditor } from '../workspace/MarkdownEditor'

/** Matches a segment that is *entirely* one fenced code block (opening and closing fence
 *  the same length, via the backreference) — the shape canvasContext.ts's renderContext()
 *  writes the Brief in, fenced only so the brief's own `#`/etc. lines can't be mistaken
 *  for real document structure when the file is parsed, not because it's actually code.
 *  Unwrapped for editing/display (a code-block look serves no one here); rewrapped
 *  identically on save so the file's own parsing guard stays intact. */
const FULL_FENCE = /^(\s*)(`{3,})(\w*)\r?\n([\s\S]*?)\r?\n\2(\s*)$/

function unwrapFullFence(
  text: string
): { leading: string; fence: string; lang: string; body: string; trailing: string } | null {
  const m = text.match(FULL_FENCE)
  return m ? { leading: m[1], fence: m[2], lang: m[3], body: m[4], trailing: m[5] } : null
}

/**
 * A Markdown editor for the two context files where the headings Caspian relies on can't be changed: they're drawn
 * as locked lines (styled as real headings, not raw `##` text), and only the text under them is editable — as a
 * live-preview surface (bold/headings/lists styled while you type, same as a note's own editor — see
 * MarkdownEditor), not a raw-text box. The draft is still one plain Markdown string (what the parent saves), split
 * and re-joined around each edit — so the file on disk is exactly what it always was.
 */
export function LockedMarkdownEditor({
  value,
  onChange,
  isLocked,
  flagged,
  frontmatter,
  readOnly,
  dim,
  ariaLabel,
  revision = 0,
  onSave
}: {
  value: string
  onChange: (next: string) => void
  isLocked: LockPredicate
  /** Lines to mark as worth a look: line text to why. */
  flagged?: Map<string, string>
  /** Lock the leading `---` metadata block too. */
  frontmatter?: boolean
  readOnly?: boolean
  /** Greyed while a model is writing the file. */
  dim?: boolean
  ariaLabel: string
  /** Bumped by the caller whenever `value` was replaced wholesale from outside typing —
   *  switching projects, Reload, Revert. Each editable stretch below is an uncontrolled
   *  live-preview CodeMirror instance (see MarkdownEditor) that only reads `value` at
   *  mount, so it needs a fresh `key` to actually pick up a swapped-in document instead
   *  of keeping whatever was there before. */
  revision?: number
  /** Ctrl+S inside a stretch. These files don't autosave on blur like a note does — there's
   *  still an explicit Save button — so this is a shortcut for that same action, not a
   *  behavior change. */
  onSave?: () => void
}): JSX.Element {
  const segments = useMemo(() => splitLocked(value, isLocked, { frontmatter }), [value, isLocked, frontmatter])
  const [notice, setNotice] = useState<string | null>(null)

  function edit(index: number, text: string): void {
    if (touchesLocked(text, isLocked)) {
      setNotice('That heading is managed by Caspian and can\'t be added or changed — write under the existing headings instead.')
      return
    }
    setNotice(null)
    onChange(joinSegments(segments.map((s, i) => (i === index ? { kind: 'edit' as const, text } : s))))
  }

  return (
    <div style={{ flex: 1, minHeight: 0, margin: 12, display: 'flex', flexDirection: 'column' }}>
      <div
        className="scroll-region"
        role="group"
        aria-label={ariaLabel}
        style={{
          flex: 1,
          minHeight: 0,
          padding: '8px 14px 12px',
          background: dim ? 'var(--bg-deep)' : 'var(--bg-elevated)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-sm)'
        }}
      >
        {segments.map((seg, i) => {
          if (seg.kind === 'locked') return <LockedLine key={i} text={seg.text} />
          const fence = unwrapFullFence(seg.text)
          return (
            <MarkdownEditor
              key={`${revision}:${i}:${readOnly ? 1 : 0}`}
              initialValue={fence ? fence.body : seg.text}
              readOnly={readOnly}
              flagged={flagged}
              dim={dim}
              onChange={(t) =>
                edit(i, fence ? `${fence.leading}${fence.fence}${fence.lang}\n${t}\n${fence.fence}${fence.trailing}` : t)
              }
              onBlur={() => {}}
              onSave={() => onSave?.()}
            />
          )
        })}
      </div>
      {notice && <div style={{ marginTop: 6, fontSize: 11.5, color: 'var(--warning, #d9a441)', lineHeight: 1.4 }}>{notice}</div>}
    </div>
  )
}

const HEADING_SIZE: Record<number, string> = { 1: '1.5em', 2: '1.2em', 3: '1.05em' }

function LockedLine({ text }: { text: string }): JSX.Element | null {
  // The frontmatter block (---\ncaspian_context: 1\n...\n---) — still locked (so it
  // can't be edited/duplicated) but never shown: this is a preview of the document's
  // prose, not its file properties. Recognized the same way splitLocked's `isMeta`
  // check is: it's the one locked segment with an embedded newline.
  if (text.includes('\n')) return null

  // A real heading, rendered like one — no literal "##" — with just a small lock icon
  // (plus the not-allowed cursor/tooltip on hover) marking it as protected.
  const m = text.match(/^(#{1,6})\s*(.*)$/)
  const level = m ? m[1].length : 0
  const label = m ? m[2] : text

  return (
    <div
      title="Caspian relies on this — it can't be edited"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        margin: level <= 2 ? '20px 0 8px' : '14px 0 6px',
        paddingBottom: level === 2 ? 6 : 0,
        borderBottom: level === 2 ? '1px solid var(--border-soft)' : undefined,
        cursor: 'not-allowed'
      }}
    >
      <Icon name="lock" size={level === 1 ? 13 : 11} style={{ flexShrink: 0, opacity: 0.55, color: 'var(--text-faint)' }} />
      <span style={{ fontWeight: 700, fontSize: HEADING_SIZE[level] ?? '1em', color: 'var(--text)', fontFamily: 'var(--font-sans)' }}>
        {label}
      </span>
    </div>
  )
}
