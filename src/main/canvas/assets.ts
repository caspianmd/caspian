import { dialog, type BrowserWindow } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { genId } from '../idgen'
import type { VaultManager } from '../vault/vaultManager'
import { canvasFolderAbs } from './canvasPaths'
import { buildCanvasUrl } from './canvasUrl'

export type AssetKind = 'image' | 'model'

const ASSET_KIND_CONFIG: Record<AssetKind, { extensions: string[]; filterName: string; dialogTitle: string }> = {
  image: { extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'], filterName: 'Images', dialogTitle: 'Choose an image' },
  model: { extensions: ['glb'], filterName: '3D models', dialogTitle: 'Choose a .glb model' }
}

function assetsDir(vault: VaultManager, canvasId: string): string {
  return path.join(canvasFolderAbs(vault, canvasId), 'assets')
}

/**
 * Host-mediated "load any file" flow: shows a native file picker, copies the chosen
 * file into this canvas's own visible asset store under <vault>/canvases/, and hands
 * back a URL the canvas can use directly. The canvas never sees a real filesystem path.
 */
export async function importAsset(
  win: BrowserWindow,
  vault: VaultManager,
  canvasId: string,
  kind: AssetKind = 'image'
): Promise<{ assetId: string; url: string } | null> {
  const { extensions, filterName, dialogTitle } = ASSET_KIND_CONFIG[kind]
  const result = await dialog.showOpenDialog(win, {
    title: dialogTitle,
    properties: ['openFile'],
    filters: [{ name: filterName, extensions }]
  })
  if (result.canceled || result.filePaths.length === 0) return null

  const src = result.filePaths[0]
  const ext = path.extname(src)
  const assetId = `${genId(8)}${ext}`
  const dir = assetsDir(vault, canvasId)
  await fs.mkdir(dir, { recursive: true })
  await fs.copyFile(src, path.join(dir, assetId))

  return { assetId, url: buildCanvasUrl(canvasId, `/__assets__/${assetId}`) }
}

export async function resolveAssetUrl(
  vault: VaultManager,
  canvasId: string,
  assetId: string
): Promise<string | null> {
  const abs = path.join(assetsDir(vault, canvasId), assetId)
  try {
    await fs.access(abs)
    return buildCanvasUrl(canvasId, `/__assets__/${assetId}`)
  } catch {
    return null
  }
}

export function assetsRootFor(vault: VaultManager | null, canvasId: string): string | null {
  if (!vault) return null
  return assetsDir(vault, canvasId)
}
