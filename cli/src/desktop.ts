import { existsSync } from 'fs'
import os from 'os'
import path from 'path'
import type { Config } from './config.js'
import { caspianHome, writeFileAtomic } from './store/paths.js'
import { isBundled } from './update.js'

/**
 * The Caspian desktop app, seen from here: whether it's installed, and the drafts caspian leaves
 * for it. When a session did something and the app is installed, its summary (the session's
 * handoff) goes to `~/.caspian/desktop-inbox/<session>.json` (CASPIAN_HOME when set); the app
 * lists each one as a temporary project and offers to turn it into a real one
 * (src/main/cliDrafts.ts). The file stays on this machine — nothing here is sent anywhere.
 *
 * Off with `"desktopDrafts": false` in config.json or `CASPIAN_DESKTOP_DRAFTS=0`.
 */

/** Where the app keeps its settings (Electron's userData for productName "Caspian"). */
export function appDataDir(platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Caspian')
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Caspian')
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Caspian')
}

/** Where the installers put the app. Linux ships a tarball that can live anywhere, so there the
 *  app's settings folder (made on first launch) is what counts. */
export function appCandidates(platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const settings = path.join(appDataDir(platform, env, home), 'caspian-app-settings.json')
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']].filter((r): r is string => !!r)
    return [...roots.map((r) => path.join(r, 'Caspian', 'Caspian.exe')), settings]
  }
  if (platform === 'darwin') return ['/Applications/Caspian.app', path.join(home, 'Applications', 'Caspian.app'), settings]
  return [settings]
}

export function desktopInstalled(exists: (p: string) => boolean = existsSync): boolean {
  return isBundled() || appCandidates().some(exists)
}

export function desktopDraftsEnabled(config: Config, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.CASPIAN_DESKTOP_DRAFTS === '0' || env.CASPIAN_DESKTOP_DRAFTS === 'false') return false
  return config.desktopDrafts !== false
}

/** What the app reads — keep in step with `CliDraft` in shared/ipc.ts. */
export interface DesktopDraft {
  version: 1
  id: string
  createdAt: string
  /** The folder the session ran in, and its name (the draft's title until the user names it). */
  cwd: string
  name: string
  requests: number
  tools: string[]
  goals: string[]
  decisions: string[]
  files: string[]
  openTasks: string[]
}

export const inboxDir = (home = caspianHome()): string => path.join(home, 'desktop-inbox')

/** Saves the draft; returns its path. A resumed session's draft replaces its earlier one. */
export async function writeDraft(draft: DesktopDraft, dir = inboxDir()): Promise<string> {
  const file = path.join(dir, `${draft.id.replace(/[^\w-]/g, '')}.json`)
  await writeFileAtomic(file, JSON.stringify(draft, null, 2) + '\n')
  return file
}
