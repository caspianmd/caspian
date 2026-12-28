import { useEffect, useState } from 'react'
import { api } from '../lib/api'

type Phase = 'stopped' | 'installing' | 'running' | 'crashed' | 'error'

const LABEL: Record<Phase, string> = {
  stopped: 'Backend stopped',
  installing: 'Starting backend…',
  running: 'Backend running',
  crashed: 'Backend crashed',
  error: 'Backend failed'
}

const DOT: Record<Phase, string> = {
  stopped: 'var(--text-faint)',
  installing: 'var(--warning, #d9a441)',
  running: 'var(--success, #3fb27f)',
  crashed: 'var(--danger, #e5484d)',
  error: 'var(--danger, #e5484d)'
}

/** Header control for a project that has a backend: shows whether it is up and starts or stops it.
 *  A backend normally starts on the page's first call; Stop keeps it down until Start is pressed. */
export function BackendControl({ canvasId }: { canvasId: string }): JSX.Element {
  const [phase, setPhase] = useState<Phase>('stopped')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    setPhase('stopped')
    setMessage(null)
    setBusy(false)
    void api.canvasBackendStatus(canvasId).then((s) => {
      if (alive) setPhase(s.running ? 'running' : 'stopped')
    })
    const off = api.onCanvasBackendStatus((s) => {
      if (!alive || s.canvasId !== canvasId) return
      setPhase(s.status)
      setMessage(s.message ?? null)
    })
    return () => {
      alive = false
      off()
    }
  }, [canvasId])

  const running = phase === 'running' || phase === 'installing'
  const act = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      if (running) await api.canvasBackendStop(canvasId)
      else {
        setPhase('installing')
        await api.canvasBackendStart(canvasId)
        setPhase('running')
      }
    } catch (err) {
      setPhase('error')
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }} title={message ?? LABEL[phase]}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)' }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: DOT[phase] }} />
        {LABEL[phase]}
      </span>
      <button
        onClick={() => void act()}
        disabled={busy && phase !== 'installing'}
        className={`btn focus-ring ${running ? 'btn-ghost' : 'btn-primary'}`}
        style={{ fontSize: 12, padding: '4px 10px' }}
      >
        {running ? 'Stop' : 'Start'}
      </button>
    </div>
  )
}
