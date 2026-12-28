import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { CASPIAN_HOME, writeJson } from './config.js'
import type { AgentId } from './agents.js'

/**
 * Saved conversations, so `caspian --continue` / `--resume <id>` pick one back up: one JSON
 * file per session in `~/.caspian/sessions/`, rewritten after every request. Only caspian's
 * side is kept — the requests, the replies and what they cost. Each tool run is still fresh
 * (see agentRun.ts), so resuming restores what the next run is told, not a tool's own session.
 */

export interface Turn {
  /** The request as sent to the tool (refined, if it was). */
  request: string
  answer: string
  agent: AgentId
  model?: string
  /** "OpenRouter (your key)" / "Open source" when the built-in agent ran it (then `agent` is just the
   *  session's tool, and `model` the engine's). */
  engine?: string
  files: string[]
  at: string
}

export interface SavedSession {
  id: string
  cwd: string
  createdAt: string
  updatedAt: string
  spentUsd: number
  turns: Turn[]
}

export const sessionsDir = (): string => path.join(CASPIAN_HOME, 'sessions')

export const newSessionId = (): string => randomUUID()

const fileFor = (id: string, dir: string): string => path.join(dir, `${id}.json`)

export async function saveSession(s: SavedSession, dir = sessionsDir()): Promise<void> {
  await writeJson(fileFor(s.id, dir), s)
}

async function readSession(file: string): Promise<SavedSession | null> {
  try {
    const s = JSON.parse(await fs.readFile(file, 'utf-8')) as SavedSession
    return typeof s.id === 'string' && Array.isArray(s.turns) ? s : null
  } catch {
    return null
  }
}

/** Every saved session started in `cwd`, most recently used first. */
export async function listSessions(cwd: string, dir = sessionsDir()): Promise<SavedSession[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readSession(path.join(dir, n))))
  return all
    .filter((s): s is SavedSession => !!s && samePath(s.cwd, cwd) && s.turns.length > 0)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** A session by its id, or by a unique prefix of it (the first 8 characters are plenty). */
export async function findSession(idOrPrefix: string, dir = sessionsDir()): Promise<SavedSession | null> {
  const want = idOrPrefix.trim().toLowerCase()
  if (!want) return null
  const exact = await readSession(fileFor(want, dir))
  if (exact) return exact
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.json') && n.startsWith(want))
  if (names.length > 1) throw new Error(`"${idOrPrefix}" matches ${names.length} sessions — give more of the id.`)
  return names.length ? readSession(path.join(dir, names[0])) : null
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const r = path.resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return norm(a) === norm(b)
}

/** `-r` / `--resume` with no id after it (last, or before another flag) means "pick one":
 *  parseArgs needs a value, so it gets an empty one. */
export function bareResumeFlag(args: string[]): string[] {
  return args.map((a, i) => ((a === '-r' || a === '--resume') && (i === args.length - 1 || args[i + 1].startsWith('-')) ? '--resume=' : a))
}