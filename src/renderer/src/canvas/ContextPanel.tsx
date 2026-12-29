import { useMemo, useCallback, useEffect, useRef, useState } from 'react'
import type { InstalledCanvas } from '@shared/types'
import type { CanvasContextInfo, ContextProblem } from '@shared/ipc'
import { Icon } from '../components/icons'
import { LockedMarkdownEditor } from '../components/LockedMarkdownEditor'
import { isProductContextLocked } from '@shared/contextSchema'
import { DrawerHeader } from '../panels/DrawerHeader'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

interface ContextPanelProps {
  activeCanvas: InstalledCanvas | null
  /** A model call for the active project (or the write-back of its result) is in flight:
   *  the file is read-only until it clears. Owned by AppShell, which hears about it from
   *  the main process. */
  busy: boolean
  /** The checker's latest verdict on the saved file — reported up so the right sidebar's
   *  red "!" stays in step with what this panel shows. */
  onProblemsChange: (canvasId: string, problems: ContextProblem[]) => void
  onClose?: () => void
}

/** The active project's PRODUCT context (`context.md`) — the one file both the user and Copilot read and
 *  edit (see main/canvas/canvasContext.ts). Editable here except while a model call is
 *  running or writing to it; a structural problem in the file is listed in red (and shows
 *  as a "!" on this tab in the right sidebar) until it's fixed. */
export function ContextPanel({ activeCanvas, busy, onProblemsChange, onClose }: ContextPanelProps): JSX.Element {
  const canvasId = activeCanvas?.manifest.id ?? null
  const [info, setInfo] = useState<CanvasContextInfo | null>(null)
  const [draft, setDraft] = useState('')
  const [problems, setProblems] = useState<ContextProblem[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // The file changed underneath an unsaved draft (Copilot finished a write) — saving it
  // would be refused, so offer a reload instead.
  const [stale, setStale] = useState(false)

  const dirty = info !== null && draft !== info.text
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty

  // Bumped every time `draft` is replaced wholesale from outside typing (fresh load,
  // Reload, Revert) — see LockedMarkdownEditor's own `revision` prop doc for why its
  // live-preview stretches need this rather than just reacting to `draft` changing.
  const [revision, setRevision] = useState(0)

  const blocking = problems.filter((p) => !p.warning)
  const warnings = problems.filter((p) => p.warning)
  // The warned lines by their text, so the editor can mark them wherever they end up.
  const flagged = useMemo(() => {
    const lines = info?.text.split('\n') ?? []
    return new Map((info?.problems ?? []).filter((p) => p.warning && p.line).map((p) => [lines[p.line! - 1], p.message]))
  }, [info])

  const load = useCallback(
    async (opts?: { keepDraft?: boolean }) => {
      if (!canvasId) {
        setInfo(null)
        return
      }
      try {
        const next = await api.canvasContextGet(canvasId)
        setInfo(next)
        setProblems(next.problems)
        setStale(false)
        setError(null)
        if (!opts?.keepDraft) {
          setDraft(next.text)
          setRevision((r) => r + 1)
        }
        onProblemsChange(canvasId, next.problems)
      } catch (err) {
        setError(ipcErrorMessage(err, 'Could not load the context.'))
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvasId]
  )

  // Switching project: drop whatever draft belonged to the last one.
  useEffect(() => {
    setInfo(null)
    setDraft('')
    setError(null)
    void load()
  }, [load])

  // A model call just finished writing: pick up what it wrote. An unsaved draft is never
  // silently replaced — it's flagged stale instead.
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) {
      if (dirtyRef.current) setStale(true)
      else void load()
    }
    wasBusy.current = busy
  }, [busy, load])

  async function save(): Promise<void> {
    if (!canvasId || !info || busy) return
    setSaving(true)
    setError(null)
    try {
      const res = await api.canvasContextSave(canvasId, draft, info.hash)
      setInfo({ ...info, text: draft, hash: res.hash, problems: res.problems })
      setProblems(res.problems)
      onProblemsChange(canvasId, res.problems)
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not save the context.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon="docs" title="Context" onClose={onClose} />

      {!activeCanvas ? (
        <Note>Pick a project to see its context.</Note>
      ) : info && !info.available ? (
        <Note>
          This project's context starts once it has been changed with AI — until then there's nothing to remember beyond
          what it was built as.
        </Note>
      ) : (
        <>
          {busy && (
            <Banner tone="info" spinner>
              Copilot is working on this project — the context is read-only until it finishes.
            </Banner>
          )}
          {stale && !busy && (
            <Banner tone="warn">
              Copilot updated this file while you had unsaved edits.{' '}
              <button className="focus-ring" style={{ color: 'var(--cyan-bright)', textDecoration: 'underline' }} onClick={() => void load()}>
                Reload
              </button>{' '}
              (discards your edits)
            </Banner>
          )}
          {blocking.length > 0 && (
            <Problems tone="var(--danger)" title="This file is broken — Copilot still reads it as plain text, but won't update it until it's fixed." list={blocking} />
          )}
          {warnings.length > 0 && (
            <Problems tone="var(--warning, #d9a441)" title="Copilot still updates this file. Worth a look:" list={warnings} />
          )}

          <LockedMarkdownEditor
            value={draft}
            onChange={setDraft}
            isLocked={isProductContextLocked}
            flagged={flagged}
            frontmatter
            readOnly={busy || info === null}
            dim={busy}
            ariaLabel="Project context"
            revision={revision}
            onSave={() => void save()}
          />

          {error && <div style={{ padding: '0 12px 8px', fontSize: 12, color: 'var(--danger)', flexShrink: 0 }}>{error}</div>}

          <div style={{ display: 'flex', gap: 8, padding: '0 12px 12px', flexShrink: 0 }}>
            <button className="btn btn-primary" disabled={!dirty || busy || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              className="btn btn-ghost"
              disabled={!dirty || busy || saving}
              onClick={() => {
                if (!info) return
                setDraft(info.text)
                setRevision((r) => r + 1)
              }}
            >
              Revert
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function Problems({ tone, title, list }: { tone: string; title: string; list: ContextProblem[] }): JSX.Element {
  return (
    <div
      role="alert"
      style={{ margin: '10px 12px 0', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: `1px solid ${tone}`, color: tone, fontSize: 12, lineHeight: 1.5, flexShrink: 0, maxHeight: 140, overflowY: 'auto' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
        <Icon name="alert" size={13} />
        {title}
      </div>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
        {list.map((p, i) => (
          <li key={i}>
            {p.line ? <strong>Line {p.line}: </strong> : null}
            {p.message}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }): JSX.Element {
  return <div style={{ padding: 16, fontSize: 13, lineHeight: 1.5, color: 'var(--text-faint)' }}>{children}</div>
}

function Banner({
  tone,
  spinner,
  children
}: {
  tone: 'info' | 'warn'
  spinner?: boolean
  children: React.ReactNode
}): JSX.Element {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        margin: '10px 12px 0',
        padding: '7px 10px',
        borderRadius: 'var(--radius-sm)',
        fontSize: 12,
        lineHeight: 1.5,
        background: tone === 'warn' ? 'rgba(251,191,36,0.12)' : 'var(--cyan-glow)',
        color: 'var(--text)',
        flexShrink: 0
      }}
    >
      {spinner && <div className="caspian-spinner" style={{ width: 12, height: 12, flexShrink: 0 }} />}
      <span>{children}</span>
    </div>
  )
}
