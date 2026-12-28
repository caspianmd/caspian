import { promises as fs } from 'fs'
import path from 'path'
import { listInstances } from './instances'
import { FORKS_DIRNAME, forkFolderName } from './canvasManager'
import { legacyUserCanvasesRoot, vaultCanvasTypesRoot } from '../resourcePaths'
import type { VaultManager } from '../vault/vaultManager'

/** User canvas types (canvas.json, dist/, versions/, and a published project's
 *  database.json/spaces.json) and per-instance renderer forks used to live in one
 *  per-machine folder, <userData>/canvases, outside every vault. They now live in
 *  the vault (resourcePaths.ts#vaultCanvasTypesRoot). On open, copy over whatever
 *  this vault's projects still point at from the old folder. Anything already in
 *  the vault wins; types no project here references are left where they are. */
export async function migrateCanvasTypesIntoVault(vault: VaultManager): Promise<void> {
  const legacy = legacyUserCanvasesRoot()
  const dest = vaultCanvasTypesRoot(vault.vaultPath)
  const records = await listInstances(vault)
  for (const typeId of new Set(records.map((r) => r.typeId))) {
    await copyIfMissing(path.join(legacy, typeId), path.join(dest, typeId))
  }
  for (const record of records) {
    const name = forkFolderName(record.id)
    await copyIfMissing(path.join(legacy, FORKS_DIRNAME, name), path.join(dest, FORKS_DIRNAME, name))
  }
}

/** Copied, never moved: nothing is removed from the app's settings folder. Copied aside first, so
 *  an interrupted copy isn't mistaken for the real thing on the next open. */
export async function copyIfMissing(from: string, to: string): Promise<void> {
  if (!(await exists(path.join(from, 'canvas.json'))) || (await exists(to))) return
  const partial = `${to}.copying`
  await fs.rm(partial, { recursive: true, force: true })
  await fs.cp(from, partial, { recursive: true })
  await fs.rename(partial, to)
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}
