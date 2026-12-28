import type { CSSProperties } from 'react'
import { useEffect, useRef, useState } from 'react'

interface PromptDialogProps {
  title: string
  body?: string
  /** Shown as a small, distinct line above `body` — used for the one case this dialog
   *  isn't purely the host's own idea: a canvas asking (via `host.prompt`) for something
   *  through this same trusted dialog. Naming the canvas here means the dialog can never
   *  be mistaken for a message from Caspian itself. */
  attribution?: string
  initialValue?: string
  placeholder?: string
  /** Masks the input like a password field — for secrets such as an API key. */
  secret?: boolean
  confirmLabel?: string
  onConfirm: (value: string) => void
  onCancel: () => void
  error?: string
  busy?: boolean
}

/** Same overlay pattern as ConfirmDialog — used wherever a single line of text input is
 *  needed, so the app never falls back to a native prompt(). */
export function PromptDialog({
  title,
  body,
  attribution,
  initialValue = '',
  placeholder,
  secret,
  confirmLabel = 'Confirm',
  onConfirm,
  onCancel,
  error,
  busy
}: PromptDialogProps): JSX.Element {
  const [value, setValue] = useState(initialValue)
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])

  function submit(): void {
    const trimmed = value.trim()
    if (trimmed && !busy) onConfirm(trimmed)
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 13, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 250,
        // -webkit-app-region is inherited — this can render inside a drag-region
        // (see App.tsx no-vault screen), so opt the whole overlay back out of dragging.
        WebkitAppRegion: 'no-drag'
      } as CSSProperties}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div
        style={{
          width: 380,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          padding: 22
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: attribution ? 2 : 8 }}>{title}</div>
        {attribution && (
          <p style={{ color: 'var(--text-faint)', fontSize: 11, margin: '0 0 8px', fontStyle: 'italic' }}>
            {attribution}
          </p>
        )}
        {body && <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '0 0 12px' }}>{body}</p>}
        <input
          ref={ref}
          type={secret ? 'password' : 'text'}
          placeholder={placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            } else if (e.key === 'Escape') {
              onCancel()
            }
          }}
          style={{
            width: '100%',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--cyan-deep)',
            borderRadius: 'var(--radius-button)',
            color: 'var(--text)',
            fontSize: 13,
            padding: '8px 10px',
            outline: 'none',
            boxSizing: 'border-box'
          }}
        />
        {error && <p style={{ color: 'var(--danger)', fontSize: 12, margin: '8px 0 0' }}>{error}</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
          <button className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !value.trim()}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
