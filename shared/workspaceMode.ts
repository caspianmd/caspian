import type { InstalledCanvas } from './types'
import type { CanvasVersionsInfo } from './ipc'

export type WorkspaceMode = 'chat' | 'canvas'

export function isBlankProject(canvasId: string): boolean {
  return /^blank-project(?:-copy-[a-z0-9]+)*$/.test(canvasId.split('__')[0])
}

export function isEmptyProjectCanvas(canvasId: string, versions: CanvasVersionsInfo): boolean {
  return isBlankProject(canvasId) && versions.current <= 1 && versions.candidate === null
}

/** Blank projects start with an empty renderer at v1. A built version or a candidate
 * has something to show; other project types already supply a canvas of their own. */
export async function workspaceModeForProject(
  canvas: InstalledCanvas,
  readVersions: (id: string) => Promise<CanvasVersionsInfo>
): Promise<WorkspaceMode> {
  if (canvas.missingType || !canvas.manifest.renderer) return 'chat'
  if (!isBlankProject(canvas.manifest.id)) return 'canvas'
  const versions = await readVersions(canvas.manifest.id)
  return isEmptyProjectCanvas(canvas.manifest.id, versions) ? 'chat' : 'canvas'
}
