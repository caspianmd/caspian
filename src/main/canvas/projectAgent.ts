import vm from 'vm'

/**
 * The project agent: changes a project in small steps, the way Claude Code edits a codebase,
 * instead of asking for whole files back. The model gets tools over the project's files —
 * list, read (line ranges), search, exact-match edit, write, check — and works in a loop:
 * each tool result goes back to it, and it decides the next move, until it calls `finish`.
 *
 * - It reads only what it needs; nothing is sent up front but a file list.
 * - Edits are `old_string` → `new_string`, which must match the file exactly once (as Claude
 *   Code's Edit tool), and the file must have been read first. A failed edit is an error the
 *   model sees and fixes on its next turn, never a failed change.
 * - `check_project` validates canvas.json, the page list and every script's syntax, then runs
 *   the pages (runtimeCheck.ts) for uncaught errors; `finish` is refused while it reports
 *   problems (up to MAX_FINISH_REFUSALS times).
 * - When the conversation gets long, old read/search output is cleared first (it can be read
 *   again), keeping the latest turns intact.
 *
 * Everything here works on an in-memory copy of the files; the caller stages the result as a
 * candidate the user accepts or rejects, like any other change. The model call itself is
 * injected (`RunTurn`), so this module has no provider code and can be tested with a script;
 * cancelling is the RunTurn's job (it throws).
 */

// ---- Messages and the model turn ---------------------------------------------------------

export interface AgentToolCall {
  id: string
  name: string
  /** Raw JSON arguments, as the model wrote them. */
  arguments: string
}

/** The first user message may carry images (a new project's reference screenshots). */
export type AgentUserContent = string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[]

export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: AgentUserContent }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface AgentToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface AgentTurn {
  text: string
  toolCalls: AgentToolCall[]
  /** The reply hit its output limit. */
  truncated: boolean
}

export type RunTurn = (
  messages: AgentMessage[],
  tools: AgentToolDef[],
  maxTokens: number,
  onChars: (chars: number) => void
) => Promise<AgentTurn>

/** The model answered without using any tool on its very first turn — it (or the route to it)
 *  doesn't support tool calling. The caller falls back to the whole-file flow. */
export class AgentToolsUnsupported extends Error {
  constructor() {
    super('The model did not use the project tools.')
  }
}

// ---- Files --------------------------------------------------------------------------------

/** Project-relative path → contents. */
export type ProjectFiles = Map<string, string>

const PAGE_PATH = /^dist\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.html$/
/** A page's own scripts, styles and data next to it (versioned with it — see canvasVersions.ts). */
const ASSET_PATH = /^dist\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(js|mjs|css|json)$/
const BACKEND_PATH = /^backend\/(index\.js|package\.json|main\.py|requirements\.txt)$/
const WRITABLE_FIXED = new Set(['canvas.json', 'user-fields.json'])

function isWritable(p: string): boolean {
  return WRITABLE_FIXED.has(p) || PAGE_PATH.test(p) || (ASSET_PATH.test(p) && p !== 'dist/canvas.json') || BACKEND_PATH.test(p)
}

/** What the model may create: its own pages and their scripts/styles, canvas.json, the backend's files, user-fields.json. */
function writableRule(): string {
  return (
    'canvas.json, user-fields.json, dist/<name>.html, dist/<name>.js|.mjs|.css|.json (a page\'s own scripts, styles and data), ' +
    'backend/index.js, backend/package.json, backend/main.py, backend/requirements.txt'
  )
}

export interface AgentTodo {
  label: string
  status: 'pending' | 'active' | 'done'
}

export interface ProjectAgentOptions {
  runTurn: RunTurn
  system: string
  /** The first user message: the change, the project's background and the rules for this project. */
  task: string
  /** Images to show with the task (base64). */
  images?: { mediaType: string; data: string }[]
  files: ProjectFiles
  /** Files the model may read but not change (e.g. a hand-written project's dist/*.js). */
  readOnly?: Set<string>
  /** Validates canvas.json's parsed object the way the host will; throws with the problem. */
  validateManifest: (json: Record<string, unknown>) => void
  /** Runs the pages and reports runtime errors (runtimeCheck.ts). Only called once the static
   *  checks pass. Absent in tests. */
  runtimeCheck?: (files: ProjectFiles) => Promise<string[]>
  contextWindowTokens: number
  maxTokensPerTurn: number
  maxTurns?: number
  onProgress?: (p: { turn: number; chars?: number; todos: AgentTodo[]; activity?: string }) => void
}

export interface ProjectAgentResult {
  files: ProjectFiles
  /** Paths whose contents differ from the starting files (including new ones). */
  changed: Set<string>
  summary: string
  turns: number
  /** Problems check_project still reported when the agent finished (usually none). */
  unresolved: string[]
}

export const MAX_TURNS = 60
const MAX_NUDGES = 2
const MAX_FINISH_REFUSALS = 3
const READ_MAX_LINES = 800
const READ_MAX_CHARS = 48_000
const SEARCH_MAX_MATCHES = 80
const CHARS_PER_TOKEN = 4
/** Clear old tool output once the conversation passes this share of the context window. */
const COMPACT_AT = 0.5
/** The most recent messages are never cleared. */
const KEEP_RECENT = 8
const CLEARED = '[Output cleared to save space. Call read_file or search again if you need it.]'

// ---- Tool definitions ---------------------------------------------------------------------

const obj = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
})

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: "List the project's files with their line counts.",
      parameters: obj({}, [])
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a file, with line numbers (each line is "<number>\\t<text>"; the number and tab are NOT part of the file). ' +
        `Reads at most ${READ_MAX_LINES} lines per call: pass offset (1-based first line) and limit to read further or a smaller range.`,
      parameters: obj(
        {
          path: { type: 'string' },
          offset: { type: 'integer', description: 'First line to read, 1-based. Default 1.' },
          limit: { type: 'integer', description: `Number of lines. Default and maximum ${READ_MAX_LINES}.` }
        },
        ['path']
      )
    }
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search file contents with a JavaScript regular expression. Returns "path:line: text" for each match.',
      parameters: obj(
        {
          pattern: { type: 'string' },
          path: { type: 'string', description: 'Only search this file. Default: every file.' },
          ignore_case: { type: 'boolean' }
        },
        ['pattern']
      )
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace old_string with new_string in a file you have read. old_string must match the file EXACTLY (same whitespace and ' +
        'indentation, no line-number prefixes) and occur exactly once — include a few surrounding lines to make it unique, or set ' +
        'replace_all to change every occurrence. Prefer several small edits over one big one.',
      parameters: obj(
        {
          path: { type: 'string' },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
          replace_all: { type: 'boolean' }
        },
        ['path', 'old_string', 'new_string']
      )
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        `Create a file, or replace one you have read entirely. Only for new files or a genuine rewrite — use edit_file for changes. ` +
        `Writable paths: ${writableRule()}.`,
      parameters: obj({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content'])
    }
  },
  {
    type: 'function',
    function: {
      name: 'check_project',
      description:
        "Validate the project: canvas.json, its page list, every page and backend script's syntax — then run each page for a few " +
        'seconds (with empty data and nobody signed in) and report uncaught errors. Run it after your edits; fix what it reports.',
      parameters: obj({}, [])
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_todos',
      description:
        'Set your checklist for this change (shown to the person as progress). Send the whole list each time; exactly one item should be "active" while you work.',
      parameters: obj(
        {
          todos: {
            type: 'array',
            items: obj({ label: { type: 'string' }, status: { type: 'string', enum: ['pending', 'active', 'done'] } }, ['label', 'status'])
          }
        },
        ['todos']
      )
    }
  },
  {
    type: 'function',
    function: {
      name: 'finish',
      description: 'Call when the change is complete and check_project reports no problems. summary: one or two sentences on what changed.',
      parameters: obj({ summary: { type: 'string' } }, ['summary'])
    }
  }
]

/** Appended to the project system prompt: replaces its whole-file "Output format" with the tools. */
export const AGENT_SYSTEM_ADDENDUM = `

## How you work in this session — tools, not a reply

IGNORE the "Output format" section above and every instruction to return files between
=== markers. You change the project ONLY through the tools, in small steps:

1. Plan: call update_todos with a short checklist (skip it for a one-line change).
2. Look before you edit: use search to find the right spot, read_file for the lines around
   it. Read what you need, not everything.
3. Edit with edit_file: small, exact old_string → new_string replacements. Never retype a
   whole file to change part of it. Keep everything that already works working.
4. Files: canvas.json is the manifest (section 1). dist/renderer.html is the entry page;
   other pages are dist/<name>.html and must be listed in canvas.json "pages". A project
   may keep a page's script or styles in its own dist/<name>.js or .css (loaded with
   <script src> / <link>): edit those in place like any file. A backend is
   backend/index.js + backend/package.json (Node) or backend/main.py +
   backend/requirements.txt (Python), with "backend" in capabilities. Sign-up fields, when
   the project has user registration and needs any, go in user-fields.json as the JSON
   array described under ===USER_FIELDS===.
5. Run check_project after your edits and fix everything it reports.
6. Call finish with a one- or two-sentence summary. Don't write a long explanation.`

/** Added for a new project, which starts with no files. */
export const AGENT_NEW_PROJECT_ADDENDUM = `

## This is a new project — it starts with no files

Build it up in stages, the way a person would, not in one go:
1. update_todos with the project's parts (the features a person will use), in build order.
2. write_file canvas.json, then a SMALL working dist/renderer.html: the layout, the bridge
   client, loading and saving the data, and the first feature — not the whole app.
3. Then add one part at a time with edit_file, running check_project after each part and
   marking it done in update_todos.
4. Finish with the empty/loading/error states and one coherent design, run check_project,
   and call finish.
Never put the whole app in a single write_file call — keep every write and edit small
enough to finish comfortably within one reply.`

// ---- Tool implementations -----------------------------------------------------------------

function lineCount(text: string): number {
  return text === '' ? 0 : text.split('\n').length
}

/** Longer lines (minified bundles) are cut in read_file output; search shows around a match. */
const LINE_MAX_CHARS = 2000

function numbered(lines: string[], start: number): string {
  return lines
    .map((l, i) => `${start + i}\t${l.length > LINE_MAX_CHARS ? `${l.slice(0, LINE_MAX_CHARS)} …[line cut at ${LINE_MAX_CHARS} of ${l.length} chars — use search to see the rest]` : l}`)
    .join('\n')
}

function lineOf(text: string, index: number): number {
  let n = 1
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

function countOccurrences(text: string, needle: string): number[] {
  const at: number[] = []
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) at.push(i)
  return at
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

/** Classic (non-module) inline scripts of an HTML file, with the line each starts on. */
function inlineScripts(html: string): { code: string; line: number }[] {
  const out: { code: string; line: number }[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attrs = m[1]
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase()
    if (type && !['text/javascript', 'application/javascript'].includes(type)) continue
    const codeStart = m.index + m[0].indexOf('>') + 1
    out.push({ code: m[2], line: lineOf(html, codeStart) })
  }
  return out
}

function syntaxError(code: string, filename: string, lineOffset: number, wrap = false): string | null {
  try {
    new vm.Script(wrap ? `(function (require, module, exports, caspian) {\n${code}\n})` : code, {
      filename,
      lineOffset: wrap ? lineOffset - 2 : lineOffset - 1
    })
    return null
  } catch (err) {
    if (!(err instanceof SyntaxError)) return null
    const where = err.stack?.split('\n')[0] ?? filename
    return `${where}: ${err.message}`
  }
}

/** Syntax errors in the inline scripts of `after` that a change added or edited — a script
 *  whose code is byte-identical to one in `before` isn't re-checked, so an old problem is never
 *  blamed on this change. `line` is the error's line in the HTML file (0 when unknown). */
export function changedScriptSyntaxErrors(before: string, after: string, file: string): { line: number; message: string }[] {
  const old = new Set(inlineScripts(before).map((s) => s.code))
  const out: { line: number; message: string }[] = []
  for (const s of inlineScripts(after)) {
    if (old.has(s.code)) continue
    const err = syntaxError(s.code, file, s.line)
    if (err) out.push({ line: Number(err.match(/^[^\n]*?:(\d+)(?=: )/)?.[1] ?? 0), message: err })
  }
  return out
}

/** Everything check_project reports. Empty = the project is sound. */
export function checkProject(files: ProjectFiles, validateManifest: (json: Record<string, unknown>) => void): string[] {
  const problems: string[] = []
  const rawManifest = files.get('canvas.json')
  let manifest: Record<string, unknown> | null = null
  if (rawManifest === undefined) problems.push('canvas.json is missing.')
  else {
    try {
      const parsed = JSON.parse(rawManifest)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('it must be a JSON object')
      manifest = parsed
      validateManifest(parsed)
    } catch (err) {
      problems.push(`canvas.json: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!files.has('dist/renderer.html')) problems.push('dist/renderer.html is missing.')

  const pages = Array.isArray(manifest?.pages) ? (manifest.pages as { file?: unknown }[]) : []
  const listed = new Set(pages.map((p) => str(p?.file)).filter((f): f is string => !!f))
  for (const file of listed) {
    if (file !== 'renderer.html' && !files.has(`dist/${file}`)) problems.push(`canvas.json lists page "${file}" but dist/${file} doesn't exist.`)
  }
  for (const p of files.keys()) {
    if (!PAGE_PATH.test(p) || p === 'dist/renderer.html') continue
    const file = p.slice('dist/'.length)
    if (!listed.has(file)) problems.push(`${p} isn't listed in canvas.json "pages", so it will be dropped. List it, or remove it from "pages" on purpose.`)
  }

  for (const [p, text] of files) {
    if (p.endsWith('.html') && p.startsWith('dist/')) {
      for (const s of inlineScripts(text)) {
        const err = syntaxError(s.code, p, s.line)
        if (err) problems.push(`Syntax error in a <script> of ${err}`)
      }
    } else if (ASSET_PATH.test(p) && p.endsWith('.js')) {
      // A module (import/export) can't be checked as a classic script; skip those.
      const err = syntaxError(text, p, 1)
      if (err && !/import statement|Unexpected token 'export'|import\.meta/.test(err)) problems.push(`Syntax error in ${err}`)
    } else if (ASSET_PATH.test(p) && p.endsWith('.json') && p !== 'dist/canvas.json') {
      try {
        JSON.parse(text)
      } catch (err) {
        problems.push(`${p}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  const caps = Array.isArray(manifest?.capabilities) ? (manifest.capabilities as unknown[]) : []
  const hasNode = files.has('backend/index.js') || files.has('backend/package.json')
  const hasPython = files.has('backend/main.py') || files.has('backend/requirements.txt')
  if (hasNode && hasPython) problems.push('The backend has both Node (index.js/package.json) and Python (main.py/requirements.txt) files; keep one runtime.')
  if ((hasNode || hasPython) && manifest && !caps.includes('backend')) problems.push('There are backend files but "backend" isn\'t in canvas.json capabilities.')
  if (caps.includes('backend')) {
    if (hasNode && !(files.has('backend/index.js') && files.has('backend/package.json'))) problems.push('A Node backend needs both backend/index.js and backend/package.json.')
    if (hasPython && !files.has('backend/main.py')) problems.push('A Python backend needs backend/main.py (and backend/requirements.txt, which may be empty).')
    if (!hasNode && !hasPython) problems.push('"backend" is in capabilities but there are no backend files.')
  }
  const pkg = files.get('backend/package.json')
  if (pkg !== undefined) {
    try {
      JSON.parse(pkg)
    } catch (err) {
      problems.push(`backend/package.json: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const indexJs = files.get('backend/index.js')
  if (indexJs !== undefined) {
    const err = syntaxError(indexJs, 'backend/index.js', 1, true)
    if (err) problems.push(`Syntax error in ${err}`)
  }
  const userFields = files.get('user-fields.json')
  if (userFields !== undefined) {
    try {
      if (!Array.isArray(JSON.parse(userFields))) throw new Error('it must be a JSON array')
    } catch (err) {
      problems.push(`user-fields.json: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return problems
}

class AgentSession {
  readonly files: ProjectFiles
  private readonly original: ProjectFiles
  private readonly read = new Set<string>()
  todos: AgentTodo[] = []
  lastCheck: string[] | null = null
  finishRefusals = 0
  summary: string | null = null

  constructor(private readonly opts: ProjectAgentOptions) {
    this.files = new Map(opts.files)
    this.original = new Map(opts.files)
  }

  changed(): Set<string> {
    const out = new Set<string>()
    for (const [p, text] of this.files) if (this.original.get(p) !== text) out.add(p)
    return out
  }

  /** Static checks, then (when they pass) the runtime check. */
  async check(): Promise<string[]> {
    const problems = checkProject(this.files, this.opts.validateManifest)
    if (problems.length || !this.opts.runtimeCheck) return problems
    try {
      return await this.opts.runtimeCheck(this.files)
    } catch (err) {
      // The check itself failing isn't the project's fault — don't block on it.
      console.warn('[caspian] runtime check failed:', err)
      return []
    }
  }

  /** Runs one tool call; returns the text the model sees. */
  async run(name: string, args: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'list_files':
        return [...this.files.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([p, t]) => `${p}  (${lineCount(t)} lines${this.opts.readOnly?.has(p) ? ', read-only' : ''})`)
          .join('\n')
      case 'read_file':
        return this.readFile(args)
      case 'search':
        return this.search(args)
      case 'edit_file':
        return this.edit(args)
      case 'write_file':
        return this.write(args)
      case 'check_project': {
        this.lastCheck = await this.check()
        return this.lastCheck.length ? `Problems:\n- ${this.lastCheck.join('\n- ')}` : 'No problems found.'
      }
      case 'update_todos': {
        const list = Array.isArray(args.todos) ? args.todos : []
        this.todos = list
          .map((t) => t as Record<string, unknown>)
          .filter((t) => str(t.label))
          .slice(0, 12)
          .map((t) => ({
            label: String(t.label).slice(0, 80),
            status: t.status === 'done' || t.status === 'active' ? t.status : 'pending'
          }))
        return 'Checklist updated.'
      }
      case 'finish':
        return this.finish(args)
      default:
        return `Error: there is no tool called "${name}".`
    }
  }

  private file(args: Record<string, unknown>): { path: string; text: string } | string {
    const p = str(args.path)?.replace(/^\.?\//, '')
    if (!p) return 'Error: "path" is required.'
    const text = this.files.get(p)
    if (text === undefined) return `Error: ${p} doesn't exist. Call list_files to see the project's files.`
    return { path: p, text }
  }

  private readFile(args: Record<string, unknown>): string {
    const f = this.file(args)
    if (typeof f === 'string') return f
    const lines = f.text.split('\n')
    const offset = Math.max(1, Math.floor(Number(args.offset) || 1))
    const limit = Math.min(READ_MAX_LINES, Math.max(1, Math.floor(Number(args.limit) || READ_MAX_LINES)))
    if (f.text === '') {
      this.read.add(f.path)
      return `${f.path} is empty.`
    }
    if (offset > lines.length) return `Error: ${f.path} has only ${lines.length} lines.`
    let slice = lines.slice(offset - 1, offset - 1 + limit)
    let body = numbered(slice, offset)
    while (body.length > READ_MAX_CHARS && slice.length > 1) {
      slice = slice.slice(0, Math.ceil(slice.length / 2))
      body = numbered(slice, offset)
    }
    this.read.add(f.path)
    const end = offset + slice.length - 1
    const more = end < lines.length ? `\n(lines ${offset}-${end} of ${lines.length} — pass offset ${end + 1} to read on)` : ''
    return body + more
  }

  private search(args: Record<string, unknown>): string {
    const pattern = str(args.pattern)
    if (!pattern) return 'Error: "pattern" is required.'
    const flags = args.ignore_case ? 'i' : ''
    let re: RegExp
    try {
      re = new RegExp(pattern, flags)
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
    }
    const only = str(args.path)?.replace(/^\.?\//, '')
    if (only && !this.files.has(only)) return `Error: ${only} doesn't exist.`
    const hits: string[] = []
    let total = 0
    for (const [p, text] of this.files) {
      if (only && p !== only) continue
      text.split('\n').forEach((line, i) => {
        const m = re.exec(line)
        if (!m) return
        total++
        if (hits.length >= SEARCH_MAX_MATCHES) return
        if (line.length <= 300) hits.push(`${p}:${i + 1}: ${line}`)
        else {
          // A long (minified) line: show the text around the match, exactly as it is.
          const from = Math.max(0, m.index - 150)
          const to = Math.min(line.length, m.index + m[0].length + 150)
          hits.push(`${p}:${i + 1}: ${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`)
        }
      })
    }
    if (total === 0) return 'No matches.'
    return hits.join('\n') + (total > hits.length ? `\n(${total - hits.length} more matches — narrow the pattern or pass path)` : '')
  }

  private edit(args: Record<string, unknown>): string {
    const f = this.file(args)
    if (typeof f === 'string') return f
    if (this.opts.readOnly?.has(f.path)) return `Error: ${f.path} is read-only.`
    if (!this.read.has(f.path)) return `Error: read ${f.path} (read_file) before editing it.`
    const oldString = str(args.old_string)
    const newString = str(args.new_string)
    if (oldString === undefined || newString === undefined) return 'Error: "old_string" and "new_string" are required.'
    if (oldString === '') return 'Error: old_string is empty. Use write_file to create a file.'
    if (oldString === newString) return 'Error: old_string and new_string are the same.'
    const at = countOccurrences(f.text, oldString)
    if (at.length === 0) {
      const loose = oldString.trim() && f.text.includes(oldString.trim())
      return (
        `Error: old_string was not found in ${f.path}.` +
        (loose ? ' It matches once leading/trailing whitespace is ignored — copy the exact indentation.' : '') +
        ' Re-read the lines (read_file) and copy them exactly, without the line-number prefixes.'
      )
    }
    if (at.length > 1 && !args.replace_all) {
      const lines = at.slice(0, 6).map((i) => lineOf(f.text, i))
      return (
        `Error: old_string occurs ${at.length} times in ${f.path} (lines ${lines.join(', ')}${at.length > 6 ? ', …' : ''}). ` +
        'Include more surrounding lines to make it unique, or set replace_all.'
      )
    }
    const next = args.replace_all ? f.text.split(oldString).join(newString) : f.text.replace(oldString, () => newString)
    this.files.set(f.path, next)
    this.lastCheck = null
    const line = lineOf(next, at[0])
    return `Edited ${f.path}${at.length > 1 ? ` (${at.length} places)` : ` at line ${line}`}.`
  }

  private write(args: Record<string, unknown>): string {
    const p = str(args.path)?.replace(/^\.?\//, '')
    const content = str(args.content)
    if (!p || content === undefined) return 'Error: "path" and "content" are required.'
    if (this.opts.readOnly?.has(p)) return `Error: ${p} is read-only.`
    if (!isWritable(p)) return `Error: ${p} isn't a file you can write. Writable: ${writableRule()}.`
    const exists = this.files.has(p)
    if (exists && !this.read.has(p)) return `Error: ${p} already exists — read it first, and prefer edit_file for changes.`
    this.files.set(p, content)
    this.read.add(p)
    this.lastCheck = null
    return `${exists ? 'Replaced' : 'Created'} ${p} (${lineCount(content)} lines).`
  }

  private async finish(args: Record<string, unknown>): Promise<string> {
    const problems = this.lastCheck ?? (await this.check())
    this.lastCheck = problems
    if (problems.length && this.finishRefusals < MAX_FINISH_REFUSALS) {
      this.finishRefusals++
      return `Not finished — check_project reports:\n- ${problems.join('\n- ')}\nFix these, then call finish again.`
    }
    this.summary = str(args.summary)?.trim() || 'Change applied.'
    return 'Done.'
  }
}

// ---- The loop -----------------------------------------------------------------------------

function messageChars(m: AgentMessage): number {
  let n = typeof m.content === 'string' ? m.content.length : 0
  if (m.role === 'user' && Array.isArray(m.content)) for (const part of m.content) n += part.type === 'text' ? part.text.length : 4000
  if (m.role === 'assistant') for (const c of m.tool_calls ?? []) n += c.function.arguments.length
  return n
}

/** Frees room when the conversation outgrows COMPACT_AT of the context window: clears old
 *  tool output first, then the bodies of old write/edit calls. Recent turns stay intact. */
export function compact(messages: AgentMessage[], contextWindowTokens: number): void {
  const limit = contextWindowTokens * CHARS_PER_TOKEN * COMPACT_AT
  const total = (): number => messages.reduce((a, m) => a + messageChars(m), 0)
  if (total() <= limit) return
  const cutoff = messages.length - KEEP_RECENT
  for (let i = 2; i < cutoff && total() > limit; i++) {
    const m = messages[i]
    if (m.role === 'tool' && m.content.length > 400) messages[i] = { ...m, content: CLEARED }
  }
  for (let i = 2; i < cutoff && total() > limit; i++) {
    const m = messages[i]
    if (m.role !== 'assistant' || !m.tool_calls) continue
    messages[i] = {
      ...m,
      tool_calls: m.tool_calls.map((c) => {
        if (c.function.arguments.length <= 1500) return c
        let p = ''
        try {
          p = String(JSON.parse(c.function.arguments).path ?? '')
        } catch {
          /* keep it anonymous */
        }
        return { ...c, function: { ...c.function, arguments: JSON.stringify({ path: p, note: '(content omitted to save space)' }) } }
      })
    }
  }
}

function parseArgs(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

function activityOf(name: string, args: Record<string, unknown> | null): string {
  const p = args && typeof args.path === 'string' ? ` ${args.path}` : ''
  switch (name) {
    case 'read_file':
      return `Reading${p}`
    case 'search':
      return 'Searching'
    case 'edit_file':
      return `Editing${p}`
    case 'write_file':
      return `Writing${p}`
    case 'check_project':
      return 'Checking the project'
    default:
      return ''
  }
}

export async function runProjectAgent(opts: ProjectAgentOptions): Promise<ProjectAgentResult> {
  const session = new AgentSession(opts)
  const maxTurns = opts.maxTurns ?? MAX_TURNS
  const task: AgentUserContent = opts.images?.length
    ? [
        ...opts.images.map((img) => ({ type: 'image_url' as const, image_url: { url: `data:${img.mediaType};base64,${img.data}` } })),
        { type: 'text' as const, text: opts.task }
      ]
    : opts.task
  const messages: AgentMessage[] = [
    { role: 'system', content: opts.system },
    { role: 'user', content: task }
  ]
  let usedTools = false
  let nudges = 0
  let turn = 0
  const report = (extra: { chars?: number; activity?: string } = {}): void =>
    opts.onProgress?.({ turn, todos: session.todos, ...extra })

  for (; turn < maxTurns && session.summary === null; turn++) {
    compact(messages, opts.contextWindowTokens)
    report()
    const reply = await opts.runTurn(messages, AGENT_TOOLS, opts.maxTokensPerTurn, (chars) => report({ chars }))

    if (reply.toolCalls.length === 0) {
      if (!usedTools) throw new AgentToolsUnsupported()
      messages.push({ role: 'assistant', content: reply.text || '(no reply)' })
      if (nudges++ >= MAX_NUDGES) break
      messages.push({
        role: 'user',
        content: reply.truncated
          ? 'Your reply was cut off. Make smaller edits with edit_file, then call finish.'
          : 'Continue with the tools. When the change is complete and check_project passes, call finish.'
      })
      continue
    }
    usedTools = true

    // Arguments that didn't parse (a cut-off reply) are replayed as {} so the history stays valid.
    const parsed = reply.toolCalls.map((c) => ({ call: c, args: parseArgs(c.arguments) }))
    messages.push({
      role: 'assistant',
      content: reply.text || null,
      tool_calls: parsed.map(({ call, args }) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: args ? call.arguments : '{}' }
      }))
    })
    for (const { call, args } of parsed) {
      let result: string
      if (!args) {
        result = reply.truncated
          ? 'Error: your reply was cut off before this call was complete. Split the work into smaller edit_file calls.'
          : 'Error: the arguments were not valid JSON.'
      } else if (session.summary !== null) {
        result = 'Ignored: you already called finish.'
      } else {
        report({ activity: activityOf(call.name, args) })
        result = await session.run(call.name, args)
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: result })
    }
  }

  const changed = session.changed()
  if (session.summary === null && changed.size === 0) {
    throw new Error('The model stopped without changing anything. Try again, or describe the change differently.')
  }
  return {
    files: session.files,
    changed,
    summary: session.summary ?? 'Stopped before finishing — review what changed.',
    turns: turn,
    unresolved: checkProject(session.files, opts.validateManifest)
  }
}

// ---- Pre-flight estimate --------------------------------------------------------------------

export interface AgentRunEstimate {
  inputTokens: number
  outputTokens: number
  /** Model calls. */
  turns: number
}

/** Rough size of the tool definitions sent with every turn. */
export const AGENT_TOOLS_TOKENS = Math.ceil(JSON.stringify(AGENT_TOOLS).length / CHARS_PER_TOKEN)

/**
 * What an agent run will roughly cost, with no model call. Every turn resends the fixed
 * prefix (system prompt, tools, task) plus the conversation so far, which grows by what the
 * model reads and writes — until compaction caps it (COMPACT_AT of the context window).
 * - `readTokens`: how much of the project the model will read.
 * - `outputTokens`: what it will write (edits for a change; the whole app for a build).
 * Before any provider prompt caching, which usually makes the repeated prefix much cheaper.
 */
export function estimateAgentRun(o: {
  kind: 'build' | 'change'
  fixedInputTokens: number
  readTokens: number
  outputTokens: number
  contextWindowTokens: number
}): AgentRunEstimate {
  // Plan, look around, edit in pieces, check, finish.
  const turns = o.kind === 'build' ? 8 + Math.ceil(o.outputTokens / 2500) : 5 + Math.ceil(o.outputTokens / 1500)
  const perTurnOverhead = 150 // tool results, checks, the model's own short notes
  const growth = (o.readTokens + o.outputTokens) / turns + perTurnOverhead
  const cap = o.contextWindowTokens * COMPACT_AT
  let input = 0
  let history = 0
  for (let t = 0; t < turns; t++) {
    input += o.fixedInputTokens + Math.min(history, cap)
    history += growth
  }
  return { inputTokens: Math.round(input), outputTokens: Math.round(o.outputTokens + turns * 80), turns }
}
