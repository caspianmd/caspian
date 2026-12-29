import { promises as fs } from 'fs'
import path from 'path'
import { readLog } from './logStamp.js'

/**
 * The repo's durable memory: ONE Markdown file, `<repo>/.caspian/context.md`, fed into every
 * request whichever tool or model runs it — so switching from Claude Code to Codex mid-task
 * loses nothing and nobody re-summarizes. Same idea and sections as the desktop app's
 * `versions/context.md` (canvasContext.ts), minus the Brief (a repo has its README/CLAUDE.md):
 *
 *   ## Decisions       cheap model keeps it current after each change; the user may edit
 *   ## Current state   same
 *   ## Change log      caspian appends one line per request — never the model
 *   ## Notes           the user's; the model never rewrites it and treats it as authoritative
 *
 * `.caspian/` gets its own `.gitignore` (`*`) on creation, so it stays out of commits and out
 * of "what changed" — delete that file to commit the context with the repo instead.
 */

export const SECTIONS = ['Decisions', 'Current state', 'Change log', 'Notes'] as const
type SectionName = (typeof SECTIONS)[number]

const NONE_YET = '_None yet._'
const MAX_SECTION_PROMPT_CHARS = 3000
const MAX_RAW_FALLBACK_CHARS = 12_000
const MAX_LOG_KEPT = 200
const MAX_LOG_IN_PROMPT = 15
const MAX_LOG_TEXT_CHARS = 300

export const contextDir = (root: string): string => path.join(root, '.caspian')
export const contextPath = (root: string): string => path.join(contextDir(root), 'context.md')

function initialText(): string {
  return (
    `---\ncaspian_context: 1\n---\n\n` +
    `# Caspian context\n\n` +
    `Shared memory for every AI tool caspian runs in this repo. Edit Decisions, Current state or\n` +
    `Notes freely; caspian appends to the Change log.\n\n` +
    SECTIONS.map((s) => `## ${s}\n\n${s === 'Change log' ? '' : `${NONE_YET}\n`}`).join('\n')
  )
}

interface Parsed {
  lines: string[]
  /** Section name → [first body line, end line) — null when the file isn't in the expected shape. */
  sections: Map<SectionName, [number, number]> | null
}

export function parseContext(text: string): Parsed {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const heads: { name: string; line: number }[] = []
  let fence = false
  lines.forEach((l, i) => {
    if (/^ {0,3}(`{3,}|~{3,})/.test(l)) fence = !fence
    const m = !fence && /^## (.+?)\s*$/.exec(l)
    if (m) heads.push({ name: m[1], line: i })
  })
  const sections = new Map<SectionName, [number, number]>()
  heads.forEach((h, i) => {
    if ((SECTIONS as readonly string[]).includes(h.name) && !sections.has(h.name as SectionName)) {
      sections.set(h.name as SectionName, [h.line + 1, heads[i + 1]?.line ?? lines.length])
    }
  })
  return { lines, sections: sections.size === SECTIONS.length ? sections : null }
}

function body(p: Parsed, name: SectionName): string {
  const range = p.sections?.get(name)
  if (!range) return ''
  const text = p.lines.slice(range[0], range[1]).join('\n').trim()
  return text === NONE_YET ? '' : text
}

function changeLog(p: Parsed, add: string[] = []): { comments: string[]; entries: string[] } {
  const range = p.sections?.get('Change log')
  return readLog([...(range ? p.lines.slice(range[0], range[1]) : []), ...add])
}

/** Replaces section bodies, keeping everything else byte for byte. */
function withSections(p: Parsed, replace: Partial<Record<SectionName, string>>): string {
  const lines = [...p.lines]
  // Bottom-up, so earlier ranges stay valid.
  const order = [...p.sections!.entries()].sort((a, b) => b[1][0] - a[1][0])
  for (const [name, [from, to]] of order) {
    const text = replace[name]
    if (text === undefined) continue
    lines.splice(from, to - from, '', ...(text.trim() ? text.trim().split('\n') : [NONE_YET]), '')
  }
  return lines.join('\n')
}

async function read(root: string): Promise<string | null> {
  return fs.readFile(contextPath(root), 'utf-8').catch(() => null)
}

async function writeAtomic(root: string, text: string): Promise<void> {
  const file = contextPath(root)
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, text, 'utf-8')
  await fs.rename(tmp, file)
}

/** Creates the file (and `.caspian/.gitignore`) if missing. */
export async function ensureContext(root: string): Promise<void> {
  if ((await read(root)) !== null) return
  await fs.mkdir(contextDir(root), { recursive: true })
  const ignore = path.join(contextDir(root), '.gitignore')
  await fs.writeFile(ignore, '*\n', { flag: 'wx' }).catch(() => undefined)
  await writeAtomic(root, initialText())
}

/** The context as a prompt block, or '' when there's nothing in it yet. A file the user broke
 *  is passed through raw (bounded) rather than dropped. */
export async function contextForPrompt(root: string): Promise<string> {
  const text = await read(root)
  if (text === null) return ''
  const p = parseContext(text)
  if (!p.sections) {
    return `## Project context (from .caspian/context.md, shown raw)\n\n${text.slice(0, MAX_RAW_FALLBACK_CHARS)}\n\n`
  }
  const parts: string[] = []
  const add = (title: string, s: string): void => {
    if (s) parts.push(`### ${title}\n${s.slice(0, MAX_SECTION_PROMPT_CHARS)}`)
  }
  add('Decisions', body(p, 'Decisions'))
  add('Current state', body(p, 'Current state'))
  add('Recent activity (oldest first)', changeLog(p).entries.slice(-MAX_LOG_IN_PROMPT).join('\n'))
  add("The developer's notes — authoritative, always respect these", body(p, 'Notes'))
  if (!parts.length) return ''
  return `## Project context\n\nShared memory from earlier work in this repo, possibly by other AI tools.\n\n${parts.join('\n\n')}\n\n`
}

function stamp(d = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const oneLine = (s: string, max: number): string => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export interface LogEntry {
  kind: 'changed' | 'asked'
  tool: string
  request: string
  /** Files changed, for a change. */
  files?: string[]
}

export async function appendLog(root: string, e: LogEntry): Promise<void> {
  await ensureContext(root)
  const text = (await read(root))!
  const p = parseContext(text)
  if (!p.sections) return // the user has to fix the file first; never write over their edit
  const files = e.files?.length ? ` [${e.files.slice(0, 6).join(', ')}${e.files.length > 6 ? ', …' : ''}]` : ''
  const line = `- ${stamp()} · ${e.kind} · ${oneLine(e.request, MAX_LOG_TEXT_CHARS)}${files} (${e.tool})`
  const { comments, entries } = changeLog(p, [line])
  await writeAtomic(root, withSections(p, { 'Change log': [...comments, ...entries.slice(-MAX_LOG_KEPT)].join('\n') }))
}

export interface SummaryInputs {
  decisions: string
  state: string
  recentLog: string[]
}

export async function summaryInputs(root: string): Promise<SummaryInputs | null> {
  const text = await read(root)
  if (text === null) return null
  const p = parseContext(text)
  if (!p.sections) return null
  return { decisions: body(p, 'Decisions'), state: body(p, 'Current state'), recentLog: changeLog(p).entries.slice(-MAX_LOG_IN_PROMPT) }
}

export async function applySummary(root: string, s: { decisions: string; state: string }): Promise<void> {
  const text = await read(root)
  if (text === null) return
  const p = parseContext(text)
  if (!p.sections) return
  await writeAtomic(root, withSections(p, { Decisions: s.decisions, 'Current state': s.state }))
}

export const CONTEXT_SUMMARY_SYSTEM_PROMPT = `You maintain the shared context file for a code repository. AI coding tools read it before
every request, so it must stay short, accurate and useful.

You get the current text of two sections, the recent activity log, and the change that was JUST
made (the request and the coding agent's own report). Update both sections:
- Decisions: durable choices and constraints (what was chosen, what was ruled out, and why, in a
  few words). Add anything the new change decided; drop what it made obsolete. Keep lines the
  developer wrote — they may have edited these sections.
- Current state: where the work stands now, in a few bullets — what exists, what was just done,
  known gaps or follow-ups the agent mentioned.
- Only state what the inputs support. Do not invent. No code.
- At most about 1200 characters per section, as markdown bullets.

Reply in exactly this format and nothing else:
===DECISIONS===
<markdown>
===STATE===
<markdown>`

export function parseSummary(raw: string): { decisions: string; state: string } | null {
  const decisions = /===DECISIONS===\s*([\s\S]*?)===STATE===/i.exec(raw)?.[1]?.trim()
  const state = /===STATE===\s*([\s\S]*)$/i.exec(raw)?.[1]?.trim()
  return decisions !== undefined && state ? { decisions, state } : null
}
