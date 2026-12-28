import { useEffect, useState } from 'react'
import { REPO_URL, type GooglePluginId, type GoogleStatus, type PluginSettings } from '@shared/ipc'
import { api } from '../lib/api'
import { DrawerShell } from './DrawerHeader'
import { Icon } from '../components/icons'

const card = { border: '1px solid var(--border-soft)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column' as const, gap: 8 }
const field = { width: '100%', boxSizing: 'border-box' as const, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '7px 9px' }
const note = { color: 'var(--text-muted)', fontSize: 11, lineHeight: 1.5 }

/** The checkbox every plugin has: always labelled "Enable" — ticked means it's on. */
function EnableBox({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }): JSX.Element {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1 }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      Enable
    </label>
  )
}

export function CalendarLogo(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
      <rect x="6" y="6" width="36" height="36" rx="4" fill="#fff" />
      <path d="M34 42H14v-8h20z" fill="#34a853" />
      <path d="M42 34V14h-8v20z" fill="#fbbc04" />
      <path d="M34 6H10a4 4 0 0 0-4 4v24h8V14h20z" fill="#4285f4" />
      <path d="M6 34v4a4 4 0 0 0 4 4h4v-8z" fill="#188038" />
      <path d="M42 34h-8v8z" fill="#ea4335" />
      <path d="M34 6v8h8v-4a4 4 0 0 0-4-4z" fill="#1967d2" />
      <text x="24" y="30" textAnchor="middle" fontSize="13" fontWeight="700" fontFamily="Arial, sans-serif" fill="#4285f4">31</text>
    </svg>
  )
}

export function GmailLogo(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
      <path d="M6 38h7V21L4 14v21a3 3 0 0 0 2 3z" fill="#4285f4" />
      <path d="M35 38h7a3 3 0 0 0 2-3V14l-9 7z" fill="#34a853" />
      <path d="M35 11v10l9-7v-3c0-3.6-4.1-5.6-6.9-3.5z" fill="#fbbc04" />
      <path d="M13 21V11l11 8.3L35 11v10l-11 8.3z" fill="#ea4335" />
      <path d="M4 11v3l9 7V11l-2.1-1.5C8.1 7.4 4 9.4 4 11z" fill="#c5221f" />
    </svg>
  )
}

function GoogleG(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

/** Google's own "Sign in with Google" button style: white, the G, and that wording. */
export function GoogleButton({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }): JSX.Element {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="btn focus-ring"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        alignSelf: 'flex-start',
        padding: '7px 12px',
        minHeight: 34,
        borderRadius: 4,
        border: '1px solid #dadce0',
        background: '#fff',
        color: '#3c4043',
        fontSize: 12.5,
        fontWeight: 500,
        fontFamily: 'Roboto, Arial, sans-serif',
        cursor: busy ? 'default' : 'pointer',
        opacity: busy ? 0.7 : 1
      }}
    >
      <GoogleG />
      {busy ? 'Waiting for Google… finish in your browser' : label}
    </button>
  )
}

const GOOGLE_PLUGINS: { id: GooglePluginId; name: string; logo: () => JSX.Element; about: string }[] = [
  {
    id: 'googleCalendar',
    name: 'Google Calendar',
    logo: CalendarLogo,
    about: 'Chat can see your next 7 days of events when you ask about your schedule, meetings or free time. Read-only — Caspian never changes your calendar.'
  },
  {
    id: 'gmail',
    name: 'Gmail',
    logo: GmailLogo,
    about: 'Chat can see your inbox from the last 7 days (sender, subject and a preview) when you ask about your email. Read-only — Caspian never sends, deletes or changes mail.'
  }
]

/** Your own OAuth client for the two Google plugins, shared with the `caspian` CLI. */
function GoogleClientCard({ source, onSaved }: { source: GoogleStatus['client']; onSaved: (status: GoogleStatus) => void }): JSX.Element {
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string | null>(null)
  const stepsUrl = `${REPO_URL}/blob/main/docs/google-oauth.md`

  async function save(nextId: string, nextSecret: string): Promise<void> {
    setError(null)
    try {
      onSaved(await api.googleSetClient(nextId, nextSecret))
      setId('')
      setSecret('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the client.')
    }
  }

  return (
    <section style={card}>
      <strong style={{ fontSize: 13 }}>Google OAuth client</strong>
      <div style={note}>
        Google Calendar and Gmail sign in with a client of your own.{' '}
        <a href={stepsUrl} onClick={(e) => { e.preventDefault(); window.open(stepsUrl, '_blank') }}>
          Setup steps
        </a>
      </div>
      {source === 'env' ? (
        <div style={note}>Using the client in CASPIAN_GOOGLE_CLIENT_ID.</div>
      ) : (
        <>
          <input aria-label="Google client ID" style={field} value={id} onChange={(e) => setId(e.target.value)} placeholder={source ? 'Client saved — paste to replace' : 'Client ID'} />
          <input aria-label="Google client secret" type="password" style={field} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Client secret" autoComplete="off" />
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-primary" disabled={!id.trim()} onClick={() => void save(id, secret)}>Save</button>
            {source && <button className="btn focus-ring" onClick={() => void save('', '')}>Remove</button>}
          </div>
        </>
      )}
      {error && <div style={{ ...note, color: 'var(--danger)' }}>{error}</div>}
    </section>
  )
}

export function PluginsPanel({ onClose }: { onClose?: () => void }): JSX.Element {
  const [settings, setSettings] = useState<PluginSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [page, setPage] = useState<{ title: string; url: string; text: string } | null>(null)
  const [google, setGoogle] = useState<GoogleStatus | null>(null)
  const [connecting, setConnecting] = useState<GooglePluginId | null>(null)

  useEffect(() => {
    void api.appGetPrefs().then((prefs) => setSettings(prefs.plugins)).catch(() => setStatus('Could not load plugin settings.'))
    void api.googleStatus().then(setGoogle).catch(() => undefined)
  }, [])

  async function save(next: PluginSettings): Promise<void> {
    setSettings(next)
    setBusy(true)
    setStatus(null)
    try { await api.appSetPrefs({ plugins: next }) }
    catch (err) { setStatus(err instanceof Error ? err.message : 'Could not save plugin settings.') }
    finally { setBusy(false) }
  }

  async function connectChrome(): Promise<void> {
    if (!settings) return
    setBusy(true)
    setStatus('Connecting to Chrome…')
    setPage(null)
    try {
      const connectedPage = await api.pluginsChromeConnect(settings.chromeEndpoint)
      const next = { ...settings, chrome: true }
      await api.appSetPrefs({ plugins: next })
      setSettings(next)
      setPage(connectedPage)
      setStatus(connectedPage ? 'Connected. The active Chrome tab is available to Chat and projects.' : 'Connected, but Chrome has no open page tabs.')
    } catch (err) { setStatus(err instanceof Error ? err.message : 'Could not connect to Chrome.') }
    finally { setBusy(false) }
  }

  /** Sign in with Google for this plugin's permission, then switch it on. */
  async function connectGoogle(id: GooglePluginId): Promise<void> {
    if (!settings) return
    setConnecting(id)
    setStatus(null)
    try {
      setGoogle(await api.googleConnect(id))
      await save({ ...settings, [id]: true })
    } catch (err) {
      setStatus(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not connect to Google.')
    } finally {
      setConnecting(null)
    }
  }

  async function disconnectGoogle(): Promise<void> {
    if (!settings) return
    setBusy(true)
    try {
      setGoogle(await api.googleDisconnect())
      await save({ ...settings, googleCalendar: false, gmail: false })
    } finally {
      setBusy(false)
    }
  }

  if (!settings) return <DrawerShell icon="plug" title="Plugins" onClose={onClose}><p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading…</p></DrawerShell>

  return (
    <DrawerShell icon="plug" title="Plugins" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
          Connect Caspian to devices and apps. Enabled plugins are available to Chat and compatible project canvases.
        </p>
        <section style={card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="camera" size={20} style={{ color: 'var(--text-muted)' }} />
              <strong style={{ fontSize: 13 }}>Camera</strong>
            </span>
            <EnableBox checked={settings.camera} disabled={busy} onChange={(on) => void save({ ...settings, camera: on })} />
          </div>
          <div style={note}>
            Chat can capture a photo to attach. Project canvases can show live video when they declare the Camera capability and you allow access.
          </div>
        </section>
        <section style={card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="chrome" size={20} style={{ color: 'var(--text-muted)' }} />
              <strong style={{ fontSize: 13 }}>Chrome</strong>
            </span>
            <EnableBox checked={settings.chrome} disabled={busy} onChange={(on) => void save({ ...settings, chrome: on })} />
          </div>
          <div style={note}>
            Connect a local Chrome session to let Chat and projects read a tab’s title, address and visible text. Chrome’s DevTools connection must be enabled.
          </div>
          <ol style={{ margin: '0 0 0 17px', padding: 0, color: 'var(--text-faint)', fontSize: 10.5, lineHeight: 1.5 }}>
            <li>Close Chrome.</li><li>Start it with <code>--remote-debugging-port=9222</code> and a separate <code>--user-data-dir</code> folder.</li><li>Keep the debugging address local to this computer.</li>
          </ol>
          <input aria-label="Chrome DevTools address" style={field} value={settings.chromeEndpoint} disabled={busy} onChange={(e) => setSettings({ ...settings, chromeEndpoint: e.target.value })} onBlur={() => void save(settings)} />
          <button className="btn btn-primary" disabled={busy} onClick={() => void connectChrome()}>{busy ? 'Connecting…' : 'Connect Chrome'}</button>
          {page && <div style={{ padding: 8, borderRadius: 6, background: 'var(--bg-elevated)', fontSize: 11, overflowWrap: 'anywhere' }}><strong>{page.title || 'Current tab'}</strong><div style={{ color: 'var(--text-faint)', marginTop: 3 }}>{page.url}</div></div>}
        </section>

        {google && <GoogleClientCard source={google.client} onSaved={setGoogle} />}

        {GOOGLE_PLUGINS.map((p) => {
          const granted = !!google?.email && !google.needsReconnect && google.granted.includes(p.id)
          const enabled = settings[p.id] && granted
          const Logo = p.logo
          return (
            <section key={p.id} style={card}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Logo />
                  <strong style={{ fontSize: 13 }}>{p.name}</strong>
                </span>
                <EnableBox
                  checked={enabled}
                  disabled={busy || !!connecting || !google?.configured}
                  // Switching it on before Google is connected (or before this permission is
                  // granted) runs the sign-in first, and only turns on when that succeeds.
                  onChange={(on) => void (on && !granted ? connectGoogle(p.id) : save({ ...settings, [p.id]: on }))}
                />
              </div>
              <div style={note}>{p.about}</div>
              {!google ? null : !google.configured ? (
                <div style={{ ...note, color: 'var(--text-faint)' }}>Add your own Google OAuth client below to use this.</div>
              ) : google.needsReconnect ? (
                <>
                  <div style={{ ...note, color: 'var(--danger)' }}>Google sign-in for {google.email} expired or was removed. Reconnect to keep using it.</div>
                  <GoogleButton label="Reconnect with Google" busy={connecting === p.id} onClick={() => void connectGoogle(p.id)} />
                </>
              ) : granted ? (
                <div style={{ ...note, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <span>Connected as <strong>{google.email}</strong></span>
                  <button className="btn focus-ring" style={{ fontSize: 11, padding: '5px 8px', minHeight: 30 }} disabled={!!connecting} onClick={() => void connectGoogle(p.id)}>
                    Reconnect
                  </button>
                  <button className="btn focus-ring" style={{ fontSize: 11, padding: '5px 8px', minHeight: 30 }} disabled={busy} onClick={() => void disconnectGoogle()} title="Signs both Google Calendar and Gmail out">
                    Disconnect Google
                  </button>
                </div>
              ) : (
                <>
                  {google.email && <div style={note}>Signed in as {google.email} — {p.name} needs its own permission.</div>}
                  <GoogleButton label={google.email ? `Allow ${p.name}` : 'Sign in with Google'} busy={connecting === p.id} onClick={() => void connectGoogle(p.id)} />
                </>
              )}
            </section>
          )
        })}
        {status && <div role="status" style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>{status}</div>}
      </div>
    </DrawerShell>
  )
}
