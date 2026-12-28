import { app, BrowserWindow } from 'electron'
import { registerCanvasSchemePrivileges, registerCanvasProtocolHandler } from './canvas/protocol'
import { CanvasManager } from './canvas/canvasManager'
import { activeCanvasTypesRoot, canvasesRoot } from './resourcePaths'
import { AppState } from './state'
import { registerIpcHandlers } from './ipc/register'
import { registerUpdater, maybeAutoCheckForUpdates } from './updater'
import { ensureCliOnPath } from './cliInstall'
import { warmModelTable } from './canvas/modelTable'
import { sweepStaleRepos } from './canvas/repoClone'
import { maybeGitAutoBackup } from './canvas/gitBackup'
import { createAppWindow, type CreateWindowOptions } from './window'
import { stopAllBackends } from './canvas/backendProcess'
import { registerCanvasCameraPermission, setCameraPluginEnabled } from './canvas/cameraPermission'
import { readAppPrefs } from './appSettings'
import { watchCliDrafts } from './cliDrafts'
import { watchCliTasks } from './cliTasks'

/** The automatic git backup fires at a specific hour rather than "at least once per
 *  24h" — checked more often so it actually lands within that hour instead of up
 *  to 3h late. `maybeGitAutoBackup` itself no-ops outside the chosen hour and
 *  after the day's backup has already run. */
const GIT_AUTO_BACKUP_CHECK_MS = 15 * 60 * 1000

// A development build can run beside the installed Caspian with its own data folder
// (installed project types, settings, sign-in): CASPIAN_USER_DATA=<folder>. Set before the
// single-instance lock below, which is per data folder.
if (process.env.CASPIAN_USER_DATA) app.setPath('userData', process.env.CASPIAN_USER_DATA)

registerCanvasSchemePrivileges()

let state: AppState
function spawnWindow(opts: CreateWindowOptions = {}): BrowserWindow {
  const win = createAppWindow(opts)
  state.windows.push(win)
  win.on('closed', () => {
    state.windows = state.windows.filter((w) => w !== win)
  })
  return win
}

// Only one instance per data folder: a second launch focuses the running window.
const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    state?.mainWindow?.show()
    state?.mainWindow?.focus()
  })

  void app.whenReady().then(async () => {
    const canvasManager = new CanvasManager(() => {
      const userRoot = activeCanvasTypesRoot()
      return userRoot ? [canvasesRoot(), userRoot] : [canvasesRoot()]
    })
    await canvasManager.load()
    setCameraPluginEnabled((await readAppPrefs()).plugins.camera)
    state = new AppState(canvasManager)

    registerCanvasProtocolHandler(canvasManager, state)
    registerCanvasCameraPermission(canvasManager)
    registerIpcHandlers(state, spawnWindow)
    registerUpdater(state)

    const win = spawnWindow()
    state.mainWindow = win
    void maybeAutoCheckForUpdates(state)
    warmModelTable()
    void ensureCliOnPath() // the bundled `caspian` command (cli/), on PATH for new terminals
    watchCliDrafts(state) // sessions the CLI left as temporary projects
    watchCliTasks(state) // the CLI's background tasks, for the Tasks drawer
    void sweepStaleRepos() // temp clones from a session that never finished a "From a public repo" build

    // Automatic git backup: a short debounce after any vault opens, plus a periodic sweep
    // so a long-running session still backs up daily.
    let backupKick: NodeJS.Timeout | undefined
    state.onVaultOpened = () => {
      clearTimeout(backupKick)
      backupKick = setTimeout(() => {
        void maybeGitAutoBackup(state)
      }, 30_000)
    }
    setInterval(() => void maybeGitAutoBackup(state), GIT_AUTO_BACKUP_CHECK_MS)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        state.mainWindow = spawnWindow()
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // before-quit doesn't wait for async work — hold the quit until the backends
  // are actually dead, or a forked child outlives the app as an orphan. The 5s
  // fallback keeps a wedged child from blocking quit forever.
  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    quitting = true
    event.preventDefault()
    const deadline = new Promise<void>((resolve) => setTimeout(resolve, 5000))
    void Promise.race([stopAllBackends(state), deadline]).finally(() => app.quit())
  })
}
