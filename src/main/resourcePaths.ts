import { app } from 'electron'
import path from 'path'

/** Base directory for bundled, non-code resources (canvases, sample vault content). */
function resourcesBase(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}

export function canvasesRoot(): string {
  return path.join(resourcesBase(), 'canvases')
}

/** A vault's own canvas types (AI-built, cloned, duplicated, "From Your Own Canvas")
 *  and per-instance renderer forks, kept inside the vault so a Workbench folder is
 *  self-contained — copying, moving or backing it up carries its canvas code too. */
export function vaultCanvasTypesRoot(vaultPath: string): string {
  return path.join(vaultPath, '.caspian', 'canvas-types')
}

/** Where user canvas types lived before they moved into the vault — one shared,
 *  per-machine folder. Only read by migrateCanvasTypes.ts, to copy them into the vault. */
export function legacyUserCanvasesRoot(): string {
  return path.join(app.getPath('userData'), 'canvases')
}

let activeVaultPath: string | null = null

/** Set by AppState whenever a vault opens or closes. */
export function setActiveVaultPath(vaultPath: string | null): void {
  activeVaultPath = vaultPath
}

/** The open vault's canvas types dir, or null with no vault open. */
export function activeCanvasTypesRoot(): string | null {
  return activeVaultPath ? vaultCanvasTypesRoot(activeVaultPath) : null
}

/** Where canvases the user creates or installs get written — the open vault's
 *  `vaultCanvasTypesRoot()`. Unlike `canvasesRoot()`, this is writable (the packaged
 *  app's resources dir is read-only once installed). */
export function userCanvasesRoot(): string {
  const root = activeCanvasTypesRoot()
  if (!root) throw new Error('No folder is open.')
  return root
}

/** True when `dir` is a canvas-type folder under the open vault's canvas types dir
 *  (an AI-generated or "From Your Own Canvas" type) — as opposed to a bundled
 *  type under the packaged, read-only `canvasesRoot()`. The "Change this canvas"
 *  AI-revise flow only ever writes into these. */
export function isUnderUserCanvases(dir: string): boolean {
  const userRoot = activeCanvasTypesRoot()
  if (!userRoot) return false
  const root = path.resolve(userRoot)
  const rel = path.relative(root, path.resolve(dir))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** Runtime window/taskbar icon (separate from the packaged app icon, which
 *  electron-builder embeds directly into the exe/app bundle from `build/icon.png`). */
export function appIconPath(): string {
  return path.join(resourcesBase(), 'app-icon.png')
}
