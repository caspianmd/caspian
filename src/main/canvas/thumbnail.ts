import { promises as fs } from 'fs'
import path from 'path'
import type { BrowserWindow, Rectangle } from 'electron'
import type { VaultManager } from '../vault/vaultManager'
import { assetsRootFor } from './assets'
import { buildCanvasUrl } from './canvasUrl'

/** Lives alongside a canvas instance's other assets so the existing
 *  `canvas://…/__assets__/…` serving path can reach it with no extra plumbing. */
export const THUMB_FILE = 'thumb.png'
/** Card thumbnails render ~150px wide — 360 covers 2x displays with room to spare while
 *  keeping the PNG small enough to re-write on every canvas switch without a thought. */
const THUMB_WIDTH = 360

function thumbPath(vault: VaultManager | null, canvasId: string): string | null {
  const root = assetsRootFor(vault, canvasId)
  return root ? path.join(root, THUMB_FILE) : null
}

/**
 * Best-effort screenshot of the live canvas iframe region, cached as the instance's card
 * thumbnail. Any failure (no window, zero-size rect, capture/encode/write error) is
 * swallowed — a missing or stale thumbnail just falls back to the type icon on the card.
 */
export async function captureCanvasThumbnail(
  win: BrowserWindow,
  vault: VaultManager | null,
  canvasId: string,
  rect: Rectangle
): Promise<void> {
  const dest = thumbPath(vault, canvasId)
  if (!dest) return
  if (rect.width < 8 || rect.height < 8) return
  try {
    const shot = await win.webContents.capturePage(rect)
    if (shot.isEmpty()) return
    const scaled = shot.getSize().width > THUMB_WIDTH ? shot.resize({ width: THUMB_WIDTH }) : shot
    const png = scaled.toPNG()
    if (png.length === 0) return
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.writeFile(dest, png)
  } catch {
    // ignore — best effort
  }
}

/** The `canvas://` URL for a cached thumbnail, or `null` if none has been captured yet.
 *  Carries the file's mtime as a query param so a re-captured thumbnail busts any image
 *  the renderer is already holding. */
export async function thumbnailUrlFor(vault: VaultManager | null, canvasId: string): Promise<string | null> {
  const p = thumbPath(vault, canvasId)
  if (!p) return null
  try {
    const st = await fs.stat(p)
    return `${buildCanvasUrl(canvasId, `/__assets__/${THUMB_FILE}`)}?v=${Math.round(st.mtimeMs)}`
  } catch {
    return null
  }
}
