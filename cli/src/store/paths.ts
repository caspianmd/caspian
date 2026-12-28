import { spawnSync } from 'child_process'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

/**
 * Where a project's sessions, memory and handoffs live: one folder per project under the
 * global store, `~/.caspian/projects/<key>/`. A project is its git root (so starting caspian in
 * a subfolder lands in the same project), else the folder caspian was started in.
 *
 *   project.json            the real root (keys are lossy) and what's been migrated in
 *   sessions.jsonl          the sessions index (sessionIndex.ts)
 *   <session-uuid>.jsonl    one transcript per session (transcript.ts)
 *   memory/                 MEMORY.md + one .md per memory (memory.ts)
 *   handoffs/               session summaries (handoff.ts)
 *
 * Every function takes the store's home folder, so tests can point it at a temp folder.
 */

/** The global store: `$CASPIAN_HOME`, else `~/.caspian`. Read on each call, not at import. */
export const caspianHome = (): string => process.env.CASPIAN_HOME || path.join(os.homedir(), '.caspian')

/** The project `cwd` belongs to: its git root, else `cwd` itself. Always absolute, normalized. */
export function projectRoot(cwd: string): string {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8', windowsHide: true })
  const top = r.status === 0 ? r.stdout.trim() : ''
  return path.resolve(top || cwd)
}

/** Same folder, same key: case-insensitive on Windows, where paths are. */
const canonical = (root: string): string => {
  const r = path.resolve(root)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

const READABLE_MAX = 80

/** `C:\Users\me\app` → `C--Users-me-app-3f9a1c`: readable, plus a short hash of the full path,
 *  since turning every separator into "-" alone would let `a-b` and `a/b` collide. */
export function projectKey(root: string): string {
  const c = canonical(root)
  const readable = c.replace(/[^a-zA-Z0-9]/g, '-').slice(-READABLE_MAX).replace(/^-+/, '')
  const hash = createHash('sha256').update(c).digest('hex').slice(0, 6)
  return `${readable}-${hash}`
}

export const projectsDir = (home = caspianHome()): string => path.join(home, 'projects')
export const projectDir = (root: string, home = caspianHome()): string => path.join(projectsDir(home), projectKey(root))

export interface ProjectInfo {
  root: string
  createdAt: string
  /** What's been imported from caspian's older stores (migrate.ts), so it happens once. */
  migrated?: { context?: string; sessions?: string }
}

const infoPath = (dir: string): string => path.join(dir, 'project.json')

export async function readProjectInfo(dir: string): Promise<ProjectInfo | null> {
  try {
    const p = JSON.parse(await fs.readFile(infoPath(dir), 'utf-8')) as ProjectInfo
    return typeof p.root === 'string' ? p : null
  } catch {
    return null
  }
}

export async function writeProjectInfo(dir: string, info: ProjectInfo): Promise<void> {
  await writeFileAtomic(infoPath(dir), JSON.stringify(info, null, 2) + '\n')
}

/** The project's folder, created (with its project.json) on first use. */
export async function openProject(root: string, home = caspianHome()): Promise<{ dir: string; info: ProjectInfo }> {
  const dir = projectDir(root, home)
  await fs.mkdir(dir, { recursive: true })
  const existing = await readProjectInfo(dir)
  if (existing) return { dir, info: existing }
  const info: ProjectInfo = { root: path.resolve(root), createdAt: new Date().toISOString() }
  await writeProjectInfo(dir, info)
  return { dir, info }
}

/** Every project in the store, with its folder. */
export async function listProjects(home = caspianHome()): Promise<{ dir: string; info: ProjectInfo }[]> {
  const names = await fs.readdir(projectsDir(home)).catch(() => [] as string[])
  const out: { dir: string; info: ProjectInfo }[] = []
  for (const name of names) {
    const dir = path.join(projectsDir(home), name)
    const info = await readProjectInfo(dir)
    if (info) out.push({ dir, info })
  }
  return out
}

/** Write-then-rename, so an interrupted write never leaves half a file. */
export async function writeFileAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await fs.writeFile(tmp, text, 'utf-8')
  await fs.rename(tmp, file)
}
