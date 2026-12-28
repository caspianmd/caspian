import { useEffect, useState } from 'react'
import type { ChatPluginId, GoogleStatus, PluginSettings } from '@shared/ipc'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'
import { Icon } from '../components/icons'
import { CalendarLogo, GmailLogo, GoogleButton } from '../panels/PluginsPanel'

const NAMES: Record<ChatPluginId, string> = { googleCalendar: 'Google Calendar', gmail: 'Gmail', chrome: 'Chrome' }
const WHY: Record<ChatPluginId, string> = {
  googleCalendar: 'lets Chat see your next 7 days of events (read-only).',
  gmail: 'lets Chat see your last 7 days of inbox — sender, subject and a preview (read-only).',
  chrome: 'lets Chat read the title, address and text of your open Chrome tab.'
}

function Logo({ id }: { id: ChatPluginId }): JSX.Element {
  if (id === 'googleCalendar') return <CalendarLogo />
  if (id === 'gmail') return <GmailLogo />
  return <Icon name="chrome" size={20} style={{ color: 'var(--text-muted)' }} />
}

/** Under a Chat reply that needed a plugin that isn't on (asked about their calendar with Google
 *  Calendar off): turn it on, or sign in with Google, right here — then "Ask again" re-sends the
 *  question so the answer can use it. Reads the live state, so a plugin turned on elsewhere
 *  (Plugins drawer, another reply's card) shows as ready here too. */
export function PluginRequestCards({ ids, onAskAgain }: { ids: ChatPluginId[]; onAskAgain?: () => void }): JSX.Element {
  const [plugins, setPlugins] = useState<PluginSettings | null>(null)
  const [google, setGoogle] = useState<GoogleStatus | null>(null)
  const [busy, setBusy] = useState<ChatPluginId | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = (): void => {
    void api.appGetPrefs().then((p) => setPlugins(p.plugins)).catch(() => undefined)
    void api.googleStatus().then(setGoogle).catch(() => undefined)
  }
  useEffect(() => {
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])

  async function enable(id: ChatPluginId): Promise<void> {
    if (!plugins) return
    setBusy(id)
    setError(null)
    try {
      if (id !== 'chrome' && !(google?.email && !google.needsReconnect && google.granted.includes(id))) setGoogle(await api.googleConnect(id))
      const next = { ...plugins, [id]: true }
      await api.appSetPrefs({ plugins: next })
      setPlugins(next)
    } catch (err) {
      setError(ipcErrorMessage(err, `Could not turn on ${NAMES[id]}.`))
    } finally {
      setBusy(null)
    }
  }

  if (!plugins || !google) return <></>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {ids.map((id) => {
        const granted = id === 'chrome' || (!!google.email && !google.needsReconnect && google.granted.includes(id))
        const ready = plugins[id] && granted
        return (
          <div
            key={id}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '9px 11px',
              border: '1px solid var(--border-soft)',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-elevated)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Logo id={id} />
              <strong style={{ fontSize: 12 }}>{NAMES[id]}</strong>
              <span style={{ fontSize: 10.5, color: ready ? 'var(--cyan-bright)' : 'var(--text-faint)', marginLeft: 'auto' }}>
                {ready ? 'On' : 'Not connected'}
              </span>
            </div>
            {ready ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                <span>{NAMES[id]} is on.</span>
                {onAskAgain && (
                  <button className="btn focus-ring" style={{ fontSize: 12, padding: '6px 10px', minHeight: 32, border: '1px solid var(--border)' }} onClick={onAskAgain}>
                    Ask again
                  </button>
                )}
              </div>
            ) : (
              <>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                  {NAMES[id]} {WHY[id]}
                  {id === 'chrome' && ' Chrome has to be started with remote debugging — see Plugins in the right sidebar.'}
                </div>
                {id === 'chrome' ? (
                  <button className="btn btn-primary focus-ring" style={{ alignSelf: 'flex-start', fontSize: 12, padding: '6px 10px', minHeight: 32, border: '1px solid var(--cyan)' }} disabled={!!busy} onClick={() => void enable(id)}>
                    Enable Chrome
                  </button>
                ) : !google.configured ? (
                  <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Add your own Google OAuth client first, under Plugins in the right sidebar.</div>
                ) : granted ? (
                  <button className="btn btn-primary focus-ring" style={{ alignSelf: 'flex-start', fontSize: 12, padding: '6px 10px', minHeight: 32, border: '1px solid var(--cyan)' }} disabled={!!busy} onClick={() => void enable(id)}>
                    Enable {NAMES[id]}
                  </button>
                ) : (
                  <GoogleButton
                    label={google.needsReconnect ? 'Reconnect with Google' : google.email ? `Allow ${NAMES[id]}` : 'Sign in with Google'}
                    busy={busy === id}
                    onClick={() => void enable(id)}
                  />
                )}
              </>
            )}
          </div>
        )
      })}
      {error && <div style={{ fontSize: 11, color: 'var(--danger)' }}>{error}</div>}
    </div>
  )
}
