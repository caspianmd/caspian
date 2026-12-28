import { useEffect, useRef, useState } from 'react'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, lineNumbers, highlightActiveLine, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { tags as t } from '@lezer/highlight'
import type { CodeFileContent } from '@shared/types'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

/** Token colors are CSS custom-property references (see tokens.css), so highlighting
 *  follows whichever theme the app has active — same approach MarkdownEditor's theme
 *  takes. */
const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--syn-property)' },
  { tag: [t.variableName, t.name], color: 'var(--syn-variable)' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket, t.derefOperator], color: 'var(--syn-operator)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--syn-tag)' },
  { tag: t.heading, color: 'var(--syn-function)', fontWeight: '700' },
  { tag: t.link, color: 'var(--syn-property)', textDecoration: 'underline' },
  { tag: t.invalid, color: 'var(--syn-invalid)' }
])

const viewerTheme = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'transparent', fontSize: '13px', height: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--text)', padding: '10px 0' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--text-faint)',
    border: 'none',
    borderRight: '1px solid var(--border-soft)'
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 12px' },
  '.cm-activeLine': { backgroundColor: 'var(--bg-elevated)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--cyan-glow)'
  }
})

/** Syntax-highlighted editor for one file. The language is picked from the filename via
 *  `@codemirror/language-data` (each grammar loads lazily on first use); an unknown
 *  extension is plain text. Ctrl/Cmd+S or the Save button writes it back; unsaved edits are
 *  also saved when the tab is switched away from or closed. While there are no unsaved
 *  edits it re-reads from disk whenever `refreshToken` changes, so it follows changes made
 *  outside the app (Copilot, the user's own editor). A cloned repo's files and files too big
 *  to load whole open read-only. */
export function CodeView({ relPath, refreshToken }: { relPath: string; refreshToken: number }): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const [file, setFile] = useState<CodeFileContent | null | undefined>(undefined)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // Read inside CodeMirror callbacks and cleanups, which would otherwise see stale state.
  const savedRef = useRef('')
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty

  useEffect(() => {
    // Never reload over edits that haven't been saved yet.
    if (dirtyRef.current) return
    let cancelled = false
    void api
      .vaultReadCodeFile(relPath)
      .then((f) => {
        if (!cancelled) setFile(f)
      })
      .catch(() => {
        if (!cancelled) setFile(null)
      })
    return () => {
      cancelled = true
    }
  }, [relPath, refreshToken])

  async function save(): Promise<void> {
    const view = viewRef.current
    if (!view || !dirtyRef.current) return
    const text = view.state.doc.toString()
    setSaving(true)
    setSaveError(null)
    try {
      await api.vaultWriteCodeFile(relPath, text)
      savedRef.current = text
      setDirty(view.state.doc.toString() !== text)
      // Keep `file` in step so the disk change this save causes doesn't remount the editor.
      setFile((f) => (f ? { ...f, content: text } : f))
    } catch (err) {
      setSaveError(ipcErrorMessage(err, 'Could not save the file.'))
    } finally {
      setSaving(false)
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save

  const content = file?.content
  const readOnly = file?.readOnly ?? true
  useEffect(() => {
    if (content === undefined || !hostRef.current) return
    let cancelled = false
    let view: EditorView | null = null
    savedRef.current = content
    setDirty(false)

    async function mount(): Promise<void> {
      const extensions: Extension[] = [
        lineNumbers(),
        highlightActiveLine(),
        history(),
        keymap.of([
          { key: 'Mod-s', preventDefault: true, run: () => (void saveRef.current(), true) },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab
        ]),
        syntaxHighlighting(highlightStyle),
        viewerTheme,
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) setDirty(u.state.doc.toString() !== savedRef.current)
        })
      ]
      const desc = LanguageDescription.matchFilename(languages, relPath.split('/').pop() ?? relPath)
      if (desc) {
        try {
          extensions.push(await desc.load())
        } catch {
          /* grammar failed to load — fall back to plain text */
        }
      }
      if (cancelled || !hostRef.current) return
      view = new EditorView({ state: EditorState.create({ doc: content, extensions }), parent: hostRef.current })
      viewRef.current = view
    }
    void mount()
    return () => {
      cancelled = true
      // Switching tabs or closing this one: keep the edits rather than drop them.
      if (view && dirtyRef.current) void api.vaultWriteCodeFile(relPath, view.state.doc.toString()).catch(() => undefined)
      view?.destroy()
      if (viewRef.current === view) viewRef.current = null
    }
  }, [relPath, content, readOnly])

  if (file === undefined) return <Message>Loading…</Message>
  if (file === null) return <Message>This file can't be shown — it's missing, binary, or outside the folder.</Message>
  const status = readOnly ? 'Read-only' : saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'Saved'
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '4px 10px 4px 12px',
          fontSize: 12,
          color: 'var(--text-faint)',
          borderBottom: '1px solid var(--border-soft)',
          flexShrink: 0
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, fontFamily: 'var(--font-mono)' }} title={relPath}>
          {relPath}
        </span>
        {saveError && <span style={{ color: 'var(--danger)' }}>{saveError}</span>}
        <span style={{ color: dirty && !readOnly ? 'var(--warning)' : 'var(--text-faint)' }}>{status}</span>
        {!readOnly && (
          <button className="btn focus-ring" disabled={!dirty || saving} onClick={() => void save()} style={{ padding: '2px 10px', fontSize: 12 }}>
            Save
          </button>
        )}
      </div>
      {file.truncated && (
        <div style={{ padding: '6px 12px', fontSize: 12, color: 'var(--warning)', borderBottom: '1px solid var(--border-soft)', flexShrink: 0 }}>
          This file is large — showing only the first part, read-only.
        </div>
      )}
      <div ref={hostRef} style={{ flex: 1, minHeight: 0, overflow: 'hidden' }} />
    </div>
  )
}

function Message({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, fontSize: 13, color: 'var(--text-faint)', textAlign: 'center' }}>
      {children}
    </div>
  )
}
