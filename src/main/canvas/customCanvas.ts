import { dialog, type BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { ManifestError, validateManifest } from './manifest'
import type { CanvasManager } from './canvasManager'
import type { CanvasManifest } from '../../../shared/types'
import { emptyDatabase, normalizeDatabase } from '../../../shared/database'
import { databasePath, readDatabase } from './userDatabase'
import { SPACES_FILE } from './spaces'

/**
 * Lets a user install a canvas built outside the app — e.g. by Caspian's canvas-building
 * API — without publishing it anywhere first: they just point at the folder it produced.
 * That folder must follow the same layout every bundled canvas type does (a canvas.json
 * manifest plus a built dist/), so it's validated the same way. Copied into the user's
 * own canvases dir (writable even in a packaged install, unlike the bundled canvases/
 * dir under resourcesPath) and re-registered in place.
 */
export async function installCanvasFromFolder(
  win: BrowserWindow,
  canvasManager: CanvasManager,
  userCanvasesRoot: string
): Promise<CanvasManifest | null> {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose a project folder',
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null

  const srcDir = result.filePaths[0]
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(path.join(srcDir, 'canvas.json'), 'utf-8'))
  } catch {
    throw new ManifestError(`No valid canvas.json found in "${srcDir}".`)
  }
  const manifest = validateManifest(raw, srcDir)

  try {
    await fs.access(path.join(srcDir, 'dist', manifest.renderer))
  } catch {
    throw new ManifestError(`Project "${manifest.id}" is missing dist/${manifest.renderer} — build it before installing.`)
  }

  // Re-installing the same folder (e.g. after the API regenerates it) replaces the
  // previous copy outright rather than erroring on a duplicate id — except for the
  // people who signed up: the installed database.json's users are kept. The folder's
  // own database.json (if any) supplies the sign-up fields; it never brings users in.
  const destDir = path.join(userCanvasesRoot, manifest.id)
  const installedDb = await readDatabase(destDir).catch(() => null)
  const installedSpaces = await fs.readFile(path.join(destDir, SPACES_FILE), 'utf-8').catch(() => null)
  let sourceFields = installedDb?.users.fields ?? []
  try {
    sourceFields = normalizeDatabase(JSON.parse(await fs.readFile(databasePath(srcDir), 'utf-8'))).users.fields
  } catch {
    /* no (readable) database.json in the folder: keep the installed fields */
  }
  await fs.mkdir(userCanvasesRoot, { recursive: true })
  await fs.rm(destDir, { recursive: true, force: true })
  await fs.cp(srcDir, destDir, { recursive: true })
  // The installed spaces (groups people created) win over anything the folder ships.
  if (installedSpaces !== null) await fs.writeFile(path.join(destDir, SPACES_FILE), installedSpaces, 'utf-8')
  else await fs.rm(path.join(destDir, SPACES_FILE), { force: true })
  if (installedDb || sourceFields.length) {
    const db = emptyDatabase(sourceFields)
    db.users.records = installedDb?.users.records ?? []
    await fs.writeFile(databasePath(destDir), JSON.stringify(db, null, 2) + '\n', 'utf-8')
  }

  await canvasManager.load()
  return manifest
}
