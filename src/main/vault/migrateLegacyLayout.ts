import { promises as fs } from 'fs'
import path from 'path'
import type { VaultManager } from './vaultManager'

const LEGACY_CANVASES_DIR = 'canvases'

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function isEmptyDir(p: string): Promise<boolean> {
  try {
    return (await fs.readdir(p)).length === 0
  } catch {
    return false
  }
}

async function rmIfEmpty(p: string): Promise<void> {
  if (await isEmptyDir(p)) {
    try {
      await fs.rmdir(p)
    } catch {
      /* best effort */
    }
  }
}

/** Moves every child of `fromDir` into `toDir`, merging if `toDir` already exists (e.g. a
 *  user-created top-level folder happens to share a canvas's name) — a straight
 *  `fs.rename(fromDir, toDir)` would fail in that case since the target isn't empty. */
async function mergeDirInto(fromDir: string, toDir: string): Promise<void> {
  if (!(await exists(toDir))) {
    await fs.rename(fromDir, toDir)
    return
  }
  const entries = await fs.readdir(fromDir, { withFileTypes: true })
  for (const entry of entries) {
    const from = path.join(fromDir, entry.name)
    const to = path.join(toDir, entry.name)
    // Left under the legacy dir rather than clobber: a rename would replace a same-named file.
    if (await exists(to)) continue
    await fs.rename(from, to).catch(() => undefined)
  }
  await rmIfEmpty(fromDir)
}

/**
 * One-time-per-open reorganization from the old shared layout (`<vault>/canvases/<name>/…`)
 * into the new one where each canvas is a single self-contained top-level folder. Safe to
 * run on every vault open — a vault that's already in the new shape (or was never in the
 * old one) has nothing to do here and returns immediately.
 */
export async function migrateLegacyLayout(vault: VaultManager): Promise<void> {
  const legacyCanvasesDir = path.join(vault.vaultPath, LEGACY_CANVASES_DIR)
  if (!(await exists(legacyCanvasesDir))) return

  // Each <vault>/canvases/<name>/ becomes <vault>/<name>/ directly — carries its
  // assets/ and sidecar.json with it in one move.
  const entries = await fs.readdir(legacyCanvasesDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    await mergeDirInto(path.join(legacyCanvasesDir, entry.name), path.join(vault.vaultPath, entry.name))
  }
  await rmIfEmpty(legacyCanvasesDir)
}
