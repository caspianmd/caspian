import { promises as fs } from 'fs'
import path from 'path'
import { vaultCanvasTypesRoot } from '../resourcePaths'

/** Which of a Workbench's files a backup holds, and where each lands on restore. */

/** The one subtree left out of a backup (and preserved across an overwrite
 *  restore): deleted-note clutter isn't worth carrying. POSIX form — every
 *  relPath in this module is normalised to forward slashes. */
const TRASH_PREFIX = '.caspian/trash'

/** Folders never included in a backup — see `walk`. Dependencies are rebuilt on first use; a
 *  `.git` copied into the backup's own clone would overwrite it. */
const SKIPPED_DIRS = new Set(['.venv', 'node_modules', '__pycache__', '.git'])

/** Everything past `walk`'s exclusions (`.caspian/trash/`, `.venv`/`node_modules`/
 *  `__pycache__`/`.git`) as vault-relative, forward-slash paths. Project .caspian/sidecar.json
 *  is included; only the workbench's own .caspian/trash subtree is excluded. */
export async function listBackupFiles(vaultPath: string): Promise<string[]> {
  const out: string[] = []
  await walk(vaultPath, '', out)
  return out
}

async function walk(root: string, dir: string, out: string[]): Promise<void> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(path.join(root, dir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (rel === TRASH_PREFIX || rel.startsWith(`${TRASH_PREFIX}/`)) continue
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue
      await walk(root, rel, out)
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
}

/** Path prefix older backups used for canvas *type* code, from when it lived
 *  per-machine under <userData>/canvases instead of inside the vault. Restoring
 *  still maps this prefix to the vault's canvas types dir. */
export const LEGACY_CANVAS_TYPES_PREFIX = '.caspian-canvas-types'

/** Where a backup entry lands under `destRoot`: its own path, except the legacy
 *  canvas-types prefix, which goes to the vault's canvas types dir. */
export function restoredPath(destRoot: string, rel: string): string {
  if (rel === LEGACY_CANVAS_TYPES_PREFIX || rel.startsWith(`${LEGACY_CANVAS_TYPES_PREFIX}/`)) {
    return path.join(vaultCanvasTypesRoot(destRoot), rel.slice(LEGACY_CANVAS_TYPES_PREFIX.length + 1))
  }
  return path.join(destRoot, rel)
}

/** Where an overwrite restore puts what it would otherwise destroy. */
export const RESTORE_ASIDE_PREFIX = 'before-restore-'

export interface Overwritten {
  /** How many files were moved aside: not in the backup, or different from it. */
  moved: number
  /** Where they are, relative to the Workbench; null when nothing had to move. */
  folder: string | null
}

/**
 * Makes `root` match a backup without deleting anything. A file the backup doesn't hold (ignored
 * by git, or never committed) or holds differently is moved into `.caspian/trash/before-restore-…`
 * under its own path. Installed dependencies and `.git` folders are left where they are.
 */
export async function overwriteFromBackup(
  root: string,
  files: { from: string; to: string }[],
  stamp = new Date().toISOString().replace(/[:.]/g, '-')
): Promise<Overwritten> {
  const fold = (p: string): string => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase())
  const incoming = new Map(files.map((f) => [fold(f.to), f.from]))
  const folder = `${TRASH_PREFIX}/${RESTORE_ASIDE_PREFIX}${stamp}`
  let moved = 0

  const moveAside = async (abs: string): Promise<void> => {
    const to = path.join(root, folder, path.relative(root, abs))
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.rename(abs, to)
    moved++
  }

  const clear = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      const abs = path.join(root, rel)
      if (rel === TRASH_PREFIX) continue
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue
        const before = moved
        await clear(rel)
        // Only folders this restore emptied; `rmdir` refuses one with anything left in it.
        if (moved > before) await fs.rmdir(abs).catch(() => undefined)
        continue
      }
      const from = incoming.get(fold(abs))
      if (from && entry.isFile() && (await fs.readFile(from)).equals(await fs.readFile(abs))) continue
      await moveAside(abs)
    }
  }
  await clear('')

  for (const { from, to } of files) {
    // A folder standing where the backup has a file.
    if ((await fs.stat(to).catch(() => null))?.isDirectory()) await moveAside(to)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to)
  }
  return { moved, folder: moved ? folder : null }
}

export async function uniqueSiblingDir(parent: string, baseName: string): Promise<string> {
  for (let n = 0; ; n++) {
    const candidate = path.join(parent, n === 0 ? baseName : `${baseName} ${n + 1}`)
    try {
      await fs.access(candidate)
    } catch {
      return candidate
    }
  }
}
