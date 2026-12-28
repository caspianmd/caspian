import { constants, promises as fs } from 'fs'
import { randomUUID } from 'crypto'
import path from 'path'
import type { VaultManager } from '../vault/vaultManager'
import { canvasFolderAbs } from './canvasPaths'

export const SIDECAR_REL_PATH = '.caspian/sidecar.json'

/** Old data-history snapshots and backups can still name the former root-level file. */
export function currentProjectDataPath(rel: string): string {
  return rel === 'sidecar.json' ? SIDECAR_REL_PATH : rel
}

export function sidecarAbsPath(vault: VaultManager, canvasId: string): string {
  return path.join(canvasFolderAbs(vault, canvasId), SIDECAR_REL_PATH)
}

const migrations = new Map<string, Promise<string>>()

/** Idempotent, byte-preserving migration. Never replace a sidecar already at the new path.
 * If both files differ, keep the new one active and archive the legacy copy beside it. */
export function migrateProjectSidecar(folder: string): Promise<string> {
  const key = path.resolve(folder)
  const pending = migrations.get(key)
  if (pending) return pending
  const run = migrateSidecar(key).finally(() => { migrations.delete(key) })
  migrations.set(key, run)
  return run
}

async function migrateSidecar(folder: string): Promise<string> {
  const legacy = path.join(folder, 'sidecar.json')
  const target = path.join(folder, SIDECAR_REL_PATH)
  const stat = await fs.lstat(legacy).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (!stat) return target
  if (!stat.isFile()) throw new Error(`Cannot migrate a non-file sidecar: ${legacy}`)
  const metadata = path.dirname(target)
  const metadataStat = await fs.lstat(metadata).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (metadataStat && !metadataStat.isDirectory()) throw new Error(`Project metadata must be a directory: ${metadata}`)
  await fs.mkdir(metadata, { recursive: true })
  try {
    await fs.copyFile(legacy, target, constants.COPYFILE_EXCL)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    const [oldData, newData] = await Promise.all([fs.readFile(legacy), fs.readFile(target)])
    if (!oldData.equals(newData)) {
      await fs.copyFile(legacy, path.join(metadata, `sidecar.legacy-${randomUUID()}.json`), constants.COPYFILE_EXCL)
    }
  }
  await fs.unlink(legacy)
  return target
}

/** Only live, top-level projects: leave workbench metadata, trash and snapshots alone. */
export async function migrateVaultSidecars(vaultPath: string): Promise<void> {
  for (const entry of await fs.readdir(vaultPath, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) {
      await migrateProjectSidecar(path.join(vaultPath, entry.name))
    }
  }
}

export async function readSidecar(vault: VaultManager, canvasId: string): Promise<unknown> {
  const abs = await migrateProjectSidecar(canvasFolderAbs(vault, canvasId))
  try {
    const raw = await fs.readFile(abs, 'utf-8')
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

export async function writeSidecar(vault: VaultManager, canvasId: string, data: unknown): Promise<void> {
  const abs = await migrateProjectSidecar(canvasFolderAbs(vault, canvasId))
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, JSON.stringify(data, null, 2), 'utf-8')
}
