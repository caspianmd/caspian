import { useCallback, useEffect, useState } from 'react'
import type { InstalledCanvas } from '@shared/types'
import type { ProjectSettings } from '@shared/ipc'
import { DrawerHeader } from '../panels/DrawerHeader'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

interface ProjectSettingsPanelProps {
  activeCanvas: InstalledCanvas | null
  /** A setting changed — the shell re-lists projects (the Database tab follows "User registration"). */
  onChanged: () => void
  onClose?: () => void
}

const note: React.CSSProperties = { fontSize: 12, lineHeight: 1.55, color: 'var(--text-muted)', margin: '6px 0 0' }

/** Settings the person chooses for the active project. Today: "User registration". */
export function ProjectSettingsPanel({ activeCanvas, onChanged, onClose }: ProjectSettingsPanelProps): JSX.Element {
  const canvasId = activeCanvas?.manifest.id ?? null
  const [settings, setSettings] = useState<ProjectSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setSettings(null)
    setError(null)
    if (!canvasId) return
    try {
      setSettings(await api.projectSettingsGet(canvasId))
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not load this project’s settings.'))
    }
  }, [canvasId])

  useEffect(() => {
    void load()
  }, [load])

  async function setUserRegistration(userRegistration: boolean): Promise<void> {
    if (!canvasId) return
    setBusy(true)
    setError(null)
    try {
      setSettings(await api.projectSettingsSet(canvasId, { userRegistration }))
      onChanged()
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not save the setting.'))
    } finally {
      setBusy(false)
    }
  }

  const manifest = activeCanvas?.manifest
  const usesUsers = !!manifest?.capabilities.includes('users')
  const pages = manifest?.pages ?? []

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon="sliders" title="Project Settings" onClose={onClose} />
      {!activeCanvas ? (
        <div style={{ padding: 16, fontSize: 13, color: 'var(--text-faint)' }}>Open a project to change its settings.</div>
      ) : (
        <div style={{ padding: 16, overflowY: 'auto', fontSize: 13 }}>
          <div style={{ fontWeight: 600, marginBottom: 12 }}>{manifest?.name}</div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: settings ? 'pointer' : 'default' }}>
            <input
              type="checkbox"
              className="toggle"
              checked={!!settings?.userRegistration}
              disabled={!settings || busy}
              onChange={(e) => void setUserRegistration(e.target.checked)}
            />
            <span style={{ fontWeight: 500 }}>User registration</span>
          </label>
          <p style={note}>
            People can create an account and sign in to this project. Accounts are kept in the project’s own database, and
            the project can have pages only signed-in people can open. See and manage accounts in the Database tab.
            Copilot can also ask to turn this on when a change needs accounts.
          </p>
          <p style={note}>
            Turn it off for a personal tool or a prototype: sign-in pages then stay closed and anyone signed in is signed out.
          </p>

          {settings?.userRegistration && (
            <div style={{ marginTop: 16, padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', fontSize: 12, lineHeight: 1.55 }}>
              {usesUsers ? (
                <>This project uses accounts.</>
              ) : (
                <>
                  This project doesn’t use accounts yet. Ask Copilot to add sign-up and sign-in, or a page only signed-in people
                  can see.
                </>
              )}
              {pages.length > 1 && (
                <div style={{ marginTop: 8 }}>
                  <div style={{ color: 'var(--text-muted)', marginBottom: 4 }}>Pages</div>
                  {pages.map((p) => (
                    <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>{p.title}</span>
                      <span style={{ color: 'var(--text-faint)' }}>
                        {p.signIn ? 'sign-in page' : p.requiresAuth ? 'signed-in only' : p.file === manifest?.renderer ? 'opens first' : 'public'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && <div style={{ marginTop: 12, fontSize: 12, color: 'var(--danger)' }}>{error}</div>}
        </div>
      )}
    </div>
  )
}
