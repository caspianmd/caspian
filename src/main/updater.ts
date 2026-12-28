import { REPO_URL } from '../../cli/src/links.js'
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { lookup } from 'dns/promises'
import { IPC, type UpdateStatus } from '../../shared/ipc'
import { readAppPrefs } from './appSettings'
import type { AppState } from './state'

autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false

let latest: UpdateStatus = { state: 'idle' }

function broadcast(state: AppState, status: UpdateStatus): void {
  latest = status
  for (const win of state.windows) {
    if (!win.isDestroyed()) win.webContents.send(IPC.onUpdateStatus, status)
  }
}

/** A DNS lookup against a fixed, reliable host — independent of the (currently
 *  placeholder) update feed itself — used to tell "no internet" apart from "feed is
 *  unreachable/misconfigured" before bothering the user or the updater with either. */
async function isOnline(): Promise<boolean> {
  try {
    await lookup('one.one.one.one')
    return true
  } catch {
    return false
  }
}

/** Wires the autoUpdater's event stream to every open window. Call once at startup. */
export function registerUpdater(state: AppState): void {
  autoUpdater.on('checking-for-update', () => broadcast(state, { state: 'checking' }))
  autoUpdater.on('update-not-available', () => broadcast(state, { state: 'up-to-date' }))
  autoUpdater.on('update-available', (info) =>
    broadcast(state, {
      state: 'available',
      info: { version: info.version, releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null }
    })
  )
  autoUpdater.on('download-progress', (p) => broadcast(state, { state: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (info) =>
    broadcast(state, {
      state: 'downloaded',
      info: { version: info.version, releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : null }
    })
  )
  autoUpdater.on('error', (err) => broadcast(state, { state: 'error', message: err.message }))
}

/** "Check for updates" button in Settings — a user-initiated check always surfaces its
 *  result (including failures) rather than swallowing them the way startup's does. */
export async function checkForUpdates(state: AppState): Promise<void> {
  if (!app.isPackaged) {
    broadcast(state, { state: 'error', message: 'Updates can only be checked from an installed build, not a dev run.' })
    return
  }
  if (!(await isOnline())) {
    broadcast(state, { state: 'error', message: 'No internet connection.' })
    return
  }
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    broadcast(state, { state: 'error', message: err instanceof Error ? err.message : 'Could not check for updates.' })
  }
}

/** Startup's silent check, gated on the "Automatically check for updates" preference —
 *  only ever surfaces an actual 'available' update; connectivity issues, dev runs, and
 *  feed errors are swallowed instead of greeting the user with an error they never asked
 *  to see. */
export async function maybeAutoCheckForUpdates(state: AppState): Promise<void> {
  const prefs = await readAppPrefs()
  if (!prefs.autoCheckUpdates) return
  if (!app.isPackaged) return
  if (!(await isOnline())) return
  try {
    await autoUpdater.checkForUpdates()
  } catch {
    // Silent — this is a background check, not a user-initiated one.
  }
}

/** Downloads (skipped if already downloaded) then installs and restarts. Only returns
 *  early on failure — success ends with the app quitting. */
export async function installUpdate(state: AppState): Promise<void> {
  try {
    if (latest.state !== 'downloaded') {
      await autoUpdater.downloadUpdate()
    }
    autoUpdater.quitAndInstall()
    // On success the app quits within seconds. Still running means the installer never
    // started — on Windows that's usually Smart App Control or antivirus blocking it
    // (it fails silently, with no prompt), so say so instead of leaving the button dead.
    setTimeout(() => {
      broadcast(state, {
        state: 'error',
        message:
          process.platform === 'win32'
            ? `Windows didn’t start the installer — Smart App Control or antivirus may have blocked it. Download the latest installer from ${REPO_URL}/releases/latest and run it.`
            : `The installer didn’t start. Download the latest version from ${REPO_URL}/releases/latest.`
      })
    }, 20_000).unref()
  } catch (err) {
    broadcast(state, { state: 'error', message: err instanceof Error ? err.message : 'Could not install the update.' })
  }
}
