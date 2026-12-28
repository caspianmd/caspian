import { promises as fs } from 'fs'
import path from 'path'
import { userCanvasesRoot } from '../resourcePaths'
import { genId } from '../idgen'
import type { AppState } from '../state'
import { addInstance, listInstances, type CanvasInstanceRecord } from './instances'
import { canvasBackendDirAbs, canvasFolderAbs, uniqueCanvasSlug } from './canvasPaths'
import { installBackend, needsBackendInstall, VENV_DIRNAME } from './backendInstall'
import { sendBackendStatus } from './backendProcess'
import { databasePath, readDatabase } from './userDatabase'
import { SPACES_FILE } from './spaces'
import { emptyDatabase } from '../../../shared/database'

/** Copies a directory tree, skipping `node_modules` and a Python backend's `.venv` (both are
 *  re-installed fresh, never copied — they're large, and native bits, symlinks and a venv's
 *  hard-coded absolute paths don't travel reliably) everywhere they appear. */
async function deepCopySkippingNodeModules(src: string, dest: string): Promise<void> {
  await fs.cp(src, dest, {
    recursive: true,
    filter: (source) => {
      const name = path.basename(source)
      return name !== 'node_modules' && name !== VENV_DIRNAME
    }
  })
}

/**
 * "Make a copy" — a full, independent duplicate of a canvas instance: its own renderer
 * bundle (for an AI-generated/user-owned/forked canvas — a shared bundled type like Map
 * or Webpage keeps referencing that same read-only type, only its instance data is
 * copied), its own top-level vault folder (sidecar, assets, backend files/data),
 * and its own backend process/database once re-installed. Nothing in the copy is wired
 * back to the original — renaming, deleting, changing, or running the original's backend
 * afterward has no effect on the copy, and vice versa.
 */
export async function duplicateCanvasInstance(state: AppState, canvasId: string): Promise<CanvasInstanceRecord> {
  const { vault, canvasManager } = state
  if (!vault) throw new Error('No folder is open.')
  if (!canvasId.includes('__')) {
    throw new Error('Only a project instance can be copied, not a bare project type.')
  }

  const manifest = canvasManager.getManifest(canvasId)
  if (!manifest) throw new Error(`Unknown project "${canvasId}".`)

  const instances = await listInstances(vault)
  const record = instances.find((r) => r.id === canvasId)
  if (!record) throw new Error('That project is no longer installed.')

  const copyTitle = `${record.title} copy`

  // A canvas with its own renderer (an AI build, an "I'll write my own canvas" install,
  // or any instance already forked by a prior "Change this canvas") gets a brand-new
  // renderer folder of its own, so editing/reverting one copy's code or version history
  // never touches the other's. A still-shared bundled type (Map, Webpage, Image, 3D
  // model with no fork) keeps pointing at that same read-only type — there's nothing
  // instance-specific in it to duplicate.
  const isOwned = canvasManager.isUserOwned(canvasId)
  const sourceRendererDir = canvasManager.sourceDirFor(canvasId)
  let newTypeId = record.typeId

  if (isOwned && sourceRendererDir) {
    newTypeId = `${record.typeId}-copy-${genId(6)}`
    const newTypeDir = path.join(userCanvasesRoot(), newTypeId)
    try {
      await deepCopySkippingNodeModules(sourceRendererDir, newTypeDir)
      // A copy starts with no accounts: it keeps database.json's sign-up fields, not its users.
      const db = await readDatabase(newTypeDir).catch(() => null)
      if (db) await fs.writeFile(databasePath(newTypeDir), JSON.stringify(emptyDatabase(db.users.fields), null, 2) + '\n', 'utf-8')
      await fs.rm(path.join(newTypeDir, SPACES_FILE), { force: true })
      for (const rel of ['canvas.json', path.join('dist', 'canvas.json')]) {
        const p = path.join(newTypeDir, rel)
        try {
          const raw = JSON.parse(await fs.readFile(p, 'utf-8')) as Record<string, unknown>
          raw.id = newTypeId
          await fs.writeFile(p, JSON.stringify(raw, null, 2), 'utf-8')
        } catch {
          /* dist/canvas.json is optional */
        }
      }
      await canvasManager.load()
      if (!canvasManager.getManifest(newTypeId)) {
        throw new Error('The copied project failed to install. Try again.')
      }
    } catch (err) {
      await fs.rm(newTypeDir, { recursive: true, force: true }).catch(() => undefined)
      throw err
    }
  }

  const slug = await uniqueCanvasSlug(vault, copyTitle)
  const newInstanceId = `${newTypeId}__${slug}`
  const oldFolder = canvasFolderAbs(vault, canvasId)
  const newFolder = canvasFolderAbs(vault, newInstanceId)

  async function rollback(): Promise<void> {
    await fs.rm(newFolder, { recursive: true, force: true }).catch(() => undefined)
    if (isOwned) {
      await fs.rm(path.join(userCanvasesRoot(), newTypeId), { recursive: true, force: true }).catch(() => undefined)
      await canvasManager.load()
    }
  }

  try {
    await deepCopySkippingNodeModules(oldFolder, newFolder)
  } catch (err) {
    await rollback()
    throw err
  }

  try {
    if (manifest.capabilities.includes('backend')) {
      const backendDir = canvasBackendDirAbs(vault, newInstanceId)
      if (await needsBackendInstall(backendDir)) {
        sendBackendStatus(state, newInstanceId, 'installing')
        await installBackend(backendDir)
      }
    }
  } catch (err) {
    sendBackendStatus(state, newInstanceId, 'error', err instanceof Error ? err.message : String(err))
    await rollback()
    throw err
  }

  const newRecord: CanvasInstanceRecord = {
    id: newInstanceId,
    typeId: newTypeId,
    title: copyTitle,
    description: record.description,
    assetId: record.assetId,
    createdAt: new Date().toISOString()
  }
  await addInstance(vault, newRecord)

  // Carry over an already-trusted canvas's approval so the copy opens straight away —
  // except 'backend', which always gets its own explicit approval prompt (it's about
  // to spawn its own, separate local process, not literally the same one). A canvas
  // that was never approved to begin with stays that way for its copy too.
  if (canvasManager.isApproved(canvasId)) {
    await canvasManager.approve(newInstanceId, vault, ['backend'])
  }

  await state.rescanAndBroadcast()
  return newRecord
}
