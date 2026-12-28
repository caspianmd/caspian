import { app, BrowserWindow, shell } from 'electron'
import { join } from 'path'
import { appIconPath } from './resourcePaths'

/** No per-window options today — kept so callers have one place to add them. */
export type CreateWindowOptions = Record<string, never>

/** Creates one app window. Used both for the app's first window and for every window
 *  spawned later via "Open in new window" — they all point at the same main-process
 *  vault state (ipcMain.handle is global, not per-window), so a second window just
 *  shows the same already-open vault. */
export function createAppWindow(_opts: CreateWindowOptions = {}): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#10191e',
    autoHideMenuBar: true,
    // The packaged app's exe/bundle icon comes from electron-builder's `build.*.icon`
    // config (build/icon.png) instead — this is the runtime window/taskbar icon,
    // which matters most on Linux and during unpackaged dev runs.
    icon: appIconPath(),
    // Ditch the native white title bar (it read as a foreign OS chrome slapped on top
    // of a dark app) in favor of a themed one: the OS still draws minimize/maximize/
    // close, recolored to match, sitting in the same row as our own tab bar / canvas
    // dock header (both styled to that row's height in the renderer). macOS gets the
    // default traffic-light treatment from `titleBarStyle: 'hidden'` alone — the
    // Windows/Linux-only `titleBarOverlay` option isn't valid there.
    titleBarStyle: 'hidden',
    ...(process.platform !== 'darwin'
      ? { titleBarOverlay: { color: '#172228', symbolColor: '#b1c2c7', height: 52 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.on('ready-to-show', () => win.show())
  // Defensive fallback: 'ready-to-show' can fail to fire (GPU/compositor stalls, some VM
  // or remote-desktop setups) and leave a fully-loaded window permanently invisible with
  // no error anywhere — the window exists, has real content, just never gets WS_VISIBLE
  // set. Show it anyway after a short grace period if that happens; a no-op once the
  // window has already shown normally.
  const showFallback = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show()
  }, 3000)
  win.once('show', () => clearTimeout(showFallback))

  if (!app.isPackaged) {
    win.webContents.on('console-message', (_e, _level, message, line, sourceId) => {
      console.log(`[renderer] ${message} (${sourceId}:${line})`)
    })
  }

  win.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    const base = process.env['ELECTRON_RENDERER_URL']
    void win.loadURL(base)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}
