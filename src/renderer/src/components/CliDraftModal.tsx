import { useState, type CSSProperties } from 'react'
import type { CliDraft } from '@shared/ipc'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'
import { ErrorText } from './ErrorText'

interface CliDraftModalProps {
  draft: CliDraft
  /** A build is already running — "Continue" waits for it, like "Design my project" does. */
  designBusy?: boolean
  /** Hands the reviewed brief to the usual flow: pre-flight estimate in the dock, then the build. */
  onBuild: (title: string, prompt: string) => void
  onDiscard: () => void
  onClose: () => void
}

const field: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  fontSize: 13,
  fontFamily: 'inherit',
  padding: '8px 10px',
  outline: 'none'
}

function Section({ label, items }: { label: string; items: string[] }): JSX.Element | null {
  if (!items.length) return null
  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>{label}</div>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.5 }}>
        {items.map((i, n) => (
          <li key={n} style={{ wordBreak: 'break-word' }}>
            {i}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A session the `caspian` CLI left here (main/cliDrafts.ts): what it did, then — if the person
 *  wants it — a brief written from that, to review and send through the usual pre-flight. */
export function CliDraftModal({ draft, designBusy, onBuild, onDiscard, onClose }: CliDraftModalProps): JSX.Element {
  const [step, setStep] = useState<'summary' | 'brief'>('summary')
  const [writing, setWriting] = useState(false)
  const [title, setTitle] = useState(draft.name)
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState<string>()

  async function writeBrief(): Promise<void> {
    setWriting(true)
    setError(undefined)
    try {
      const brief = await api.cliDraftBrief(draft.id)
      setTitle(brief.title)
      setPrompt(brief.prompt)
      setStep('brief')
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not write the brief.'))
    } finally {
      setWriting(false)
    }
  }

  const when = new Date(draft.createdAt)
  const meta = [
    `${draft.requests} request${draft.requests === 1 ? '' : 's'}`,
    draft.tools.join(', '),
    Number.isNaN(when.getTime()) ? '' : when.toLocaleString()
  ].filter(Boolean)

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(6, 10, 13, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 240 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !writing) onClose()
      }}
    >
      <div
        style={{
          width: 560,
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'calc(100vh - 64px)',
          overflowY: 'auto',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          padding: 22
        }}
      >
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--cyan, var(--text-faint))', marginBottom: 4 }}>DRAFT FROM THE CASPIAN CLI</div>
        <div style={{ fontWeight: 600, fontSize: 15 }}>{draft.name}</div>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2, wordBreak: 'break-all' }}>
          {draft.cwd} · {meta.join(' · ')}
        </div>

        {step === 'summary' ? (
          <>
            <Section label="What was asked" items={draft.goals} />
            <Section label="What was decided" items={draft.decisions} />
            <Section label="Files changed" items={draft.files} />
            <Section label="Still open" items={draft.openTasks} />
            <p style={{ fontSize: 13, color: 'var(--text)', margin: '18px 0 0' }}>
              Would you like to make this a project? Caspian writes a brief from this session for you to review, then shows the usual
              pre-flight estimate before anything is built.
            </p>
          </>
        ) : (
          <>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '16px 0 6px' }}>Project name</div>
            <input value={title} onChange={(e) => setTitle(e.target.value)} style={field} />
            <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '12px 0 6px' }}>Brief — edit anything before it's built</div>
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={12} style={{ ...field, resize: 'vertical' }} />
          </>
        )}

        {error && <ErrorText message={error} margin="12px 0 0" />}

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 20 }}>
          <button className="btn btn-ghost" onClick={onDiscard} disabled={writing} style={{ color: 'var(--danger)' }}>
            Discard draft
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn btn-ghost" onClick={onClose} disabled={writing}>
            Not now
          </button>
          {step === 'summary' ? (
            <button className="btn btn-primary" onClick={() => void writeBrief()} disabled={writing}>
              {writing ? 'Writing the brief…' : 'Yes, make it a project'}
            </button>
          ) : (
            <button
              className="btn btn-primary"
              onClick={() => onBuild(title.trim() || draft.name, prompt.trim())}
              disabled={!prompt.trim() || designBusy}
              title={designBusy ? 'Another project is building — wait for it to finish.' : undefined}
            >
              Continue to pre-flight
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
