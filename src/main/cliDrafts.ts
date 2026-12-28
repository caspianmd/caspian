import { promises as fs, watch, type FSWatcher } from 'fs'
import os from 'os'
import path from 'path'
import { IPC, type CliDraft } from '../../shared/ipc'
import type { AppState } from './state'

/**
 * Drafts the `caspian` CLI leaves when a session got something done (cli/src/desktop.ts): one
 * JSON file per session in `~/.caspian/desktop-inbox/`. Each shows up as a temporary project;
 * opening one shows what the session did and offers to make it a real project — a brief written
 * from the summary, then the usual pre-flight and build. The draft goes once that build succeeds,
 * or when the user discards it. They're not part of any vault: the inbox is per machine.
 */

/** The CLI's own home — CASPIAN_HOME when set, as there. */
export const inboxDir = (): string => path.join(process.env.CASPIAN_HOME || path.join(os.homedir(), '.caspian'), 'desktop-inbox')

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50) : [])
const text = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '')

/** A draft file, checked field by field — anything malformed is skipped, not shown. */
export function parseDraft(raw: string): CliDraft | null {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
  if (!j || j.version !== 1 || typeof j.id !== 'string' || !/^[\w-]{1,80}$/.test(j.id)) return null
  return {
    id: j.id,
    createdAt: text(j.createdAt, 40),
    cwd: text(j.cwd, 500),
    name: text(j.name, 80) || 'Caspian session',
    requests: typeof j.requests === 'number' ? j.requests : 0,
    tools: list(j.tools),
    goals: list(j.goals),
    decisions: list(j.decisions),
    files: list(j.files),
    openTasks: list(j.openTasks)
  }
}

const draftFile = (id: string): string => {
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Unknown draft.')
  return path.join(inboxDir(), `${id}.json`)
}

/** Every draft, newest first. */
export async function listCliDrafts(): Promise<CliDraft[]> {
  const names = (await fs.readdir(inboxDir()).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))
  const drafts = await Promise.all(names.map(async (n) => parseDraft(await fs.readFile(path.join(inboxDir(), n), 'utf-8').catch(() => ''))))
  return drafts.filter((d): d is CliDraft => !!d).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function removeCliDraft(id: string): Promise<void> {
  await fs.rm(draftFile(id), { force: true })
}

const bullets = (items: string[]): string => items.map((i) => `- ${i}`).join('\n')

/** What the brief is written from: the session, in the words the create modal's prompt step
 *  would get from a person. */
export function draftDescription(d: CliDraft): string {
  const parts = [
    `Make a Caspian project out of this coding session in "${d.name}" — a project that helps carry on, track or show this work.`,
    d.goals.length && `What was asked:\n${bullets(d.goals)}`,
    d.decisions.length && `What was decided:\n${bullets(d.decisions)}`,
    d.files.length && `Files it changed:\n${bullets(d.files.slice(0, 20))}`,
    d.openTasks.length && `Still open:\n${bullets(d.openTasks)}`
  ]
  return parts.filter(Boolean).join('\n\n')
}

/** Tells every window when a draft arrives, changes or goes. */
export function watchCliDrafts(state: AppState): () => void {
  let watcher: FSWatcher | null = null
  let timer: NodeJS.Timeout | null = null
  const notify = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      for (const win of state.windows) if (!win.isDestroyed()) win.webContents.send(IPC.onCliDraftsChanged)
    }, 200)
  }
  void fs
    .mkdir(inboxDir(), { recursive: true })
    .then(() => {
      watcher = watch(inboxDir(), notify)
      watcher.on('error', () => undefined)
    })
    .catch(() => undefined)
  return () => {
    watcher?.close()
    if (timer) clearTimeout(timer)
  }
}
