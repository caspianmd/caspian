import { promises as fs } from 'fs'
import path from 'path'
import type { AgentId } from '../agents.js'
import type { TranscriptEvent } from './events.js'
import { writeFileAtomic } from './paths.js'

/**
 * The project's sessions index, `sessions.jsonl`: one record per session — when it ran, a title,
 * which tools and models it used and how many requests each. Several caspian windows can run in
 * one project at once, so it's append-only: a session's newest record wins, and the file is
 * compacted to one record per session when it grows past twice that.
 */

export interface SessionRecord {
  id: string
  root: string
  start: string
  end: string
  /** The first request, cut short. */
  title: string
  tools: AgentId[]
  models: string[]
  /** "claude-code/claude-opus-5-5" → requests run on it. A null model counts as "default". */
  turnsByModel: Record<string, number>
  turns: number
  /** The newest handoff written for it, relative to the project folder. */
  lastHandoff?: string
  /** Imported from caspian's older store (migrate.ts). */
  migrated?: boolean
}

export const indexPath = (projectDir: string): string => path.join(projectDir, 'sessions.jsonl')

const TITLE_CHARS = 80

export const runnerKey = (tool: string, model: string | null | undefined): string => `${tool}/${model ?? 'default'}`

/** A session's record, rebuilt from its transcript events — so the index can always be repaired
 *  from the transcripts it describes. */
export function recordFromEvents(events: readonly TranscriptEvent[], root: string): SessionRecord | null {
  if (!events.length) return null
  const tools: AgentId[] = []
  const models: string[] = []
  const turnsByModel: Record<string, number> = {}
  let title = ''
  let turns = 0
  for (const e of events) {
    if (e.type === 'user' && !title) title = e.text.replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS)
    if (e.type === 'run_end') {
      turns++
      if (!tools.includes(e.tool)) tools.push(e.tool)
      if (e.model && !models.includes(e.model)) models.push(e.model)
      const key = runnerKey(e.tool, e.model)
      turnsByModel[key] = (turnsByModel[key] ?? 0) + 1
    }
  }
  const handoffs = events.filter((e): e is TranscriptEvent & { type: 'handoff' } => e.type === 'handoff')
  return {
    id: events[0].sessionId,
    root,
    start: events[0].ts,
    end: events[events.length - 1].ts,
    title,
    tools,
    models,
    turnsByModel,
    turns,
    ...(handoffs.length ? { lastHandoff: handoffs[handoffs.length - 1].file } : {})
  }
}

async function readLines(projectDir: string): Promise<SessionRecord[]> {
  const text = await fs.readFile(indexPath(projectDir), 'utf-8').catch(() => '')
  const out: SessionRecord[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line) as SessionRecord
      if (typeof r.id === 'string' && typeof r.start === 'string') out.push(r)
    } catch {
      /* a torn line from a crash — the transcript still has it */
    }
  }
  return out
}

/** One record per session, newest activity first. */
export async function listSessionRecords(projectDir: string): Promise<SessionRecord[]> {
  const byId = new Map<string, SessionRecord>()
  for (const r of await readLines(projectDir)) byId.set(r.id, r) // later lines win
  return [...byId.values()].sort((a, b) => b.end.localeCompare(a.end))
}

/** Adds `record` as the session's newest; compacts the file when it's mostly superseded lines. */
export async function upsertSessionRecord(projectDir: string, record: SessionRecord): Promise<void> {
  await fs.mkdir(projectDir, { recursive: true })
  await fs.appendFile(indexPath(projectDir), `${JSON.stringify(record)}\n`, 'utf-8')
  const lines = await readLines(projectDir)
  const unique = new Set(lines.map((r) => r.id)).size
  if (lines.length > 2 * unique + 10) {
    const current = await listSessionRecords(projectDir)
    await writeFileAtomic(indexPath(projectDir), current.reverse().map((r) => JSON.stringify(r)).join('\n') + '\n')
  }
}

/** A session by id or unique id prefix. */
export async function findSessionRecord(projectDir: string, idOrPrefix: string): Promise<SessionRecord | null> {
  const want = idOrPrefix.trim().toLowerCase()
  if (!want) return null
  const all = await listSessionRecords(projectDir)
  const exact = all.find((r) => r.id === want)
  if (exact) return exact
  const matches = all.filter((r) => r.id.startsWith(want))
  if (matches.length > 1) throw new Error(`"${idOrPrefix}" matches ${matches.length} sessions — give more of the id.`)
  return matches[0] ?? null
}
