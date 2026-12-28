import type { VaultManager } from '../vault/vaultManager'

const INSTANCES_FILE = 'canvas-instances.json'

/** A user-created canvas — a specific image or .glb file, parameterized into one of the
 *  generic canvas templates (see canvasManager.ts's typeIdOf for how `id` relates to
 *  `typeId`). Persisted per-vault so instances don't leak across vaults. */
export interface CanvasInstanceRecord {
  id: string
  typeId: string
  title: string
  description: string
  /** Absent for kinds with no uploaded file (e.g. Map, which needs nothing to start). */
  assetId?: string
  createdAt: string
}

export async function listInstances(vault: VaultManager): Promise<CanvasInstanceRecord[]> {
  return vault.readJson<CanvasInstanceRecord[]>(INSTANCES_FILE, [])
}

export async function addInstance(vault: VaultManager, record: CanvasInstanceRecord): Promise<void> {
  const list = await listInstances(vault)
  list.push(record)
  await vault.writeJson(INSTANCES_FILE, list)
}

/** Renames an instance in place — `id` changes too (it embeds the folder-derived slug,
 *  see canvasPaths.ts), so this is keyed on the *old* id. Throws if no instance has it. */
export async function renameInstance(
  vault: VaultManager,
  id: string,
  newId: string,
  newTitle: string
): Promise<CanvasInstanceRecord> {
  const list = await listInstances(vault)
  const idx = list.findIndex((r) => r.id === id)
  if (idx === -1) throw new Error(`Unknown project instance "${id}".`)
  const updated: CanvasInstanceRecord = { ...list[idx], id: newId, title: newTitle }
  list[idx] = updated
  await vault.writeJson(INSTANCES_FILE, list)
  return updated
}

/** Drops an instance's record — the caller is responsible for trashing its folder
 *  separately. A no-op if the id isn't a known instance (e.g. a bare canvas type). */
export async function removeInstance(vault: VaultManager, id: string): Promise<void> {
  const list = await listInstances(vault)
  const next = list.filter((r) => r.id !== id)
  if (next.length !== list.length) await vault.writeJson(INSTANCES_FILE, next)
}
