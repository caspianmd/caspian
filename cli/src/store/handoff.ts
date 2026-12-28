import { promises as fs } from 'fs'
import path from 'path'
import type { TranscriptEvent } from './events.js'
import { parse, stringify } from './frontmatter.js'
import { writeFileAtomic } from './paths.js'

/**
 * A handoff: a session squeezed into what the next model needs to carry on — goals, decisions,
 * files touched, open tasks. Goals and files come straight from the transcript; decisions and
 * open tasks from one call on a cheap model (recorded in the frontmatter), or are left out when
 * that call fails. Written to `handoffs/<session>-<n>.md` at session end, and before a switch
 * to another tool or model once the session has moved on since the last one.
 */

export interface Handoff {
  session: string
  n: number
  created: string
  /** The model and tool that wrote decisions/open tasks — null when none did. */
  model: string | null
  tool: string | null
  /** The last transcript event it covers. */
  upToSeq: number
  goals: string[]
  decisions: string[]
  files: string[]
  openTasks: string[]
}

export const handoffsDir = (projectDir: string): string => path.join(projectDir, 'handoffs')

const MAX_GOALS = 8
const MAX_FILES = 30
const GOAL_CHARS = 200

/** Goals (the requests) and files touched, from the transcript alone. */
export function factsFrom(events: readonly TranscriptEvent[]): Pick<Handoff, 'goals' | 'files' | 'upToSeq'> {
  const goals: string[] = []
  const files = new Set<string>()
  for (const e of events) {
    if (e.type === 'user') goals.push(e.text.replace(/\s+/g, ' ').trim().slice(0, GOAL_CHARS))
    if (e.type === 'run_end') for (const f of e.files) files.add(f)
  }
  return { goals: goals.slice(-MAX_GOALS), files: [...files].slice(0, MAX_FILES), upToSeq: events[events.length - 1]?.seq ?? 0 }
}

/** What the model is shown: the session as requests, replies and what each changed. */
export function handoffPrompt(events: readonly TranscriptEvent[], maxChars = 12_000): string {
  const parts: string[] = []
  for (const e of events) {
    if (e.type === 'user') parts.push(`### Request\n${e.text}`)
    else if (e.type === 'assistant') parts.push(`### Reply (${e.tool}/${e.model ?? 'default'})\n${e.text.slice(0, 1500)}`)
    else if (e.type === 'run_end' && e.files.length) parts.push(`Files changed: ${e.files.join(', ')}`)
    else if (e.type === 'run_end' && !e.ok) parts.push(`(the run failed: ${e.error ?? 'unknown error'})`)
  }
  // The end of a long session matters most.
  let text = parts.join('\n\n')
  if (text.length > maxChars) text = `…\n${text.slice(-maxChars)}`
  return `${text}\n\nReply in the ===DECISIONS===/===OPEN TASKS=== format described.`
}

export const HANDOFF_SYSTEM_PROMPT = `You write the handoff note for a coding session, so another AI model can carry on the work
without the transcript. You get the session's requests, the replies and the files changed.

- Decisions: what was decided or settled, with the reason in a few words.
- Open tasks: what's unfinished, failing, or promised but not done — concrete enough to act on.
- Only what the session supports. No code. At most 8 short bullets each; "- none" when empty.

Reply in exactly this format and nothing else:
===DECISIONS===
- …
===OPEN TASKS===
- …`

const bullets = (s: string | undefined): string[] =>
  (s ?? '')
    .split('\n')
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter((l) => l && !/^none\.?$/i.test(l))

export function parseHandoffReply(raw: string): { decisions: string[]; openTasks: string[] } | null {
  const decisions = /===DECISIONS===\s*([\s\S]*?)===OPEN TASKS===/i.exec(raw)?.[1]
  const open = /===OPEN TASKS===\s*([\s\S]*)$/i.exec(raw)?.[1]
  return decisions === undefined || open === undefined ? null : { decisions: bullets(decisions), openTasks: bullets(open) }
}

const list = (items: string[], empty: string): string => (items.length ? items.map((i) => `- ${i}`).join('\n') : `- ${empty}`)

export function handoffBody(h: Handoff): string {
  const unknown = h.model ? 'none' : '(not summarized)'
  return [
    `## Goals\n${list(h.goals, 'none')}`,
    `## Decisions\n${list(h.decisions, unknown)}`,
    `## Files touched\n${list(h.files, 'none')}`,
    `## Open tasks\n${list(h.openTasks, unknown)}`
  ].join('\n\n')
}

/** Saves `h`; returns its path relative to the project folder. */
export async function writeHandoff(projectDir: string, h: Handoff): Promise<string> {
  const rel = path.join('handoffs', `${h.session}-${h.n}.md`)
  const meta = { session: h.session, n: String(h.n), created: h.created, model: h.model, tool: h.tool, upToSeq: String(h.upToSeq) }
  await writeFileAtomic(path.join(projectDir, rel), stringify(meta, handoffBody(h)))
  return rel
}

export interface StoredHandoff {
  file: string
  session: string
  n: number
  created: string
  model: string | null
  tool: string | null
  body: string
}

/** Every handoff in the project (or of one session), newest first. */
export async function listHandoffs(projectDir: string, session?: string): Promise<StoredHandoff[]> {
  const names = (await fs.readdir(handoffsDir(projectDir)).catch(() => [] as string[])).filter((n) => n.endsWith('.md'))
  const all = await Promise.all(
    names.map(async (name): Promise<StoredHandoff | null> => {
      const text = await fs.readFile(path.join(handoffsDir(projectDir), name), 'utf-8').catch(() => null)
      if (text === null) return null
      const { meta, body } = parse(text)
      if (!meta.session || !meta.created) return null
      return { file: path.join('handoffs', name), session: meta.session, n: Number(meta.n) || 0, created: meta.created, model: meta.model ?? null, tool: meta.tool ?? null, body }
    })
  )
  return all
    .filter((h): h is StoredHandoff => !!h && (!session || h.session === session))
    .sort((a, b) => b.created.localeCompare(a.created) || b.n - a.n)
}

export async function latestHandoff(projectDir: string, session?: string): Promise<StoredHandoff | null> {
  return (await listHandoffs(projectDir, session))[0] ?? null
}
