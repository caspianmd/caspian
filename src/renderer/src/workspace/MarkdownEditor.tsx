import { useEffect, useRef } from 'react'
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
  placeholder as placeholderExt
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'

interface MarkdownEditorProps {
  initialValue: string
  placeholder?: string
  /** Baked in at mount time (see the component doc) — a caller that toggles this after
   *  mount should change `key` too, so it actually takes effect. */
  readOnly?: boolean
  /** Greyed while read-only for an external reason (e.g. a model call in flight) rather
   *  than just "nothing to type here yet". Purely visual. */
  dim?: boolean
  /** Lines to mark as worth a look: line text to why, shown on hover. */
  flagged?: Map<string, string>
  onChange: (value: string) => void
  onBlur: () => void
  onSave: () => void
}

/** An interactive `- [ ]`/`- [x]` checkbox that replaces the raw TaskMarker text —
 *  clicking it flips the underlying markdown rather than just a visual toggle, same as
 *  Obsidian's live-preview checkboxes. Captures its own range at decoration-build time so
 *  it doesn't need to look anything up when clicked. */
class CheckboxWidget extends WidgetType {
  constructor(
    private checked: boolean,
    private from: number,
    private to: number
  ) {
    super()
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.from === this.from && other.to === this.to
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.checked
    box.className = 'cm-task-checkbox'
    box.addEventListener('mousedown', (e) => {
      e.preventDefault()
      view.dispatch({ changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' } })
    })
    return box
  }

  ignoreEvent(): boolean {
    return false
  }
}

const HEADING_LEVEL: Record<string, number> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6
}

interface DecoSpec {
  from: number
  to: number
  deco: Decoration
}

/** Obsidian's live-preview shows raw syntax only on the line(s) the cursor is currently
 *  touching — everything else renders styled, with the markup characters hidden. This
 *  walks the markdown syntax tree over the visible range and builds exactly that: mark
 *  decorations for styling (always applied) plus replace decorations that hide delimiter
 *  tokens (only when the selection isn't on that line). */
function computeDecorations(view: EditorView): DecorationSet {
  const { state } = view
  const doc = state.doc
  const ranges = state.selection.ranges
  const specs: DecoSpec[] = []

  function lineTouched(from: number, to: number): boolean {
    const lf = doc.lineAt(from).number
    const lt = doc.lineAt(to).number
    return ranges.some((r) => {
      const rf = doc.lineAt(r.from).number
      const rt = doc.lineAt(r.to).number
      return rf <= lt && rt >= lf
    })
  }

  function hideDelimiters(active: boolean, first: { from: number; to: number }, last: { from: number; to: number }): void {
    if (active) {
      specs.push({ from: first.from, to: first.to, deco: Decoration.mark({ class: 'cm-mark-dim' }) })
      specs.push({ from: last.from, to: last.to, deco: Decoration.mark({ class: 'cm-mark-dim' }) })
    } else {
      specs.push({ from: first.from, to: first.to, deco: Decoration.replace({}) })
      specs.push({ from: last.from, to: last.to, deco: Decoration.replace({}) })
    }
  }

  function lineDecorate(from: number, to: number, cls: string): void {
    let line = doc.lineAt(from)
    const endLineNumber = doc.lineAt(to).number
    for (;;) {
      specs.push({ from: line.from, to: line.from, deco: Decoration.line({ class: cls }) })
      if (line.number >= endLineNumber) break
      line = doc.line(line.number + 1)
    }
  }

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const { type } = node

        const level = HEADING_LEVEL[type.name]
        if (level) {
          lineDecorate(node.from, node.from, `cm-heading cm-heading-${level}`)
          const mark = node.node.getChild('HeaderMark')
          if (mark) {
            let hideTo = mark.to
            if (doc.sliceString(hideTo, hideTo + 1) === ' ') hideTo++
            if (lineTouched(node.from, node.to)) {
              specs.push({ from: mark.from, to: hideTo, deco: Decoration.mark({ class: 'cm-mark-dim' }) })
            } else {
              specs.push({ from: mark.from, to: hideTo, deco: Decoration.replace({}) })
            }
          }
          return
        }

        if (type.name === 'StrongEmphasis' || type.name === 'Emphasis' || type.name === 'Strikethrough') {
          const markName = type.name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
          const marks = node.node.getChildren(markName)
          if (marks.length < 2) return
          const first = marks[0]
          const last = marks[marks.length - 1]
          const cls = type.name === 'StrongEmphasis' ? 'cm-strong' : type.name === 'Emphasis' ? 'cm-em' : 'cm-strike'
          specs.push({ from: first.to, to: last.from, deco: Decoration.mark({ class: cls }) })
          hideDelimiters(lineTouched(node.from, node.to), first, last)
          return
        }

        if (type.name === 'InlineCode') {
          const marks = node.node.getChildren('CodeMark')
          if (marks.length < 2) return
          const first = marks[0]
          const last = marks[marks.length - 1]
          specs.push({ from: first.to, to: last.from, deco: Decoration.mark({ class: 'cm-inline-code' }) })
          hideDelimiters(lineTouched(node.from, node.to), first, last)
          return
        }

        if (type.name === 'FencedCode') {
          lineDecorate(node.from, node.to, 'cm-code-block')
          return
        }

        if (type.name === 'Blockquote') {
          lineDecorate(node.from, node.to, 'cm-blockquote-line')
          return
        }

        if (type.name === 'ListMark') {
          specs.push({ from: node.from, to: node.to, deco: Decoration.mark({ class: 'cm-list-mark' }) })
          return
        }

        if (type.name === 'TaskMarker') {
          const checked = /\[x\]/i.test(doc.sliceString(node.from, node.to))
          specs.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, node.from, node.to) })
          })
          return
        }

        if (type.name === 'Link') {
          const marks = node.node.getChildren('LinkMark')
          if (marks.length < 2) return
          const open = marks[0]
          const close = marks[1]
          specs.push({ from: open.to, to: close.from, deco: Decoration.mark({ class: 'cm-link-text' }) })
          if (!lineTouched(node.from, node.to)) {
            specs.push({ from: open.from, to: open.to, deco: Decoration.replace({}) })
            specs.push({ from: close.from, to: node.to, deco: Decoration.replace({}) })
          }
          return
        }

        if (type.name === 'HorizontalRule' && !lineTouched(node.from, node.to)) {
          lineDecorate(node.from, node.from, 'cm-hr')
        }
      }
    })

    // HTML comments (<!-- a hint for whoever's filling this in -->) aren't prose either
    // — hidden the same way, dimmed instead when the cursor's line is touched. Done as a
    // plain text scan rather than via the syntax tree: comments can span multiple lines,
    // and this way doesn't depend on exactly which node name the parser gives them.
    const text = doc.sliceString(from, to)
    for (const m of text.matchAll(/<!--[\s\S]*?-->/g)) {
      const mFrom = from + (m.index ?? 0)
      const mTo = mFrom + m[0].length
      specs.push({
        from: mFrom,
        to: mTo,
        deco: lineTouched(mFrom, mTo) ? Decoration.mark({ class: 'cm-mark-dim' }) : Decoration.replace({})
      })
    }
  }

  specs.sort((a, b) => a.from - b.from || a.to - b.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const s of specs) builder.add(s.from, s.to, s.deco)
  return builder.finish()
}

const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = computeDecorations(view)
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet || update.viewportChanged) {
        this.decorations = computeDecorations(update.view)
      }
    }
  },
  { decorations: (v) => v.decorations }
)

function flagLines(flagged: Map<string, string> | undefined) {
  return EditorView.decorations.compute(['doc'], (state) => {
    const builder = new RangeSetBuilder<Decoration>()
    for (let n = 1; flagged?.size && n <= state.doc.lines; n++) {
      const line = state.doc.line(n)
      const why = flagged.get(line.text)
      if (why) builder.add(line.from, line.from, Decoration.line({ class: 'cm-flagged', attributes: { title: why } }))
    }
    return builder.finish()
  })
}

/** Theme values are CSS custom-property references, not literals, so this automatically
 *  tracks whichever theme (dark/light) the surrounding app has active — same trick the
 *  canvas renderers use since they can't reach the host's stylesheet either. */
const baseTheme = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: '14px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { fontFamily: 'var(--font-sans)', padding: 0, lineHeight: '1.7', caretColor: 'var(--text)' },
  '.cm-line': { padding: 0 },
  '.cm-scroller': { fontFamily: 'var(--font-sans)' },
  '.cm-placeholder': { color: 'var(--text-faint)' },
  '.cm-heading': { fontWeight: '700' },
  '.cm-heading-1': { fontSize: '1.9em' },
  '.cm-heading-2': { fontSize: '1.6em' },
  '.cm-heading-3': { fontSize: '1.35em' },
  '.cm-heading-4': { fontSize: '1.15em' },
  '.cm-heading-5': { fontSize: '1.05em' },
  '.cm-heading-6': { fontSize: '1em', color: 'var(--text-muted)' },
  '.cm-strong': { fontWeight: '700' },
  '.cm-em': { fontStyle: 'italic' },
  '.cm-strike': { textDecoration: 'line-through', color: 'var(--text-faint)' },
  '.cm-inline-code': {
    fontFamily: 'var(--font-mono)',
    background: 'var(--bg-elevated)',
    padding: '1px 5px',
    borderRadius: '4px',
    fontSize: '0.9em'
  },
  '.cm-code-block': { fontFamily: 'var(--font-mono)', background: 'var(--bg-surface)', fontSize: '0.9em' },
  '.cm-blockquote-line': {
    borderLeft: '3px solid var(--border)',
    paddingLeft: '12px',
    color: 'var(--text-muted)',
    fontStyle: 'italic'
  },
  '.cm-list-mark': { color: 'var(--cyan)' },
  '.cm-link-text': { color: 'var(--cyan-bright)', textDecoration: 'underline', cursor: 'pointer' },
  '.cm-mark-dim': { color: 'var(--text-faint)' },
  '.cm-flagged': { borderLeft: '3px solid var(--warning, #d9a441)', paddingLeft: '8px', background: 'rgba(217,164,65,0.12)' },
  '.cm-hr': { color: 'transparent', borderBottom: '1px solid var(--border)', lineHeight: '0.6' },
  '.cm-task-checkbox': { marginRight: '6px', verticalAlign: 'middle', cursor: 'pointer' }
})

/** Obsidian-style live-preview Markdown editor: the line the cursor is on shows raw
 *  source, every other line renders styled (headings sized, emphasis/strikethrough/code
 *  applied, list/quote markers styled, task checkboxes interactive, link brackets and
 *  URLs hidden). Owns its CodeMirror instance for its whole lifetime — callers that need
 *  to reset content (switching notes, reloading from disk) should remount via `key`
 *  rather than pushing a new `initialValue`. */
export function MarkdownEditor({ initialValue, placeholder, readOnly, dim, flagged, onChange, onBlur, onSave }: MarkdownEditorProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const flags = useRef(new Compartment()).current
  const onChangeRef = useRef(onChange)
  const onBlurRef = useRef(onBlur)
  const onSaveRef = useRef(onSave)
  onChangeRef.current = onChange
  onBlurRef.current = onBlur
  onSaveRef.current = onSave

  useEffect(() => {
    if (!hostRef.current) return

    const state = EditorState.create({
      doc: initialValue,
      extensions: [
        history(),
        keymap.of([
          { key: 'Mod-s', run: () => (onSaveRef.current(), true) },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab
        ]),
        markdown({ extensions: GFM }),
        livePreview,
        flags.of(flagLines(flagged)),
        baseTheme,
        EditorView.lineWrapping,
        placeholderExt(placeholder ?? ''),
        // Baked in at creation time, like everything else here — a caller that toggles
        // this after mount folds it into `key` so the remount picks up the new mode.
        ...(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString())
        }),
        EditorView.domEventHandlers({
          blur: () => {
            onBlurRef.current()
            return false
          }
        })
      ]
    })

    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    return () => {
      viewRef.current = null
      view.destroy()
    }
    // Mounted once per key (see the caller) — initialValue/placeholder/callbacks after
    // that flow through refs or aren't meant to reset the document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: flags.reconfigure(flagLines(flagged)) })
  }, [flags, flagged])

  return <div ref={hostRef} style={dim ? { opacity: 0.6 } : undefined} />
}
