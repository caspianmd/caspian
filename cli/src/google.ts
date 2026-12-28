import { readJsonFileSync } from './jsonFile.js'
import { createHash, randomBytes } from 'crypto'
import { chmodSync, mkdirSync, promises as fs, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import os from 'os'
import path from 'path'

import { REPO_URL } from './links.js'

/**
 * The Google Calendar and Gmail plugins' connection, shared by the desktop app and the CLI:
 * "Sign in with Google" in the browser (OAuth 2.0 for installed apps — PKCE and a one-time
 * redirect to a port on 127.0.0.1), then read-only access to that account's calendar and mail.
 * Each plugin asks only for its own permission the first time (incremental consent).
 *
 * The connection lives in ~/.caspian/google.json (owner-only, like auth.json), with the OAuth
 * client that issued it — so the app and the CLI both use it and can each keep it fresh.
 * Which client signs in: your own (docs/google-oauth.md) — CASPIAN_GOOGLE_CLIENT_ID / _SECRET,
 * else the one saved in ~/.caspian/google-client.json from the app's Plugins drawer.
 */

export type GooglePluginId = 'googleCalendar' | 'gmail'

export interface GoogleStatus {
  /** A Google sign-in client is available; false = the plugins can't connect. */
  configured: boolean
  /** Where your OAuth client comes from. */
  client: 'env' | 'file' | null
  email: string | null
  granted: GooglePluginId[]
  needsReconnect: boolean
}

export interface GoogleClient {
  id: string
  secret?: string
}

const SCOPES: Record<GooglePluginId, string> = {
  googleCalendar: 'https://www.googleapis.com/auth/calendar.readonly',
  gmail: 'https://www.googleapis.com/auth/gmail.readonly'
}
const BASE_SCOPES = ['openid', 'email']
const SIGN_IN_TIMEOUT_MS = 5 * 60_000

const home = (): string => process.env.CASPIAN_HOME ?? path.join(os.homedir(), '.caspian')
export const googleFile = (): string => path.join(home(), 'google.json')

interface Stored {
  email: string
  scopes: string[]
  refresh: string
  /** The client that issued `refresh` — only it can refresh it. */
  clientId: string
  clientSecret?: string
  needsReconnect?: boolean
}

export const NO_GOOGLE_CLIENT = `Add your own Google OAuth client first: under Plugins in the app, or in CASPIAN_GOOGLE_CLIENT_ID / _SECRET. Setup steps: ${REPO_URL}/blob/main/docs/google-oauth.md`

export const googleClientFile = (): string => path.join(home(), 'google-client.json')

function savedClient(): GoogleClient | null {
  const raw = readJsonFileSync<{ id?: string; secret?: string }>(googleClientFile())
  return raw?.id ? { id: raw.id, secret: raw.secret || undefined } : null
}

/** Saves your OAuth client; an empty id clears it (the file is left, with nothing in it). */
export function saveGoogleClient(id: string, secret: string): void {
  mkdirSync(home(), { recursive: true })
  const value = id.trim() ? { id: id.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) } : {}
  writeFileSync(googleClientFile(), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  try { chmodSync(googleClientFile(), 0o600) } catch { /* Windows has no such permissions. */ }
}

const envClient = (): GoogleClient | null =>
  process.env.CASPIAN_GOOGLE_CLIENT_ID ? { id: process.env.CASPIAN_GOOGLE_CLIENT_ID, secret: process.env.CASPIAN_GOOGLE_CLIENT_SECRET || undefined } : null

const ownClient = (): GoogleClient | null => envClient() ?? savedClient()

export async function readGoogle(): Promise<Stored | null> {
  const s = readJsonFileSync<Stored>(googleFile())
  return s && typeof s.refresh === 'string' && typeof s.clientId === 'string' ? s : null
}

export async function writeGoogle(s: Stored): Promise<void> {
  await fs.mkdir(path.dirname(googleFile()), { recursive: true })
  const tmp = `${googleFile()}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(s, null, 2), { encoding: 'utf-8', mode: 0o600 })
  await fs.rename(tmp, googleFile())
}

let access: { token: string; expires: number; refresh: string } | null = null

export async function googleStatus(): Promise<GoogleStatus> {
  const s = await readGoogle()
  return {
    configured: !!ownClient() || !!s,
    client: envClient() ? 'env' : savedClient() ? 'file' : null,
    email: s?.email ?? null,
    granted: (Object.keys(SCOPES) as GooglePluginId[]).filter((p) => s?.scopes.includes(SCOPES[p])),
    needsReconnect: !!s?.needsReconnect
  }
}

/** Usable now: connected, not expired, and this plugin's permission granted. */
export async function googleGranted(plugin: GooglePluginId): Promise<boolean> {
  const st = await googleStatus()
  return !!st.email && !st.needsReconnect && st.granted.includes(plugin)
}

// ---- Sign in ------------------------------------------------------------------------------------

const b64url = (buf: Buffer): string => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

let signingIn: Promise<GoogleStatus> | null = null

/** "Sign in with Google" for `plugin`'s permission (plus any already granted): `openUrl` shows
 *  Google's page (the app opens the browser; the CLI opens it and prints the link), then this
 *  waits for the person to finish there. */
export function googleConnect(plugin: GooglePluginId, opts: { openUrl: (url: string) => void }): Promise<GoogleStatus> {
  return (signingIn ??= connect(plugin, opts).finally(() => (signingIn = null)))
}

async function connect(plugin: GooglePluginId, opts: { openUrl: (url: string) => void }): Promise<GoogleStatus> {
  const prev = await readGoogle()
  const c = ownClient() ?? (prev ? { id: prev.clientId, secret: prev.clientSecret } : null)
  if (!c) throw new Error(NO_GOOGLE_CLIENT)
  const keep = prev && !prev.needsReconnect && prev.clientId === c.id ? prev.scopes : []
  const scopes = [...new Set([...BASE_SCOPES, ...keep, SCOPES[plugin]])]
  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(24))

  let server: Server | null = null
  const got = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Google sign-in timed out. Try again.')), SIGN_IN_TIMEOUT_MS)
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/callback') {
        res.writeHead(404).end()
        return
      }
      const ok = url.searchParams.get('state') === state && !!url.searchParams.get('code')
      const denied = url.searchParams.get('error')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        `<!doctype html><meta charset="utf-8"><title>Caspian</title><body style="font:15px system-ui;padding:40px;text-align:center">` +
          (ok ? '<h2>Connected to Caspian</h2><p>You can close this tab and go back to Caspian.</p>' : '<h2>Not connected</h2><p>Go back to Caspian and try again.</p>') +
          '</body>'
      )
      clearTimeout(timer)
      const address = server?.address()
      const port = typeof address === 'object' && address ? address.port : 0
      if (ok) resolve({ code: url.searchParams.get('code')!, redirect: `http://127.0.0.1:${port}/callback` })
      else reject(new Error(denied === 'access_denied' ? 'Google access wasn’t allowed.' : 'Google sign-in didn’t finish. Try again.'))
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server!.address()
      const port = typeof address === 'object' && address ? address.port : 0
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      auth.search = new URLSearchParams({
        client_id: c.id,
        redirect_uri: `http://127.0.0.1:${port}/callback`,
        response_type: 'code',
        scope: scopes.join(' '),
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        include_granted_scopes: 'true',
        // Always ask, so Google sends a refresh token even when it was granted before.
        prompt: 'consent',
        ...(prev?.email ? { login_hint: prev.email } : {})
      }).toString()
      opts.openUrl(auth.toString())
    })
  }).finally(() => {
    ;(server as Server | null)?.close()
  })

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.id,
      ...(c.secret ? { client_secret: c.secret } : {}),
      code: got.code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: got.redirect
    })
  })
  const tok = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string; error_description?: string }
  if (!res.ok || !tok.access_token) throw new Error(`Google sign-in failed: ${tok.error_description ?? res.status}.`)
  const refresh = tok.refresh_token ?? (prev && !prev.needsReconnect && prev.clientId === c.id ? prev.refresh : null)
  if (!refresh) throw new Error('Google didn’t give Caspian lasting access. Try again.')
  const granted = (tok.scope ?? '').split(/\s+/).filter(Boolean)
  if (!granted.includes(SCOPES[plugin])) throw new Error('Caspian needs the permission Google asked about — tick its box on Google’s screen, then try again.')
  await writeGoogle({ email: emailFromIdToken(tok.id_token) ?? prev?.email ?? '', scopes: granted, refresh, clientId: c.id, clientSecret: c.secret })
  access = { token: tok.access_token, expires: Date.now() + ((tok.expires_in ?? 3600) - 60) * 1000, refresh }
  return googleStatus()
}

function emailFromIdToken(idToken?: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split('.')[1], 'base64url').toString('utf-8')) as { email?: string }
    return payload.email ?? null
  } catch {
    return null
  }
}

/** Signs out of Google: revokes Caspian's access and forgets it (app and CLI alike). */
export async function googleDisconnect(): Promise<GoogleStatus> {
  const s = await readGoogle()
  if (s?.refresh) {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: s.refresh })
    }).catch(() => undefined)
  }
  await fs.rm(googleFile(), { force: true })
  access = null
  return googleStatus()
}

// ---- API calls ----------------------------------------------------------------------------------

async function accessToken(): Promise<string> {
  const s = await readGoogle()
  if (!s || s.needsReconnect) throw new Error('Google isn’t connected.')
  // A token from before a reconnect (here or in the other app) is no good.
  if (access && access.refresh === s.refresh && access.expires > Date.now()) return access.token
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: s.clientId, ...(s.clientSecret ? { client_secret: s.clientSecret } : {}), refresh_token: s.refresh, grant_type: 'refresh_token' })
  })
  const tok = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string }
  if (tok.error === 'invalid_grant') {
    await writeGoogle({ ...s, needsReconnect: true })
    throw new Error('Google sign-in expired. Reconnect it.')
  }
  if (!res.ok || !tok.access_token) throw new Error('Couldn’t reach Google.')
  access = { token: tok.access_token, expires: Date.now() + ((tok.expires_in ?? 3600) - 60) * 1000, refresh: s.refresh }
  return access.token
}

async function google<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`Google answered ${res.status}.`)
  return (await res.json()) as T
}

/** The next 7 days of the primary calendar, as plain lines. */
export async function upcomingEvents(): Promise<string> {
  const now = new Date()
  const until = new Date(now.getTime() + 7 * 24 * 3600 * 1000)
  const q = new URLSearchParams({ timeMin: now.toISOString(), timeMax: until.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '30' })
  const data = await google<{ items?: { summary?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string }; location?: string }[] }>(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`
  )
  const lines = (data.items ?? []).map((e) => {
    const start = e.start?.dateTime ?? (e.start?.date ? `${e.start.date} (all day)` : '?')
    const end = e.end?.dateTime ? ` – ${e.end.dateTime}` : ''
    return `- ${start}${end}: ${(e.summary ?? '(no title)').slice(0, 200)}${e.location ? ` @ ${e.location.slice(0, 120)}` : ''}`
  })
  return lines.length ? lines.join('\n') : 'No events in the next 7 days.'
}

/** The newest inbox messages from the last 7 days: sender, subject, date and Gmail's snippet. */
export async function recentEmails(): Promise<string> {
  const list = await google<{ messages?: { id: string }[] }>(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${new URLSearchParams({ maxResults: '15', q: 'in:inbox newer_than:7d' })}`
  )
  const msgs = await Promise.all(
    (list.messages ?? []).map((m) =>
      google<{ snippet?: string; labelIds?: string[]; payload?: { headers?: { name: string; value: string }[] } }>(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`
      ).catch(() => null)
    )
  )
  const lines = msgs.filter(Boolean).map((m) => {
    const h = (n: string): string => m!.payload?.headers?.find((x) => x.name.toLowerCase() === n.toLowerCase())?.value ?? ''
    const unread = m!.labelIds?.includes('UNREAD') ? ' [unread]' : ''
    return `- ${h('Date')} — from ${h('From').slice(0, 120)}${unread}\n  Subject: ${h('Subject').slice(0, 200)}\n  ${(m!.snippet ?? '').slice(0, 300)}`
  })
  return lines.length ? lines.join('\n') : 'No inbox messages in the last 7 days.'
}
