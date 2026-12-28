import { promises as fs } from 'fs'
import path from 'path'
import { contextPath, parseContext } from '../context.js'
import type { SavedSession } from '../sessions.js'
import { providerOf, SCHEMA_VERSION, type EventBody, type TranscriptEvent } from './events.js'
import { writeMemory } from './memory.js'
import { caspianHome, openProject, projectDir, projectKey, projectRoot, readProjectInfo, writeProjectInfo } from './paths.js'
import { recordFromEvents, upsertSessionRecord } from './sessionIndex.js'
import { transcriptPath } from './transcript.js'

/**
 * caspian's older stores, brought into the project store once and then left alone (never
 * written again, never deleted):
 *
 * - `<repo>/.caspian/context.md` → memories: Decisions → `decisions`, Current state →
 *   `current-state`, Notes → `notes` (the user's). The change log isn't carried over — the
 *   transcripts record that from here on. A file too broken to read in sections comes over
 *   whole, as the user's, so nothing in it is lost.
 * - `~/.caspian/sessions/<id>.json` (keyed by the exact folder) → a transcript and an index
 *   line in whichever project that folder belongs to.
 *
 * Each is marked done in project.json, so it runs once per project.
 */

const legacySessionsDir = (home: string): string => path.join(home, 'sessions')

/** Old sessions whose folder belongs to the project at `root`. */
async function legacySessionsFor(root: string, home: string): Promise<SavedSession[]> {
  const dir = legacySessionsDir(home)
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'))
  const key = projectKey(root)
  const out: SavedSession[] = []
  const rootOf = new Map<string, string>()
  for (const n of names) {
    try {
      const s = JSON.parse(await fs.readFile(path.join(dir, n), 'utf-8')) as SavedSession
      if (typeof s.id !== 'string' || typeof s.cwd !== 'string' || !Array.isArray(s.turns) || !s.turns.length) continue
      // The folder may be gone by now: then it's its own project, as caspian saw it then.
      let r = rootOf.get(s.cwd)
      if (r === undefined) {
        r = await fs.stat(s.cwd).then(() => projectRoot(s.cwd), () => path.resolve(s.cwd))
        rootOf.set(s.cwd, r)
      }
      if (projectKey(r) === key) out.push(s)
    } catch {
      /* unreadable — skip it */
    }
  }
  return out
}

/** An old session's turns as transcript events, at the times they happened. */
export function eventsFromLegacy(s: SavedSession, root: string): TranscriptEvent[] {
  const events: TranscriptEvent[] = []
  let seq = 0
  const push = (ts: string, turn: number, tool: TranscriptEvent['tool'], model: string | null, body: EventBody): void => {
    events.push({ v: SCHEMA_VERSION, sessionId: s.id, seq: ++seq, ts, turn, tool, provider: providerOf(tool, model), model, toolVersion: null, ...body } as TranscriptEvent)
  }
  const first = s.turns[0]
  push(s.createdAt || first.at, 0, first.agent, first.model ?? null, { type: 'session_start', cwd: s.cwd, root, caspianVersion: 'migrated' })
  s.turns.forEach((t, i) => {
    const model = t.model ?? null
    push(t.at, i + 1, t.agent, model, { type: 'user', text: t.request })
    if (t.answer.trim()) push(t.at, i + 1, t.agent, model, { type: 'assistant', text: t.answer })
    push(t.at, i + 1, t.agent, model, { type: 'run_end', mode: t.files.length ? 'edit' : 'ask', ok: true, durationMs: 0, files: t.files })
  })
  const last = s.turns[s.turns.length - 1]
  push(s.updatedAt || last.at, s.turns.length, last.agent, last.model ?? null, { type: 'session_end' })
  return events
}

async function importContext(root: string, dir: string): Promise<number> {
  const text = await fs.readFile(contextPath(root), 'utf-8').catch(() => null)
  if (text === null) return 0
  const p = parseContext(text)
  const imported = { author: 'model' as const, model: null, tool: null, session: null }
  const user = { author: 'user' as const, model: null, tool: null, session: null }
  if (!p.sections) {
    await writeMemory(dir, { name: 'imported-context', title: 'Imported context', description: 'The old .caspian/context.md, as it was', type: 'note', body: text, ...user })
    return 1
  }
  const section = (name: 'Decisions' | 'Current state' | 'Notes'): string => {
    const [from, to] = p.sections!.get(name)!
    const body = p.lines.slice(from, to).join('\n').trim()
    return body === '_None yet._' ? '' : body
  }
  let n = 0
  const decisions = section('Decisions')
  if (decisions) n += +!!(await writeMemory(dir, { name: 'decisions', title: 'Decisions', description: 'Durable choices and constraints, and why', type: 'decision', body: decisions, ...imported }))
  const state = section('Current state')
  if (state) n += +!!(await writeMemory(dir, { name: 'current-state', title: 'Current state', description: 'Where the work stands now', type: 'state', body: state, ...imported }))
  const notes = section('Notes')
  if (notes) n += +!!(await writeMemory(dir, { name: 'notes', title: 'Notes', description: "The developer's notes — always respected", type: 'note', body: notes, ...user }))
  return n
}

async function importSessions(root: string, dir: string, home: string): Promise<number> {
  let n = 0
  for (const s of await legacySessionsFor(root, home)) {
    const file = transcriptPath(dir, s.id)
    if (await fs.stat(file).then(() => true, () => false)) continue
    const events = eventsFromLegacy(s, root)
    await fs.writeFile(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8')
    const record = recordFromEvents(events, root)
    if (record) await upsertSessionRecord(dir, { ...record, migrated: true })
    n++
  }
  return n
}

export interface Migrated {
  memories: number
  sessions: number
}

/** Brings the project at `cwd`'s old context file and sessions into the store, once. Creates the
 *  project folder only when there's something to bring. */
export async function migrateProject(cwd: string, home = caspianHome()): Promise<Migrated> {
  const root = projectRoot(cwd)
  const existing = await readProjectInfo(projectDir(root, home))
  if (existing?.migrated?.context && existing.migrated.sessions) return { memories: 0, sessions: 0 }
  const hasContext = await fs.stat(contextPath(root)).then(() => true, () => false)
  const legacy = existing?.migrated?.sessions ? [] : await legacySessionsFor(root, home)
  if (!existing && !hasContext && !legacy.length) return { memories: 0, sessions: 0 }

  const { dir, info } = await openProject(root, home)
  const now = new Date().toISOString()
  const memories = info.migrated?.context ? 0 : await importContext(root, dir)
  const sessions = info.migrated?.sessions ? 0 : await importSessions(root, dir, home)
  await writeProjectInfo(dir, { ...info, migrated: { context: info.migrated?.context ?? now, sessions: info.migrated?.sessions ?? now } })
  return { memories, sessions }
}
