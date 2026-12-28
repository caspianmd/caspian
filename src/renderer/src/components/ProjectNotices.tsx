import { useEffect, useState } from 'react'
import { api } from '../lib/api'

/** One-line notices from the main process about a project's files, until dismissed. */
export function ProjectNotices(): JSX.Element | null {
  const [lines, setLines] = useState<string[]>([])

  useEffect(() => {
    const take = (): void => {
      void api.takeProjectNotices().then((next) => next.length && setLines((cur) => [...cur, ...next]))
    }
    const off = api.onProjectNotice(take)
    take()
    return off
  }, [])

  if (!lines.length) return null
  return (
    <div style={{ position: 'fixed', left: 16, bottom: 16, zIndex: 400, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 'min(900px, calc(100vw - 32px))' }}>
      {lines.map((line, i) => (
        <div
          key={`${i}-${line}`}
          role="status"
          style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', fontSize: 12.5, color: 'var(--text)', background: 'var(--bg-elevated)', border: '1px solid var(--warning)', borderRadius: 'var(--radius-sm)' }}
        >
          <span>{line}</span>
          <button onClick={() => setLines((cur) => cur.filter((_, j) => j !== i))} aria-label="Dismiss">
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
