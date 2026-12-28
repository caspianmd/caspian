import { useEffect, useState } from 'react'
import type { ArtefactPreview, CopilotArtefact } from '@shared/ipc'
import { Icon } from '../components/icons'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

const IMAGE_EXT = /\.(svg|png|jpe?g|gif|webp)$/i
const VIDEO_EXT = /\.(mp4|webm|mov)$/i

/** A video artefact, played from a blob: URL made from its bytes (freed when it goes). */
function VideoPreview({ bytes, mime, name }: { bytes: Uint8Array; mime: string; name: string }): JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }))
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [bytes, mime])
  return url ? <video src={url} controls playsInline aria-label={name} style={{ maxWidth: '100%', maxHeight: 280 }} /> : <></>
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** The files a Copilot answer saved to the project's Artefacts/ folder: one card each, with a
 *  preview (an image inline, or the start of a text file), Open (the system's default app) and
 *  Show in folder. Previews load when the card appears, so a moved or deleted file says so. */
export function ArtefactList({ canvasId, artefacts }: { canvasId: string; artefacts: CopilotArtefact[] }): JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
      {artefacts.map((a) => (
        <ArtefactCard key={a.path} canvasId={canvasId} artefact={a} />
      ))}
    </div>
  )
}

function ArtefactCard({ canvasId, artefact }: { canvasId: string; artefact: CopilotArtefact }): JSX.Element {
  const [preview, setPreview] = useState<ArtefactPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const name = artefact.path.split('/').pop() ?? artefact.path

  useEffect(() => {
    let cancelled = false
    void api
      .canvasArtefactPreview(canvasId, artefact.path)
      .then((p) => {
        if (!cancelled) setPreview(p)
      })
      .catch(() => {
        if (!cancelled) setPreview({ kind: 'none' })
      })
    return () => {
      cancelled = true
    }
  }, [canvasId, artefact.path])

  function open(how: 'open' | 'reveal'): void {
    setError(null)
    void api.canvasArtefactOpen(canvasId, artefact.path, how).catch((err: unknown) => setError(ipcErrorMessage(err, 'Could not open the file.')))
  }

  const missing = preview?.kind === 'missing'
  const btn = { fontSize: 10.5, padding: '3px 8px', minHeight: 'unset', display: 'inline-flex', alignItems: 'center', gap: 4 } as const

  return (
    <div
      style={{
        border: '1px solid var(--border-soft)',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--bg-elevated)',
        overflow: 'hidden',
        maxWidth: 560
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px' }}>
        <Icon name={IMAGE_EXT.test(name) || VIDEO_EXT.test(name) ? 'image' : 'file'} size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <button
            className="focus-ring"
            onClick={() => open('open')}
            disabled={missing}
            title={`Open Artefacts/${artefact.path}`}
            style={{
              all: 'unset',
              cursor: missing ? 'default' : 'pointer',
              fontSize: 12,
              fontWeight: 600,
              color: missing ? 'var(--text-faint)' : 'var(--text)',
              textDecoration: missing ? 'line-through' : 'underline',
              textUnderlineOffset: 2,
              display: 'block',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {name}
          </button>
          <div style={{ fontSize: 10, color: 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Artefacts/{artefact.path} · {fmtBytes(artefact.bytes)}
            {artefact.updated ? ' · updated' : ''}
            {missing ? ' · moved or deleted' : ''}
          </div>
        </div>
        <button className="btn btn-ghost" style={btn} disabled={missing} onClick={() => open('open')}>
          <Icon name="open-app" size={12} /> Open
        </button>
        <button className="btn btn-ghost" style={btn} disabled={missing} onClick={() => open('reveal')}>
          <Icon name="reveal" size={12} /> Show in folder
        </button>
      </div>
      {preview?.kind === 'image' && (
        <div style={{ borderTop: '1px solid var(--border-soft)', padding: 8, background: 'var(--bg-surface)', display: 'flex', justifyContent: 'center' }}>
          <img src={preview.dataUrl} alt={name} style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain' }} />
        </div>
      )}
      {preview?.kind === 'video' && (
        <div style={{ borderTop: '1px solid var(--border-soft)', padding: 8, background: 'var(--bg-surface)', display: 'flex', justifyContent: 'center' }}>
          <VideoPreview bytes={preview.bytes} mime={preview.mime} name={name} />
        </div>
      )}
      {preview?.kind === 'text' && preview.text.trim() && (
        <pre
          style={{
            margin: 0,
            borderTop: '1px solid var(--border-soft)',
            padding: '8px 10px',
            maxHeight: 180,
            overflow: 'auto',
            fontSize: 10.5,
            lineHeight: 1.5,
            background: 'var(--bg-surface)',
            color: 'var(--text-muted)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word'
          }}
        >
          {preview.text}
          {preview.truncated ? '\n…' : ''}
        </pre>
      )}
      {error && <div style={{ fontSize: 10.5, color: 'var(--danger)', padding: '0 10px 7px' }}>{error}</div>}
    </div>
  )
}
