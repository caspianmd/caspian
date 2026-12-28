import { useEffect, useState } from 'react'
import type { CliStatus, UpdateStatus } from '@shared/ipc'
import { api } from '../lib/api'
import { DrawerShell } from './DrawerHeader'

function statusLabel(status: UpdateStatus): string {
  switch (status.state) {
    case 'checking':
      return 'Checking for updates…'
    case 'up-to-date':
      return "You're up to date."
    case 'available':
      return `Version ${status.info.version} is available.`
    case 'downloading':
      return `Downloading update… ${status.percent}%`
    case 'downloaded':
      return `Version ${status.info.version} downloaded. Installing now.`
    case 'error':
      return status.message
    default:
      return ''
  }
}

/** Right-sidebar Updates drawer — moved out of the old Settings modal's "general" section. */
export function UpdatesPanel({ onClose }: { onClose?: () => void }): JSX.Element {
  const [autoCheckUpdates, setAutoCheckUpdates] = useState(true)
  const [version, setVersion] = useState('')
  const [prefsLoaded, setPrefsLoaded] = useState(false)
  const [status, setStatus] = useState<UpdateStatus>({ state: 'idle' })

  useEffect(() => {
    void api.appGetPrefs().then((p) => {
      setAutoCheckUpdates(p.autoCheckUpdates)
      setPrefsLoaded(true)
    })
    void api.appGetVersion().then(setVersion)
  }, [])

  useEffect(() => {
    return api.onUpdateStatus(setStatus)
  }, [])

  async function toggleAutoCheck(): Promise<void> {
    const next = !autoCheckUpdates
    setAutoCheckUpdates(next)
    await api.appSetPrefs({ autoCheckUpdates: next })
  }

  return (
    <DrawerShell icon="refresh" title="Updates" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 500 }}>Automatically check for updates</div>
            <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>Checks on startup when you're online.</div>
          </div>
          <input type="checkbox" className="toggle" checked={autoCheckUpdates} disabled={!prefsLoaded} onChange={() => void toggleAutoCheck()} />
        </div>

        <div style={{ borderTop: '1px solid var(--border-soft)', paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Caspian {version && `v${version}`}</div>
            <button
              className="btn"
              disabled={status.state === 'checking' || status.state === 'downloading'}
              onClick={() => void api.appCheckForUpdates()}
            >
              Check for updates
            </button>
          </div>
          {status.state !== 'idle' && (
            <div style={{ fontSize: 12, color: status.state === 'error' ? 'var(--danger)' : 'var(--text-faint)' }}>{statusLabel(status)}</div>
          )}
        </div>

        <CliSection />
      </div>
    </DrawerShell>
  )
}

/** The bundled `caspian` command-line tool: updated with the app, on PATH automatically. */
function CliSection(): JSX.Element | null {
  const [cli, setCli] = useState<CliStatus | null>(null)

  useEffect(() => {
    void api.appGetCliStatus().then(setCli)
  }, [])

  if (!cli?.bundled) return null
  return (
    <div style={{ borderTop: '1px solid var(--border-soft)', paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 13, fontWeight: 500 }}>Command-line tool</div>
      <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
        Run <code>caspian</code> in a terminal for the same copilot over Claude, Codex and your other AI tools. It updates
        with the app.
      </div>
      {cli.version ? (
        <div style={{ fontSize: 12, color: cli.installed && cli.onPath ? 'var(--text-muted)' : 'var(--text)' }}>
          {cli.installed && cli.onPath ? `✓ Ready (${cli.version}). ` : ''}
          {cli.hint}
        </div>
      ) : (
        <div role="alert" style={{ fontSize: 12, color: 'var(--danger)', lineHeight: 1.5 }}>
          The bundled <code>caspian</code> didn’t run: {cli.error}
          <br />
          To fix it, reinstall Caspian with the latest installer. Your projects and settings are kept.
        </div>
      )}
      {cli.location && <div style={{ fontSize: 11.5, color: 'var(--text-faint)', wordBreak: 'break-all' }}>{cli.location}</div>}
    </div>
  )
}
