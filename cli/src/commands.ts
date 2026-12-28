import { promises as fs } from 'fs'
import path from 'path'
import { agentInfo, modelName } from './agents.js'
import type { Turn } from './sessions.js'
import { latestHandoff } from './store/handoff.js'
import { deleteMemory, INDEX_FILE, listMemories, memoryDir, readMemory, syncIndex } from './store/memory.js'
import { caspianHome, listProjects, projectDir, projectRoot } from './store/paths.js'
import { modelUsage, turnsFromEvents, type ModelUse } from './store/report.js'
import { findSessionRecord, listSessionRecords, type SessionRecord } from './store/sessionIndex.js'
import { readTranscript, transcriptPath } from './store/transcript.js'
import { bold, dim, formatTokens } from './ui.js'

/**
 * The project store's commands — `caspian sessions | resume | memory | handoff | usage`, and the
 * same as /commands in a session. Each returns the lines to print, so they're testable; none
 * creates the project folder just by looking.
 */

export interface Where {
  cwd: string
  /** The store's home; tests pass a temp folder. */
  home?: string
}

const dirOf = (w: Where): string => projectDir(projectRoot(w.cwd), w.home ?? caspianHome())
export const shortId = (id: string): string => id.slice(0, 8)

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.round((now - Date.parse(iso)) / 60_000)
  if (!(mins >= 1)) return 'just now'
  if (mins < 60) return `${mins}m ago`
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

const day = (iso: string): string => iso.slice(0, 16).replace('T', ' ')

/** "Opus 5.5 ×3, GPT-6 Astra" — the session's models by requests run. */
function modelsSummary(r: SessionRecord): string {
  const parts = Object.entries(r.turnsByModel)
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => {
      const slash = key.indexOf('/')
      const [tool, model] = [key.slice(0, slash), key.slice(slash + 1)]
      return `${model === 'default' ? `${tool} (its default)` : modelName(model)}${n > 1 ? ` ×${n}` : ''}`
    })
  return parts.join(', ') || 'no requests run'
}

// ---- sessions / resume -------------------------------------------------------------------------

export async function sessionsLines(w: Where, max = 20): Promise<string[]> {
  const all = (await listSessionRecords(dirOf(w))).filter((r) => r.turns > 0 || r.title)
  if (!all.length) return [dim('No saved sessions in this project yet.')]
  const lines = all.slice(0, max).map((r) => `${bold(shortId(r.id))}  ${dim(ago(r.end).padEnd(9))} ${r.title || dim('(no request)')}  ${dim(`· ${modelsSummary(r)}`)}`)
  if (all.length > max) lines.push(dim(`…and ${all.length - max} older.`))
  lines.push(dim('caspian resume <id> picks one up.'))
  return lines
}

export interface LoadedSession {
  record: SessionRecord
  turns: Turn[]
}

/** A session of this project to resume: by id (or prefix), else the latest. Null when none. */
export async function loadSession(w: Where, idOrPrefix?: string): Promise<LoadedSession | null> {
  const dir = dirOf(w)
  const record = idOrPrefix ? await findSessionRecord(dir, idOrPrefix) : (await listSessionRecords(dir)).find((r) => r.turns > 0) ?? null
  if (!record) return null
  return { record, turns: turnsFromEvents(await readTranscript(transcriptPath(dir, record.id))) }
}

/** Sessions to offer in a picker, newest first. */
export const resumableSessions = async (w: Where): Promise<SessionRecord[]> => (await listSessionRecords(dirOf(w))).filter((r) => r.turns > 0)

// ---- memory ------------------------------------------------------------------------------------

export const MEMORY_USAGE = 'caspian memory [list | show <name> | delete <name>]'

export async function memoryLines(w: Where, args: string[]): Promise<string[]> {
  const dir = dirOf(w)
  const [sub = 'list', ...rest] = args
  const name = rest.join(' ').trim()
  switch (sub) {
    case 'list':
    case 'ls': {
      const all = await listMemories(dir)
      if (!all.length) return [dim('No memories in this project yet — they start after the first change.')]
      await syncIndex(dir)
      const width = Math.max(...all.map((m) => m.name.length))
      return [
        ...all.map(
          (m) =>
            `${bold(m.name.padEnd(width))}  ${m.description || dim('(no description)')}  ${dim(`· ${m.type} · ${m.author === 'user' ? 'yours' : `${m.model ?? 'a model'}${m.tool ? ` via ${m.tool}` : ''}`} · ${m.updated ? ago(m.updated) : ''}`)}`
        ),
        dim(`${path.join(memoryDir(dir), INDEX_FILE)}`)
      ]
    }
    case 'show':
    case 'cat': {
      if (!name) return [`Which one? ${MEMORY_USAGE}`]
      const m = await readMemory(dir, name)
      if (!m) return [`No memory "${name}". caspian memory lists them.`]
      const by = m.author === 'user' ? 'yours' : `written by ${m.model ?? 'a model'}${m.tool ? ` via ${m.tool}` : ''}`
      return [`${bold(m.title)} ${dim(`— ${m.type}, ${by}, updated ${m.updated ? day(m.updated) : '?'}`)}`, '', m.body]
    }
    case 'delete':
    case 'rm': {
      if (!name) return [`Which one? ${MEMORY_USAGE}`]
      return (await deleteMemory(dir, name)) ? [`Deleted memory "${name}"; MEMORY.md updated.`] : [`No memory "${name}". caspian memory lists them.`]
    }
    default:
      return [MEMORY_USAGE]
  }
}

// ---- handoff -----------------------------------------------------------------------------------

export async function handoffLines(w: Where, session?: string): Promise<string[]> {
  const dir = dirOf(w)
  const record = session ? await findSessionRecord(dir, session) : null
  if (session && !record) return [`No session "${session}" in this project. caspian sessions lists them.`]
  const h = await latestHandoff(dir, record?.id)
  if (!h) return [dim(record ? `Session ${shortId(record.id)} has no handoff yet — one is written when it ends.` : 'No handoff yet — one is written when a session ends.')]
  const by = h.model ? `summarized by ${h.model}${h.tool ? ` via ${h.tool}` : ''}` : 'from the transcript only'
  return [`${bold('Handoff')} ${dim(`— session ${shortId(h.session)} #${h.n}, ${day(h.created)}, ${by}`)}`, '', h.body]
}

// ---- usage -------------------------------------------------------------------------------------

export function usageTable(rows: readonly ModelUse[]): string[] {
  if (!rows.length) return [dim('No requests recorded yet.')]
  const cells = rows.map((u) => [
    agentInfo(u.tool)?.label ?? u.tool,
    u.model === 'default' ? 'tool default' : u.model,
    String(u.runs),
    String(u.aux),
    `${formatTokens(u.inputTokens)} / ${formatTokens(u.outputTokens)}`,
    String(u.sessions),
    day(u.first),
    day(u.last)
  ])
  const head = ['Tool', 'Model', 'Requests', 'Own calls', 'Tokens in / out', 'Sessions', 'First used', 'Last used']
  const widths = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)))
  const line = (c: string[]): string => c.map((s, i) => (i >= 2 && i <= 5 ? s.padStart(widths[i]) : s.padEnd(widths[i]))).join('  ')
  return [bold(line(head)), ...cells.map(line)]
}

const transcriptsOf = async (dir: string): Promise<string[]> =>
  (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.jsonl') && n !== 'sessions.jsonl').map((n) => path.join(dir, n))

/** Which models ran, how often and when: this project (default), one session, or every project. */
export async function usageReportLines(w: Where, o: { session?: string; all?: boolean } = {}): Promise<string[]> {
  if (o.all) {
    const projects = await listProjects(w.home ?? caspianHome())
    const transcripts = (await Promise.all(projects.map((p) => transcriptsOf(p.dir)))).flat()
    const rows = modelUsage(await Promise.all(transcripts.map(readTranscript)))
    return [dim(`All projects (${projects.length})`), ...usageTable(rows)]
  }
  const dir = dirOf(w)
  if (o.session) {
    const record = await findSessionRecord(dir, o.session)
    if (!record) return [`No session "${o.session}" in this project. caspian sessions lists them.`]
    const rows = modelUsage([await readTranscript(transcriptPath(dir, record.id))])
    return [dim(`Session ${shortId(record.id)} — ${record.title || '(no request)'}`), ...usageTable(rows)]
  }
  const rows = modelUsage(await Promise.all((await transcriptsOf(dir)).map(readTranscript)))
  return [dim(`This project — ${projectRoot(w.cwd)}`), ...usageTable(rows), ...(rows.length ? [dim('caspian usage --session <id> for one session, --all for every project.')] : [])]
}
