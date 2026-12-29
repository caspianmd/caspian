import { importedContext } from '../../../cli/src/imports/store.js'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import type { ContextProblem } from '../../../shared/ipc'
import { PRODUCT_CONTEXT_HEADINGS } from '../../../shared/contextSchema'
import { LOG_DATE, readLog } from '../../../cli/src/logStamp.js'

/**
 * A project's durable "design memory": ONE Markdown file, `<dir>/versions/context.md`,
 * that the user and the AI both read and edit. Every model call (ask, propose, revise)
 * feeds it back in, so a change knows what the project is for, what was decided, what
 * already happened, and what the user wants respected — independent of which provider
 * or model happens to be active.
 *
 * Layout (the checker below flags anything else, and the app then stops writing to the
 * file until it's fixed — see `validateContext`):
 *
 *   ---                       frontmatter: caspian_context: 1, origin, title, created, api_url
 *   ## Brief                  the original brief (app writes once; fenced so its own
 *                             `#` lines can't be mistaken for headings)
 *   ## Decisions              AI-maintained after each applied change; user may edit
 *   ## Current state          AI-maintained after each applied change; user may edit
 *   ## Change log             the app appends one line per event — never the model
 *   ## Notes                  the user's. The AI never rewrites it and treats it as authoritative.
 *
 * Replaces the old `versions/context.json` (migrated on first read, see `readContextText`).
 */

export const SECTIONS = PRODUCT_CONTEXT_HEADINGS
export type SectionName = (typeof SECTIONS)[number]

export type ContextEventKind = 'applied' | 'rejected' | 'asked'

const NONE_YET = '_None yet._'
const FORMAT_VERSION = 1
/** Keep the prompt bounded even after a long history. */
const MAX_BRIEF_CHARS = 6000
const MAX_SECTION_PROMPT_CHARS = 3000
const MAX_RAW_FALLBACK_CHARS = 12000
const MAX_LOG_ENTRIES_KEPT = 200
const MAX_APPLIED_IN_PROMPT = 40
const MAX_REJECTED_IN_PROMPT = 10
const MAX_ASKED_IN_PROMPT = 8
const MAX_NOTED_IN_PROMPT = 15
const MAX_LOG_TEXT_CHARS = 400

const contextDir = (dir: string): string => path.join(dir, 'versions')
const mdPath = (dir: string): string => path.join(contextDir(dir), 'context.md')
const jsonPath = (dir: string): string => path.join(contextDir(dir), 'context.json')

const LOG_LINE = new RegExp(`^- ${LOG_DATE} · (applied|rejected|asked|noted) · \\S.*$`)
const DATED = /^[-*] \d{4}-\d{2}-\d{2}/
const HEADING = /^## (.+?)\s*$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

// ---- Parsing ------------------------------------------------------------------------

interface Section {
  name: string
  /** 0-based line index of the `## ` heading. */
  headingLine: number
  /** Body lines are (headingLine, endLine) — endLine is the next heading or EOF. */
  endLine: number
}

export interface ParsedContext {
  lines: string[]
  frontmatter: Record<string, string>
  /** Line index where the body starts (just after the frontmatter, or 0 if there is none). */
  bodyStart: number
  sections: Section[]
  problems: ContextProblem[]
}

/** Splits the file into frontmatter + `## ` sections and collects every structural
 *  problem. Never throws — a file the user has mangled just yields problems. Headings
 *  inside fenced code blocks are ignored (the Brief is fenced for exactly this reason). */
export function parseContext(text: string): ParsedContext {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const problems: ContextProblem[] = []
  const frontmatter: Record<string, string> = {}
  let bodyStart = 0

  if (text.trim() === '') {
    return { lines, frontmatter, bodyStart, sections: [], problems: [{ message: 'The file is empty.' }] }
  }

  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
    if (close === -1) {
      problems.push({ line: 1, message: 'The frontmatter block starts with --- but never closes.' })
    } else {
      for (let i = 1; i < close; i++) {
        const m = lines[i].match(/^([A-Za-z_][\w-]*):\s?(.*)$/)
        if (m) frontmatter[m[1]] = m[2].trim()
        else if (lines[i].trim()) problems.push({ line: i + 1, message: `Frontmatter line isn't "key: value": ${clip(lines[i])}` })
      }
      bodyStart = close + 1
    }
  } else {
    problems.push({ line: 1, message: 'The file must start with a --- frontmatter block.' })
  }
  if (frontmatter.caspian_context !== String(FORMAT_VERSION) && bodyStart > 0) {
    problems.push({ line: 1, message: `Frontmatter needs "caspian_context: ${FORMAT_VERSION}".` })
  }

  const sections: Section[] = []
  let fence: string | null = null
  for (let i = bodyStart; i < lines.length; i++) {
    const f = lines[i].match(FENCE)
    if (f) {
      if (fence === null) fence = f[1][0]
      else if (f[1][0] === fence) fence = null
      continue
    }
    if (fence !== null) continue
    const h = lines[i].match(HEADING)
    if (h) {
      if (sections.length) sections[sections.length - 1].endLine = i
      sections.push({ name: h[1], headingLine: i, endLine: lines.length })
    }
  }
  if (fence !== null) problems.push({ message: 'A code fence (``` or ~~~) is opened but never closed.' })

  const seen = new Set<string>()
  for (const s of sections) {
    if (!(SECTIONS as readonly string[]).includes(s.name)) {
      problems.push({
        line: s.headingLine + 1,
        message: `Unknown section "## ${s.name}". Use one of ${SECTIONS.map((n) => `"${n}"`).join(', ')} — put your own headings under Notes as ### instead.`
      })
    } else if (seen.has(s.name)) {
      problems.push({ line: s.headingLine + 1, message: `Section "## ${s.name}" appears more than once.` })
    }
    seen.add(s.name)
  }
  for (const name of SECTIONS) {
    if (!seen.has(name)) problems.push({ message: `Missing the "## ${name}" section.` })
  }

  const log = sections.find((s) => s.name === 'Change log')
  if (log) {
    for (let i = log.headingLine + 1; i < log.endLine; i++) {
      const l = lines[i].trim()
      if (!l || l.startsWith('<!--') || l === NONE_YET) continue
      if (!LOG_LINE.test(lines[i])) {
        // Never blocking: the line is kept and read as "noted".
        if (DATED.test(lines[i])) {
          problems.push({ line: i + 1, warning: true, message: `No status, so this line is read as "noted". To give it one, write "- date · applied|rejected|asked · what happened": ${clip(lines[i])}` })
        } else if (/^[-*] /.test(lines[i])) {
          problems.push({ line: i + 1, warning: true, message: `No date on this change-log line. It is kept where it is: ${clip(lines[i])}` })
        }
      }
    }
  }

  return { lines, frontmatter, bodyStart, sections, problems }
}

/** Whether anything wrong with the file is bad enough that Copilot mustn't write to it. */
const blocked = (p: ParsedContext): boolean => p.problems.some((x) => !x.warning)

function clip(s: string): string {
  const t = s.trim()
  return t.length > 70 ? `${t.slice(0, 70)}…` : t
}

/** The structural problems in `text` (empty = healthy). What the red ! in the right
 *  sidebar reflects. */
export function validateContext(text: string): ContextProblem[] {
  return parseContext(text).problems
}

function bodyOf(p: ParsedContext, name: SectionName): string {
  const s = p.sections.find((x) => x.name === name)
  if (!s) return ''
  return p.lines.slice(s.headingLine + 1, s.endLine).join('\n').trim()
}

/** A section's text without the app's `<!-- guidance -->` comments and the "None yet"
 *  placeholder — what actually goes to a model. */
function contentOf(p: ParsedContext, name: SectionName): string {
  const body = bodyOf(p, name)
    .split('\n')
    .filter((l) => !l.trim().startsWith('<!--'))
    .join('\n')
    .trim()
  return body === NONE_YET ? '' : body
}

/** The Brief is stored inside a fence (so headings in it can't break the structure);
 *  strip that back off. */
function unfence(body: string): string {
  const lines = body.split('\n')
  const first = lines[0]?.match(FENCE)
  if (!first) return body
  const fence = first[1]
  const last = lines[lines.length - 1]?.trim()
  const end = last && last.startsWith(fence[0].repeat(fence.length)) && lines.length > 1 ? lines.length - 1 : lines.length
  return lines.slice(1, end).join('\n').trim()
}

// ---- Rendering ----------------------------------------------------------------------

export function hashText(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

function fenceFor(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length))
  return '`'.repeat(longest + 1)
}

function stamp(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ')
}

function oneLine(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > MAX_LOG_TEXT_CHARS ? `${t.slice(0, MAX_LOG_TEXT_CHARS)}…` : t
}

interface RenderFields {
  origin: 'prompt' | 'external'
  title: string
  brief: string
  apiUrl?: string
  createdAt: string
  log: string[]
}

const GUIDE_AI = '<!-- Kept up to date by Caspian\'s AI after each applied change. You can edit it too. -->'
const GUIDE_LOG =
  '<!-- Caspian appends one line per event: - YYYY-MM-DD HH:MM (UTC) · applied|rejected|asked · what happened. Keep that shape. -->'
const GUIDE_NOTES =
  '<!-- Yours. The AI never rewrites this section and treats it as authoritative — add anything it should always respect. Use ### for your own sub-headings. -->'

function renderContext(f: RenderFields): string {
  const brief = f.brief.trim()
  const fence = fenceFor(brief)
  const fm = [
    '---',
    `caspian_context: ${FORMAT_VERSION}`,
    `origin: ${f.origin}`,
    `title: ${f.title.replace(/\s+/g, ' ').trim()}`,
    `created: ${f.createdAt}`,
    ...(f.apiUrl ? [`api_url: ${f.apiUrl}`] : []),
    '---'
  ]
  return (
    [
      ...fm,
      '',
      '## Brief',
      '',
      brief ? `${fence}text\n${brief}\n${fence}` : NONE_YET,
      '',
      '## Decisions',
      '',
      GUIDE_AI,
      NONE_YET,
      '',
      '## Current state',
      '',
      GUIDE_AI,
      NONE_YET,
      '',
      '## Change log',
      '',
      GUIDE_LOG,
      ...(f.log.length ? f.log : [NONE_YET]),
      '',
      '## Notes',
      '',
      GUIDE_NOTES,
      ''
    ].join('\n') + '\n'
  )
}

/** Replaces one section's body with `body`, keeping its heading. Assumes `text` parsed
 *  clean — callers check `validateContext` first. */
function replaceSection(text: string, name: SectionName, body: string, keepComments = true): string {
  const p = parseContext(text)
  const s = p.sections.find((x) => x.name === name)
  if (!s) return text
  const old = p.lines.slice(s.headingLine + 1, s.endLine)
  const comments = keepComments ? old.filter((l) => l.trim().startsWith('<!--')) : []
  const next = [...p.lines.slice(0, s.headingLine + 1), '', ...comments, ...body.split('\n'), '', ...p.lines.slice(s.endLine)]
  return next.join('\n')
}

// ---- Disk ---------------------------------------------------------------------------

/** Write-then-rename, so a crash mid-write can never leave a half-written context. */
export async function writeAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await fs.writeFile(tmp, text, 'utf-8')
  await fs.rename(tmp, file)
}

interface LegacyContext {
  origin?: 'prompt' | 'external'
  title?: string
  brief?: string
  apiUrl?: string
  createdAt?: string
  changes?: { instruction?: string; at?: string }[]
}

/** One-time conversion of the old `versions/context.json`: written as `context.md`, the
 *  JSON kept beside it as `context.json.bak` (never deleted). Returns the new text, or
 *  null when there was nothing to migrate. A no-op if `context.md` already exists. */
export async function migrateContextJson(dir: string): Promise<string | null> {
  try {
    await fs.access(mdPath(dir))
    return null
  } catch {
    /* no md yet — carry on */
  }
  let legacy: LegacyContext
  try {
    legacy = JSON.parse(await fs.readFile(jsonPath(dir), 'utf-8')) as LegacyContext
  } catch {
    return null
  }
  const changes = Array.isArray(legacy.changes) ? legacy.changes : []
  const text = renderContext({
    origin: legacy.origin === 'prompt' ? 'prompt' : 'external',
    title: legacy.title ?? '',
    brief: (legacy.brief ?? '').slice(0, MAX_BRIEF_CHARS),
    apiUrl: legacy.apiUrl,
    createdAt: legacy.createdAt ?? new Date().toISOString(),
    log: changes
      .filter((c) => c.instruction?.trim())
      .map((c) => `- ${stamp(c.at ?? new Date().toISOString())} · applied · ${oneLine(c.instruction!)}`)
  })
  await writeAtomic(mdPath(dir), text)
  await fs.rename(jsonPath(dir), `${jsonPath(dir)}.bak`).catch(() => undefined)
  return text
}

/** The raw text of the project's context file, migrating an old `context.json` first.
 *  Null when the project has no context yet. */
export async function readContextText(dir: string): Promise<string | null> {
  try {
    return await fs.readFile(mdPath(dir), 'utf-8')
  } catch {
    return migrateContextJson(dir)
  }
}

/** Records the brief once, right after a prompt-built project is installed. No-op if a
 *  context already exists. */
export async function initCanvasContext(
  dir: string,
  fields: { title: string; brief: string; apiUrl?: string }
): Promise<void> {
  if (await readContextText(dir)) return
  await writeAtomic(
    mdPath(dir),
    renderContext({
      origin: 'prompt',
      title: fields.title,
      brief: fields.brief.slice(0, MAX_BRIEF_CHARS),
      apiUrl: fields.apiUrl?.trim() || undefined,
      createdAt: new Date().toISOString(),
      log: []
    })
  )
}

/** Reads the context, creating a minimal `external`-origin one first for a project that
 *  never had it (folder-installed, or older). `seedBrief` (e.g. the manifest description)
 *  seeds the Brief in that case. */
export async function ensureContextText(dir: string, seedBrief = '', title = ''): Promise<string> {
  const existing = await readContextText(dir)
  if (existing !== null) return existing
  const text = renderContext({
    origin: 'external',
    title,
    brief: seedBrief.trim().slice(0, MAX_BRIEF_CHARS),
    createdAt: new Date().toISOString(),
    log: []
  })
  await writeAtomic(mdPath(dir), text)
  return text
}

/** The Change log's entries, oldest day first. */
function logEntries(p: ParsedContext): string[] {
  const s = p.sections.find((x) => x.name === 'Change log')
  return s ? readLog(p.lines.slice(s.headingLine + 1, s.endLine)).entries : []
}

/** Appends one line to the Change log. If the file has structural problems the user has
 *  to fix, nothing is written (returns false) — the app won't guess its way around a
 *  broken file. Trims the log to the newest `MAX_LOG_ENTRIES_KEPT` entries. */
export async function recordCanvasEvent(
  dir: string,
  kind: ContextEventKind,
  text: string,
  seed?: { brief?: string; title?: string }
): Promise<boolean> {
  const trimmed = oneLine(text)
  if (!trimmed) return false
  const current = await ensureContextText(dir, seed?.brief, seed?.title)
  const p = parseContext(current)
  if (blocked(p)) return false
  const log = p.sections.find((s) => s.name === 'Change log')!
  const body = p.lines.slice(log.headingLine + 1, log.endLine)
  const { comments, entries } = readLog([...body, `- ${stamp(new Date().toISOString())} · ${kind} · ${trimmed}`])
  const next = replaceSection(current, 'Change log', [...comments, ...entries.slice(-MAX_LOG_ENTRIES_KEPT)].join('\n'), false)
  await writeAtomic(mdPath(dir), next)
  return true
}

/** Replaces Decisions and Current state with the AI's refreshed versions. Same rule as
 *  above: does nothing to a file with problems. Notes and Change log are never touched. */
export async function applyContextSummary(
  dir: string,
  summary: { decisions: string; state: string }
): Promise<boolean> {
  const current = await readContextText(dir)
  if (current === null || blocked(parseContext(current))) return false
  const clean = (s: string): string => s.trim().slice(0, MAX_SECTION_PROMPT_CHARS) || NONE_YET
  let next = replaceSection(current, 'Decisions', clean(summary.decisions))
  next = replaceSection(next, 'Current state', clean(summary.state))
  if (blocked(parseContext(next))) return false
  await writeAtomic(mdPath(dir), next)
  return true
}

/** The user's own save from the Context tab. `baseHash` is the hash of what they started
 *  editing — if the file changed on disk since, refuse rather than overwrite. */
export async function saveContextText(
  dir: string,
  text: string,
  baseHash: string
): Promise<{ hash: string; problems: ContextProblem[] }> {
  const current = await readContextText(dir)
  if (current !== null && hashText(current) !== baseHash) {
    throw new Error('The context changed on disk since you opened it. Reload to see the latest, then re-apply your edit.')
  }
  const normalized = text.replace(/\r\n/g, '\n')
  await writeAtomic(mdPath(dir), normalized)
  return { hash: hashText(normalized), problems: validateContext(normalized) }
}

// ---- For prompts ---------------------------------------------------------------------

/** Everything a model call is told about the project: its context (brief, decisions, history,
 *  the user's notes). */
export async function contextForPrompt(dir: string): Promise<string> {
  return (await productContextForPrompt(dir)) + await importedContext(dir)
}

/** A prose block for a model prompt, or '' when there's nothing to add. A healthy file is
 *  rendered section by section (bounded); a file with problems is passed through as raw
 *  text instead, so a broken edit never blocks or blanks a call. */
async function productContextForPrompt(dir: string): Promise<string> {
  const text = await readContextText(dir)
  if (text === null) return ''
  const p = parseContext(text)

  if (blocked(p)) {
    return (
      '## Background — the project\'s context file (it has formatting problems, so it is shown raw)\n\n' +
      text.slice(0, MAX_RAW_FALLBACK_CHARS) +
      '\n\nPreserve that intent and anything the user wrote in it unless the new request below overrides it.\n\n'
    )
  }

  const brief = unfence(contentOf(p, 'Brief')).slice(0, MAX_BRIEF_CHARS)
  const decisions = contentOf(p, 'Decisions').slice(0, MAX_SECTION_PROMPT_CHARS)
  const state = contentOf(p, 'Current state').slice(0, MAX_SECTION_PROMPT_CHARS)
  const notes = contentOf(p, 'Notes').slice(0, MAX_SECTION_PROMPT_CHARS)
  const log = logEntries(p)
  const by = (kind: ContextEventKind, n: number): string[] =>
    log.filter((l) => l.includes(` · ${kind} · `)).slice(-n).map((l) => l.replace(/^- /, ''))

  if (!brief && !decisions && !state && !notes && log.length === 0) return ''

  const out: string[] = ['## Background — how this project came to be', '']
  if (brief) out.push('It was originally built from this brief:', '', '"""', brief, '"""', '')
  if (p.frontmatter.api_url) out.push(`Its data comes from: ${p.frontmatter.api_url}`, '')
  if (decisions) out.push('Decisions made so far:', '', decisions, '')
  if (state) out.push('Its current state:', '', state, '')
  const applied = by('applied', MAX_APPLIED_IN_PROMPT)
  const totalApplied = log.filter((l) => l.includes(' · applied · ')).length
  if (applied.length) {
    if (totalApplied > applied.length) out.push(`(…${totalApplied - applied.length} earlier change${totalApplied - applied.length === 1 ? '' : 's'} omitted…)`)
    out.push('Changes applied since then, in order:', '', ...applied.map((l, i) => `${totalApplied - applied.length + i + 1}. ${l}`), '')
  }
  const rejected = by('rejected', MAX_REJECTED_IN_PROMPT)
  if (rejected.length) out.push('Proposed changes the user REJECTED (do not redo these):', '', ...rejected.map((l) => `- ${l}`), '')
  const asked = by('asked', MAX_ASKED_IN_PROMPT)
  if (asked.length) out.push('Recent things the user asked about:', '', ...asked.map((l) => `- ${l}`), '')
  const noted = log.filter((l) => !/ · (applied|rejected|asked) · /.test(l)).slice(-MAX_NOTED_IN_PROMPT)
  if (noted.length) out.push('Also noted in the change history:', '', ...noted.map((l) => l.replace(/^[-*] /, '- ')), '')
  if (notes) out.push("The user's own notes for this project — authoritative, follow them:", '', notes, '')
  out.push('Preserve that intent and those past changes unless the new request below overrides them.', '', '')
  return out.join('\n')
}

/** What the summary-refresh call gets to work from. */
export async function contextSummaryInputs(dir: string): Promise<{
  decisions: string
  state: string
  recentLog: string[]
} | null> {
  const text = await readContextText(dir)
  if (text === null) return null
  const p = parseContext(text)
  if (blocked(p)) return null
  return {
    decisions: contentOf(p, 'Decisions'),
    state: contentOf(p, 'Current state'),
    recentLog: logEntries(p).slice(-15)
  }
}

/** Status for the right sidebar: does a file exist, and is it healthy. */
/** True while the file says nothing about the project: blank, or only the empty template. */
export function isContextEmpty(text: string): boolean {
  if (!text.trim()) return true
  const p = parseContext(text)
  if (p.problems.length) return false
  return (['Brief', 'Decisions', 'Current state', 'Notes'] as const).every((n) => !unfence(contentOf(p, n)))
}

export async function contextStatus(dir: string): Promise<{ exists: boolean; empty: boolean; problems: ContextProblem[] }> {
  const text = await readContextText(dir)
  if (text === null) return { exists: false, empty: true, problems: [] }
  const empty = isContextEmpty(text)
  return { exists: true, empty, problems: empty ? [] : validateContext(text) }
}
