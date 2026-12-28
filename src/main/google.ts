import { shell } from 'electron'
import type { GooglePluginId, GoogleStatus } from '../../shared/ipc'
import {
  googleConnect as connectShared,
  googleDisconnect as disconnectShared,
  googleStatus as statusShared,
  saveGoogleClient,
  recentEmails,
  upcomingEvents,
} from '../../cli/src/google.js'

/**
 * The desktop side of the Google Calendar and Gmail plugins. The connection itself — sign-in,
 * the token, Calendar and Gmail reads — is cli/src/google.ts, shared with the caspian CLI
 * through ~/.caspian/google.json, so one "Sign in with Google" covers both.
 *
 * Signing in uses your own OAuth client (docs/google-oauth.md), set in the Plugins drawer or in
 * CASPIAN_GOOGLE_CLIENT_ID / _SECRET.
 */

export { recentEmails, upcomingEvents }

export const googleStatus = (): Promise<GoogleStatus> => statusShared()

export const googleConnect = (plugin: GooglePluginId): Promise<GoogleStatus> =>
  connectShared(plugin, { openUrl: (url) => void shell.openExternal(url) })

export const googleDisconnect = (): Promise<GoogleStatus> => disconnectShared()

export function googleSetClient(id: string, secret: string): Promise<GoogleStatus> {
  saveGoogleClient(id, secret)
  return statusShared()
}
