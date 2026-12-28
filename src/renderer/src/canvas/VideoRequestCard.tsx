import { useEffect, useState } from 'react'
import { proVideoModels, videoCostUsd, videoSeconds, type CopilotMediaJob, type ModelAccess, type ProMediaModel } from '@shared/ipc'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

/** The video models turned on in AI models, in order. */
function videoModelsOn(access: ModelAccess): ProMediaModel[] {
  if (access.disabledTools.includes('caspian-video')) return []
  const off = access.disabledModels['caspian-video'] ?? []
  return proVideoModels(access).filter((m) => !off.includes(m.id))
}

/** A video Copilot offered to make (a 'media' turn): which model, how long, roughly what it
 *  costs — then "Make it" starts it in the background. While it's being made the card says so;
 *  the chat reloads when it's saved (or fails). */
export function VideoRequestCard({
  canvasId,
  turnId,
  job,
  onStarted,
  onSkip
}: {
  canvasId: string
  turnId: string
  job: CopilotMediaJob
  onStarted: () => void
  onSkip: () => void
}): JSX.Element {
  const [models, setModels] = useState<ProMediaModel[] | null>(null)
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (job.status !== 'waiting') return
    void api.aiModelAccessGet().then((access) => {
      const on = videoModelsOn(access)
      setModels(on)
      setModel((cur) => cur || on[0]?.id || '')
    })
  }, [job.status])

  const box = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 8,
    width: '100%',
    boxSizing: 'border-box' as const,
    border: '1px solid var(--border-soft)',
    borderRadius: 'var(--radius-sm)',
    padding: '12px 14px',
    margin: '2px 0'
  }

  if (job.status === 'working') {
    return (
      <div style={{ ...box, flexDirection: 'row', alignItems: 'center' }}>
        <div className="caspian-spinner" aria-hidden style={{ width: 11, height: 11, flexShrink: 0 }} />
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
          Making the {job.seconds}-second video. It usually takes a minute or two, and you can keep chatting. It's saved to Artefacts when it's ready.
        </span>
      </div>
    )
  }

  const picked = models?.find((m) => m.id === model)
  const seconds = videoSeconds(picked, job.seconds)
  const cost = videoCostUsd(picked, seconds)

  async function start(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await api.canvasCopilotMakeVideo(canvasId, turnId, model)
      onStarted()
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not start the video.'))
      setBusy(false)
    }
  }

  return (
    <div style={box}>
      <div style={{ fontSize: 12, fontWeight: 600 }}>Make a {seconds}-second video?</div>
      <div
        style={{
          fontSize: 11,
          lineHeight: 1.45,
          color: 'var(--text-muted)',
          whiteSpace: 'pre-wrap',
          maxHeight: 120,
          overflowY: 'auto',
          border: '1px solid var(--border-soft)',
          borderRadius: 'var(--radius-sm)',
          padding: 8,
          background: 'var(--bg-elevated)'
        }}
      >
        {job.prompt}
      </div>
      {models && models.length === 0 ? (
        <div style={{ fontSize: 11, color: 'var(--danger)' }}>Every video model is turned off. Turn one on in AI models, in the right sidebar.</div>
      ) : (
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
          Model
          <select
            value={model}
            disabled={!models || busy}
            onChange={(e) => setModel(e.target.value)}
            style={{ flex: 1, minWidth: 0, fontSize: 11, padding: '3px 6px', background: 'var(--bg-elevated)', color: 'var(--text)', border: '1px solid var(--border-soft)', borderRadius: 5 }}
          >
            {(models ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
        {cost !== null ? `About $${cost.toFixed(2)} of your OpenRouter credit. ` : 'Uses your OpenRouter credit. '}
        Saved to Artefacts/{job.file}
      </div>
      {error && <div style={{ fontSize: 11, color: 'var(--danger)' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost" disabled={busy} onClick={onSkip} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Not now
        </button>
        <button
          className="btn btn-primary"
          disabled={busy || !model}
          onClick={() => void start()}
          style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}
        >
          {busy ? 'Starting…' : 'Make it'}
        </button>
      </div>
    </div>
  )
}
