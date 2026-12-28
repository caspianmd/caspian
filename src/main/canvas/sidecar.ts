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

const notices: string[] = []
let noticeListener: (() => void) | null = null

/** Told whenever there is a notice to collect with `takeSidecarNotices`. */
export function onSidecarNotice(listener: () => void): void {
  noticeListener = listener
}

/** One line for each project that turned out to have two different copies of its saved data.
 *  Kept until collected, since a workbench can open before there is a window to show them. */
export function takeSidecarNotices(): string[] {
  return notices.splice(0)
}

function notify(line: string): void {
  notices.push(line)
  noticeListener?.()
}

interface Migration {
  target: string
  /** The old-path copy was newer and replaced a different one already at the new path. */
  replaced: boolean
}

const migrations = new Map<string, Promise<Migration>>()

/** Idempotent, byte-preserving migration to the new path. If both files exist and differ, the
 *  one modified last stays live, the other is kept beside it as sidecar.legacy-….json, and a
 *  notice says so. Nothing is discarded. */
export async function migrateProjectSidecar(folder: string): Promise<string> {
  return (await migrateOnce(folder)).target
}

function migrateOnce(folder: string): Promise<Migration> {
  const key = path.resolve(folder)
  const pending = migrations.get(key)
  if (pending) return pending
  const run = migrateSidecar(key).finally(() => { migrations.delete(key) })
  migrations.set(key, run)
  return run
}

/** Copies without ever overwriting, keeping the modified time that says which copy is newer. */
async function copyKeepingTime(from: string, to: string): Promise<void> {
  const { atime, mtime } = await fs.stat(from)
  await fs.copyFile(from, to, constants.COPYFILE_EXCL)
  await fs.utimes(to, atime, mtime)
}

/** Keeps a copy of `file` beside the sidecar; returns its project-relative name. */
async function setAside(folder: string, file: string): Promise<string> {
  const name = `sidecar.legacy-${randomUUID()}.json`
  await copyKeepingTime(file, path.join(folder, '.caspian', name))
  return `.caspian/${name}`
}

async function migrateSidecar(folder: string): Promise<Migration> {
  const legacy = path.join(folder, 'sidecar.json')
  const target = path.join(folder, SIDECAR_REL_PATH)
  const lstat = (file: string) => fs.lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  const stat = await lstat(legacy)
  if (!stat) return { target, replaced: false }
  if (!stat.isFile()) throw new Error(`Cannot migrate a non-file sidecar: ${legacy}`)
  const metadata = path.dirname(target)
  const metadataStat = await lstat(metadata)
  if (metadataStat && !metadataStat.isDirectory()) throw new Error(`Project metadata must be a directory: ${metadata}`)
  await fs.mkdir(metadata, { recursive: true })
  const current = await lstat(target)
  if (!current) {
    await copyKeepingTime(legacy, target)
  } else {
    if (!current.isFile()) throw new Error(`Cannot migrate onto a non-file sidecar: ${target}`)
    const [oldData, newData] = await Promise.all([fs.readFile(legacy), fs.readFile(target)])
    if (!oldData.equals(newData)) {
      // Equal times: neither is older, so the one already at the new path stays.
      const replaced = stat.mtimeMs > current.mtimeMs
      const kept = await setAside(folder, replaced ? target : legacy)
      // A rename replaces the target in one step and keeps the newer file's time.
      if (replaced) await fs.rename(legacy, target)
      else await fs.unlink(legacy)
      notify(`${path.basename(folder)}: found two different copies of its saved data. Using the newer one; the older is kept as ${kept}.`)
      return { target, replaced }
    }
  }
  await fs.unlink(legacy)
  return { target, replaced: false }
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
  const folder = canvasFolderAbs(vault, canvasId)
  const { target: abs, replaced } = await migrateOnce(folder)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  // Newer data has just arrived from the old path, and this write is about to replace it.
  if (replaced) {
    const kept = await setAside(folder, abs)
    notify(`${path.basename(folder)}: newer saved data found at the old path is also kept as ${kept}.`)
  }
  await fs.writeFile(abs, JSON.stringify(data, null, 2), 'utf-8')
}
