import { BrowserWindow, dialog, session, systemPreferences, type WebContents } from 'electron'
import type { CanvasManager } from './canvasManager'
import { parseCanvasUrl } from './canvasUrl'
import { CANVAS_SCHEME } from './protocol'

/** The user's answer per canvas id, kept until the app quits — the same "ask once per
 *  visit" feel a browser gives a site. */
const decisions = new Map<string, boolean>()
/** One prompt per canvas at a time, even if it calls getUserMedia twice in a row. */
const pending = new Map<string, Promise<boolean>>()
let cameraPluginEnabled = false

/** Camera use in canvases requires the global Camera plugin and the canvas capability. */
export function setCameraPluginEnabled(enabled: boolean): void {
  cameraPluginEnabled = enabled
  if (!enabled) decisions.clear()
}

/** The canvas a permission request came from, or null if it isn't a canvas frame served
 *  from its own origin. */
function canvasIdOf(requestingUrl: string | undefined): string | null {
  if (!requestingUrl?.startsWith(`${CANVAS_SCHEME}:`)) return null
  try {
    const { canvasId, hostMatches } = parseCanvasUrl(requestingUrl)
    return hostMatches ? canvasId : null
  } catch {
    return null
  }
}

async function askUser(canvasManager: CanvasManager, canvasId: string, wc: WebContents): Promise<boolean> {
  const name = canvasManager.getManifest(canvasId)?.name ?? canvasId
  const win = BrowserWindow.fromWebContents(wc)
  const options = {
    type: 'question' as const,
    buttons: ['Allow', 'Block'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    message: `Allow "${name}" to use your camera?`,
    detail: 'It will see live video from your camera while it’s open. Caspian remembers your choice until you quit the app.'
  }
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  if (response !== 0) return false
  // macOS also gates the camera per app; this shows the system prompt the first time.
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('camera') !== 'granted') {
    return systemPreferences.askForMediaAccess('camera')
  }
  return true
}

/** Must run after `app.whenReady()`. Lets a canvas with the approved `camera` capability
 *  open a live camera stream with getUserMedia, after the user allows it — like a website
 *  in a browser. Everything else keeps Electron's default (granted) behavior, which is
 *  what the app had before any handler was installed. */
export function registerCanvasCameraPermission(canvasManager: CanvasManager): void {
  const ses = session.defaultSession

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== 'media' || !details.requestingUrl?.startsWith(`${CANVAS_SCHEME}:`)) {
      callback(true)
      return
    }
    const canvasId = canvasIdOf(details.requestingUrl)
    const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
    const videoOnly = mediaTypes.length > 0 && mediaTypes.every((t) => t === 'video')
    if (!cameraPluginEnabled || !canvasId || !videoOnly || !canvasManager.hasCapability(canvasId, 'camera')) {
      callback(false)
      return
    }
    const decided = decisions.get(canvasId)
    if (decided !== undefined) {
      callback(decided)
      return
    }
    let ask = pending.get(canvasId)
    if (!ask) {
      ask = askUser(canvasManager, canvasId, wc)
        .catch(() => false)
        .then((allowed) => {
          decisions.set(canvasId, allowed)
          pending.delete(canvasId)
          return allowed
        })
      pending.set(canvasId, ask)
    }
    void ask.then(callback)
  })

  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => {
    if (permission !== 'media' || !details.requestingUrl?.startsWith(`${CANVAS_SCHEME}:`)) return true
    const canvasId = canvasIdOf(details.requestingUrl)
    if (!cameraPluginEnabled || !canvasId || details.mediaType === 'audio') return false
    return decisions.get(canvasId) === true && canvasManager.hasCapability(canvasId, 'camera')
  })
}
