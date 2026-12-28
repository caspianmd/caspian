import type { AppState } from '../state'
import { getProjectSettings } from './projectSettings'

export type UsersAccess = { ok: true; dir: string } | { ok: false; reason: string }

/**
 * Whether a project may register and sign in users right now, and where its
 * database.json lives. All four have to hold:
 *  - the project has "User registration" on (Project Settings, or Copilot with permission);
 *  - its canvas.json asks for the "users" capability, and the person approved it;
 *  - its files are the user's own (an AI-built or self-installed project, not a
 *    read-only built-in type), since database.json is written next to canvas.json.
 */
export async function usersAccess(state: AppState, canvasId: string, opts: { requireApproval?: boolean } = {}): Promise<UsersAccess> {
  const { vault, canvasManager } = state
  if (!vault) return { ok: false, reason: 'No folder is open.' }
  const manifest = canvasManager.getManifest(canvasId)
  const dir = canvasManager.sourceDirFor(canvasId)
  if (!manifest || !dir) return { ok: false, reason: 'This project is no longer installed.' }
  if (!(await getProjectSettings(vault, canvasId)).userRegistration) {
    return { ok: false, reason: 'Users are only available for projects with "User registration" on. Turn it on in Project Settings.' }
  }
  if (!manifest.capabilities.includes('users')) {
    return { ok: false, reason: 'This project doesn’t use accounts (its canvas.json has no "users" capability).' }
  }
  if (!canvasManager.isUserOwned(canvasId)) {
    return { ok: false, reason: 'Built-in project types can’t keep users. Change it with AI first to give it its own copy.' }
  }
  if (opts.requireApproval !== false && !canvasManager.hasCapability(canvasId, 'users')) {
    return { ok: false, reason: 'Approve this project’s accounts permission first: open the project and confirm the prompt.' }
  }
  return { ok: true, dir }
}
