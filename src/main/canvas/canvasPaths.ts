import { promises as fs } from 'fs'
import path from 'path'
import type { VaultManager } from '../vault/vaultManager'
import { canvasFolderName } from '../../../shared/canvasId'

export function canvasFolderAbs(vault: VaultManager, canvasId: string): string {
  return path.join(vault.vaultPath, canvasFolderName(canvasId))
}

/** Absolute path to a canvas's backend directory (contains package.json, index.js, node_modules, etc.). */
export function canvasBackendDirAbs(vault: VaultManager, canvasId: string): string {
  return path.join(canvasFolderAbs(vault, canvasId), 'backend')
}

const ILLEGAL_CHARS = /[<>:"/\\|?*\x00-\x1f]/g

function sanitizeTitle(title: string): string {
  const cleaned = title.replace(ILLEGAL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
  return cleaned || 'Canvas'
}

/** Picks a filesystem-safe, human-readable, collision-free directory name for a canvas
 *  instance from its title — checked against every existing top-level vault folder (not
 *  just other instances of the same type), since the folder namespace is flat.
 *  `excludeFolder` is the canvas's own current folder name, when renaming — otherwise a
 *  rename to (a case/whitespace variant of) its own current name would collide with
 *  itself and get needlessly suffixed. */
export async function uniqueCanvasSlug(vault: VaultManager, title: string, excludeFolder?: string): Promise<string> {
  const base = sanitizeTitle(title)
  let candidate = base
  let n = 2
  while (candidate !== excludeFolder && (await exists(path.join(vault.vaultPath, candidate)))) {
    candidate = `${base} (${n})`
    n++
  }
  return candidate
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}
