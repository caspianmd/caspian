import type { VaultManager } from '../vault/vaultManager'
import type { ProjectSettings } from '../../../shared/ipc'

/**
 * Per-project settings the person chooses (as opposed to what a canvas's own code
 * declares in canvas.json), kept in the Workbench at `.caspian/project-settings.json`,
 * keyed by project id. Today that's one setting:
 *
 *   userRegistration — "User registration": people can create an account and sign in to the
 *   project (database.json), and it can have pages that require sign-in.
 *   Checked by default for new projects; projects created before the setting existed
 *   read as off.
 *
 * Kept in step with the project's id through rename / delete / duplicate (register.ts).
 */

const FILE = 'project-settings.json'

const DEFAULTS: ProjectSettings = { userRegistration: false }

type Stored = Record<string, Partial<ProjectSettings>>

async function readAll(vault: VaultManager): Promise<Stored> {
  const raw = await vault.readJson<Stored>(FILE, {})
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

export async function getProjectSettings(vault: VaultManager, canvasId: string): Promise<ProjectSettings> {
  const all = await readAll(vault)
  return { ...DEFAULTS, ...sanitize(all[canvasId]) }
}

export async function setProjectSettings(vault: VaultManager, canvasId: string, patch: Partial<ProjectSettings>): Promise<ProjectSettings> {
  const all = await readAll(vault)
  const next = { ...DEFAULTS, ...sanitize(all[canvasId]), ...sanitize(patch) }
  all[canvasId] = next
  await vault.writeJson(FILE, all)
  return next
}

export async function renameProjectSettings(vault: VaultManager, oldId: string, newId: string): Promise<void> {
  const all = await readAll(vault)
  if (!(oldId in all)) return
  all[newId] = all[oldId]
  delete all[oldId]
  await vault.writeJson(FILE, all)
}

export async function deleteProjectSettings(vault: VaultManager, canvasId: string): Promise<void> {
  const all = await readAll(vault)
  if (!(canvasId in all)) return
  delete all[canvasId]
  await vault.writeJson(FILE, all)
}

export async function copyProjectSettings(vault: VaultManager, fromId: string, toId: string): Promise<void> {
  const all = await readAll(vault)
  if (!(fromId in all)) return
  all[toId] = { ...all[fromId] }
  await vault.writeJson(FILE, all)
}

function sanitize(v: unknown): Partial<ProjectSettings> {
  if (!v || typeof v !== 'object') return {}
  const r = v as Record<string, unknown>
  return typeof r.userRegistration === 'boolean' ? { userRegistration: r.userRegistration } : {}
}
