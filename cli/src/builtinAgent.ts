import { execFile, execFileSync } from 'child_process'
import type { Bill } from './hostedEstimate.js'
import { existsSync, promises as fs } from 'fs'
import path from 'path'
import { modelEnabled, readModelAccess, TURNED_OFF_HINT } from './modelAccess.js'
import { extractTextToolCalls, isDownloaded, isOpenSourceUsable, ollamaChat, ollamaModel, type OllamaMessage } from './ollama.js'
import { NO_KEY_MESSAGE, OPENROUTER_API, OPENROUTER_LABEL, openrouterKey, withoutOpenRouterKey } from './openrouter.js'
import { PRO_DEFAULT_MODEL, proTextModels } from './proModels.js'
import { OPEN_SOURCE_MODELS } from './openSourceCatalog.js'

/**
 * Caspian's own coding agent, for models that come without a coding tool of their own: Caspian
 * OpenRouter models on your own key (the desktop app's
 * models) and the open-source models downloaded through Ollama (ollama.ts). The installed tools
 * (Claude Code, Codex, …) keep running everything else.
 *
 * It works the way those tools do: the model gets tools over the repository — list, read (line
 * ranges), search, exact-match edit, write, and run a command when shell is allowed — and loops,
 * each result going back to it, until it answers without a tool call or calls `finish`. Paths
 * stay inside the working folder, and `.git` is off limits.
 */

export type Engine = { kind: 'caspian-pro' | 'open-source'; model: string }

export const ENGINE_LABEL: Record<Engine['kind'], string> = { 'caspian-pro': OPENROUTER_LABEL, 'open-source': 'Open source' }

export function engineModelLabel(e: Engine): string {
  return e.kind === 'caspian-pro'
    ? (proTextModels(readModelAccess()).find((m) => m.id === e.model)?.label ?? e.model)
    : (OPEN_SOURCE_MODELS.find((m) => m.id === e.model)?.label ?? e.model)
}

export const engineText = (e: Engine): string => `${ENGINE_LABEL[e.kind]} · ${engineModelLabel(e)}`

/** `/use pro`, `--agent open-source`, … → the engine kind. */
export function parseEngine(word: string): Engine['kind'] | null {
  const w = word.trim().toLowerCase()
  if (['openrouter', 'pro', 'caspian-pro', 'caspian'].includes(w)) return 'caspian-pro'
  if (['open-source', 'opensource', 'oss', 'ollama', 'local'].includes(w)) return 'open-source'
  return null
}

/** The model an engine runs when none is named: Pro's default (or the first one still on), the
 *  first downloaded open-source model that's on. Null: nothing usable. */
export function defaultEngineModel(kind: Engine['kind']): string | null {
  if (kind === 'caspian-pro') {
    if (modelEnabled('caspian-pro', PRO_DEFAULT_MODEL)) return PRO_DEFAULT_MODEL
    return proTextModels(readModelAccess()).find((m) => modelEnabled('caspian-pro', m.id))?.id ?? null
  }
  return OPEN_SOURCE_MODELS.find((m) => isOpenSourceUsable(m.id))?.id ?? null
}

/** Why `e` can't run right now, or null when it can. */
export async function engineProblem(e: Engine): Promise<string | null> {
  if (e.kind === 'caspian-pro') {
    if (!proTextModels(readModelAccess()).some((m) => m.id === e.model)) return `Unknown OpenRouter model "${e.model}". caspian models lists them.`
    if (!modelEnabled('caspian-pro', e.model)) return `${engineModelLabel(e)} is turned off. ${TURNED_OFF_HINT}`
    if (!openrouterKey()) return NO_KEY_MESSAGE
    return null
  }
  if (!ollamaModel(e.model)) return `Unknown open-source model "${e.model}". caspian models lists them.`
  if (!isDownloaded(e.model)) return `${engineModelLabel(e)} isn’t on this computer yet: caspian models setup ${e.model}`
  if (!isOpenSourceUsable(e.model)) return `${engineModelLabel(e)} is turned off (or its setup didn’t finish). ${TURNED_OFF_HINT}`
  return null
}

// ---- One model turn ---------------------------------------------------------------------------

interface ToolCall {
  id: string
  name: string
  arguments: string
}

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface ToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

interface Turn {
  text: string
  toolCalls: ToolCall[]
  truncated: boolean
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number }
}

const MAX_OUTPUT_TOKENS = 8000

/** OpenRouter: OpenAI's chat-completions wire format, streamed, on your own key. */
async function proTurn(model: string, messages: ChatMessage[], tools: ToolDef[], onDelta: (d: string) => void, signal?: AbortSignal, bill?: Bill): Promise<Turn> {
  const key = openrouterKey()
  if (!key) throw new Error(NO_KEY_MESSAGE)
  // Open until OpenRouter reports what this call cost.
  if (bill) bill.open++
  const res = await fetch(`${OPENROUTER_API}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', stream: true, stream_options: { include_usage: true }, max_tokens: MAX_OUTPUT_TOKENS }),
    signal
  })
  // Turned down with an error status: nothing is billed for it.
  if (bill && !res.ok) bill.open--
  if (res.status === 401) throw new Error('OpenRouter rejected your key. Check it with caspian settings.')
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null
    const msg = typeof body?.error === 'string' ? body.error : body?.error?.message
    if (!msg && res.status >= 500) throw new Error(`OpenRouter isn’t available right now (it answered ${res.status}). Try again in a moment, or use another model (/use).`)
    throw new Error(`OpenRouter: ${msg || `the server answered ${res.status}`}.`)
  }
  let text = ''
  let finish: string | null = null
  let usage: Turn['usage']
  const calls: { id: string; name: string; arguments: string }[] = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      let chunk: {
        choices?: { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
        error?: { message?: string }
      }
      try {
        chunk = JSON.parse(data)
      } catch {
        continue
      }
      if (chunk.error) throw new Error(`OpenRouter: ${chunk.error.message ?? 'the model failed'}.`)
      if (chunk.usage) {
        const { prompt_tokens, completion_tokens, cost } = chunk.usage
        usage = { inputTokens: prompt_tokens ?? 0, outputTokens: completion_tokens ?? 0, ...(typeof cost === 'number' ? { costUsd: cost } : {}) }
        if (bill && typeof cost === 'number') {
          bill.open--
          bill.reported++
          bill.usd += cost
        }
      }
      const choice = chunk.choices?.[0]
      if (!choice) continue
      if (choice.finish_reason) finish = choice.finish_reason
      const delta = choice.delta
      if (delta?.content) {
        text += delta.content
        onDelta(delta.content)
      }
      for (const tc of delta?.tool_calls ?? []) {
        const slot = (calls[tc.index] ??= { id: '', name: '', arguments: '' })
        if (tc.id) slot.id = tc.id
        if (tc.function?.name) slot.name += tc.function.name
        if (tc.function?.arguments) slot.arguments += tc.function.arguments
      }
    }
  }
  return {
    text,
    toolCalls: calls.filter((c) => c?.name).map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, arguments: c.arguments || '{}' })),
    truncated: finish === 'length',
    usage
  }
}

let callCounter = 0
/** Open source: Ollama's own chat API (it takes the context size; its OpenAI-style one doesn't). */
async function ossTurn(model: string, messages: ChatMessage[], tools: ToolDef[], onDelta: (d: string) => void, signal?: AbortSignal): Promise<Turn> {
  const converted: OllamaMessage[] = messages.map((m): OllamaMessage => {
    if (m.role === 'assistant')
      return {
        role: 'assistant',
        content: m.content ?? '',
        ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((c) => ({ function: { name: c.function.name, arguments: parseArgs(c.function.arguments) } })) } : {})
      }
    if (m.role === 'tool') return { role: 'tool', content: m.content }
    return { role: m.role, content: m.content }
  })
  // Output that starts like a tool call ({ … <tool_call> ```) is held back until we know whether it is one.
  let started = false
  let hold = false
  let held = ''
  const stream = (d: string): void => {
    if (!started) {
      if (!d.trim()) return onDelta(d)
      started = true
      hold = /^\s*[{[<`]/.test(d)
    }
    if (hold) held += d
    else onDelta(d)
  }
  const reply = await ollamaChat(model, converted, { tools, maxTokens: MAX_OUTPUT_TOKENS, onDelta: stream, signal })
  let text = reply.text
  let calls = reply.toolCalls
  if (!calls.length) {
    const found = extractTextToolCalls(reply.text, tools.map((t) => t.function.name))
    if (found.calls.length) {
      calls = found.calls
      text = found.rest
      held = ''
    }
  }
  if (held) onDelta(held) // it wasn't a tool call after all
  return {
    text,
    toolCalls: calls.map((c) => ({ id: `call_${++callCounter}`, name: c.name, arguments: JSON.stringify(c.arguments) })),
    truncated: reply.truncated,
    usage: reply.usage && { inputTokens: reply.usage.promptTokens, outputTokens: reply.usage.completionTokens }
  }
}

function parseArgs(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

// ---- Tools over the repository ----------------------------------------------------------------

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '.cache'])
const MAX_LIST = 500
const MAX_READ_LINES = 600
const MAX_RESULT_CHARS = 24_000
const MAX_SEARCH_HITS = 80
const MAX_FILE_BYTES = 1_000_000
const COMMAND_TIMEOUT_MS = 120_000

const clip = (s: string, max = MAX_RESULT_CHARS): string => (s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters cut)` : s)

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

const str = (description: string): Record<string, unknown> => ({ type: 'string', description })
const int = (description: string): Record<string, unknown> => ({ type: 'integer', description })

function toolsFor(mode: 'ask' | 'edit', allowShell: boolean): ToolDef[] {
  const out = [
    tool('list_files', 'List the files in the repository, or under one folder of it.', { path: str('Folder, relative to the repository root. Omit for all.') }, []),
    tool('read_file', `Read a file, with line numbers. Up to ${MAX_READ_LINES} lines at a time.`, { path: str('File path, relative to the repository root.'), offset: int('First line, 1-based.'), limit: int('How many lines.') }, ['path']),
    tool('search', 'Search file contents with a regular expression. Returns path:line: text for each match.', { pattern: str('JavaScript regular expression.'), path: str('Folder to search in. Omit for all.') }, ['pattern'])
  ]
  if (mode === 'edit') {
    out.push(
      tool('edit_file', 'Replace old_string with new_string in a file you have read. old_string must appear exactly once — include enough surrounding lines to make it unique.', { path: str('File path.'), old_string: str('Exact text to replace.'), new_string: str('Its replacement.') }, ['path', 'old_string', 'new_string']),
      tool('write_file', 'Create a file, or replace a whole file, with this content.', { path: str('File path.'), content: str('The complete file content.') }, ['path', 'content'])
    )
    if (allowShell) out.push(tool('run_command', 'Run a shell command in the repository root (tests, builds, git status…). Output is cut to its last part.', { command: str('The command.') }, ['command']))
  }
  out.push(tool('finish', 'Call when the work is done, with a short summary for the user of what you did.', { summary: str('What you did, in a few sentences.') }, ['summary']))
  return out
}

class Workspace {
  readonly read = new Set<string>()
  readonly edited = new Set<string>()
  constructor(readonly root: string) {}

  /** A path inside the repository, never inside .git — else throws. Returns [absolute, relative]. */
  resolve(p: unknown): [string, string] {
    if (typeof p !== 'string' || !p.trim()) throw new Error('A path is needed.')
    const abs = path.resolve(this.root, p.trim())
    const rel = path.relative(this.root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`"${p}" is outside the repository.`)
    if (rel.split(path.sep)[0] === '.git') throw new Error('.git is off limits.')
    return [abs, rel.split(path.sep).join('/')]
  }

  async files(under = ''): Promise<string[]> {
    let all: string[]
    try {
      all = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: this.root, encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/)
        .filter(Boolean)
    } catch {
      all = []
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 8 || all.length > 20_000) return
        for (const e of await fs.readdir(path.join(this.root, dir), { withFileTypes: true }).catch(() => [])) {
          if (SKIP_DIRS.has(e.name)) continue
          const rel = dir ? `${dir}/${e.name}` : e.name
          if (e.isDirectory()) await walk(rel, depth + 1)
          else if (e.isFile()) all.push(rel)
        }
      }
      await walk('', 0)
    }
    const prefix = under ? `${under.replace(/\/+$/, '')}/` : ''
    return prefix ? all.filter((f) => f.startsWith(prefix)) : all
  }
}

async function runTool(ws: Workspace, call: ToolCall, mode: 'ask' | 'edit', allowShell: boolean, signal?: AbortSignal): Promise<{ result: string; detail: string }> {
  const a = parseArgs(call.arguments)
  switch (call.name) {
    case 'list_files': {
      const under = typeof a.path === 'string' && a.path.trim() ? ws.resolve(a.path)[1] : ''
      const files = await ws.files(under)
      const shown = files.slice(0, MAX_LIST)
      return { detail: under || '.', result: shown.join('\n') + (files.length > shown.length ? `\n… ${files.length - shown.length} more — list a folder to see them.` : '') || '(no files)' }
    }
    case 'read_file': {
      const [abs, rel] = ws.resolve(a.path)
      const stat = await fs.stat(abs).catch(() => null)
      if (!stat?.isFile()) throw new Error(`No file "${rel}".`)
      if (stat.size > MAX_FILE_BYTES * 4) throw new Error(`"${rel}" is too large to read.`)
      const lines = (await fs.readFile(abs, 'utf-8')).split(/\r?\n/)
      const from = Math.max(1, Number(a.offset) || 1)
      const count = Math.min(MAX_READ_LINES, Math.max(1, Number(a.limit) || MAX_READ_LINES))
      const slice = lines.slice(from - 1, from - 1 + count)
      ws.read.add(rel)
      const more = from - 1 + count < lines.length ? `\n… ${lines.length - (from - 1 + count)} more lines (read with offset ${from + count}).` : ''
      return { detail: rel, result: clip(slice.map((l, i) => `${from + i}\t${l}`).join('\n') + more) }
    }
    case 'search': {
      let re: RegExp
      try {
        re = new RegExp(String(a.pattern ?? ''))
      } catch {
        throw new Error(`Not a valid regular expression: ${String(a.pattern)}`)
      }
      const under = typeof a.path === 'string' && a.path.trim() ? ws.resolve(a.path)[1] : ''
      const hits: string[] = []
      for (const rel of (await ws.files(under)).slice(0, 5000)) {
        if (hits.length >= MAX_SEARCH_HITS) break
        const abs = path.join(ws.root, rel)
        const stat = await fs.stat(abs).catch(() => null)
        if (!stat || stat.size > MAX_FILE_BYTES) continue
        const text = await fs.readFile(abs, 'utf-8').catch(() => '')
        if (text.includes('\u0000')) continue
        text.split(/\r?\n/).forEach((line, i) => {
          if (hits.length < MAX_SEARCH_HITS && re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 200)}`)
        })
      }
      return { detail: String(a.pattern), result: hits.length ? hits.join('\n') + (hits.length >= MAX_SEARCH_HITS ? '\n… more matches — narrow the search.' : '') : 'No matches.' }
    }
    case 'edit_file': {
      if (mode !== 'edit') throw new Error('This request is read-only.')
      const [abs, rel] = ws.resolve(a.path)
      if (!ws.read.has(rel)) throw new Error(`Read "${rel}" before editing it.`)
      const oldStr = String(a.old_string ?? '')
      const newStr = String(a.new_string ?? '')
      if (!oldStr) throw new Error('old_string is empty — use write_file to create a file.')
      const text = await fs.readFile(abs, 'utf-8')
      const count = text.split(oldStr).length - 1
      if (count === 0) throw new Error(`old_string isn't in "${rel}". Read it again and copy the text exactly.`)
      if (count > 1) throw new Error(`old_string appears ${count} times in "${rel}". Include more surrounding lines so it's unique.`)
      await fs.writeFile(abs, text.replace(oldStr, () => newStr), 'utf-8')
      ws.edited.add(rel)
      return { detail: rel, result: `Edited ${rel}.` }
    }
    case 'write_file': {
      if (mode !== 'edit') throw new Error('This request is read-only.')
      const [abs, rel] = ws.resolve(a.path)
      const existed = existsSync(abs)
      await fs.mkdir(path.dirname(abs), { recursive: true })
      await fs.writeFile(abs, String(a.content ?? ''), 'utf-8')
      ws.edited.add(rel)
      ws.read.add(rel)
      return { detail: rel, result: `${existed ? 'Replaced' : 'Created'} ${rel}.` }
    }
    case 'run_command': {
      if (mode !== 'edit' || !allowShell) throw new Error('Running commands isn’t allowed in this session (/shell to allow it).')
      const command = String(a.command ?? '').trim()
      if (!command) throw new Error('No command given.')
      const out = await new Promise<string>((resolve) => {
        execFile(
          process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : '/bin/sh',
          process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command],
          { cwd: ws.root, env: withoutOpenRouterKey(process.env), timeout: COMMAND_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, signal },
          (err, stdout, stderr) => {
            const code = err ? ((err as { code?: number | string }).code ?? 1) : 0
            const all = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
            resolve(`exit code ${code}\n${all.length > 8000 ? `… ${all.slice(-8000)}` : all}`)
          }
        )
      })
      return { detail: command.slice(0, 80), result: out }
    }
    default:
      throw new Error(`No tool "${call.name}".`)
  }
}

// ---- The loop ---------------------------------------------------------------------------------

const MAX_TURNS = 40

export interface BuiltinRunRequest {
  engine: Engine
  prompt: string
  cwd: string
  mode: 'ask' | 'edit'
  allowShell: boolean
  signal?: AbortSignal
  /** Filled in as OpenRouter reports costs, so a stopped or failed run can still say them. */
  bill?: Bill
  onText: (text: string) => void
  onTool: (name: string, detail: string) => void
}

export interface BuiltinRunResult {
  text: string
  edited: string[]
  /** `costUsd` is what OpenRouter says it charged; absent when any step didn't report it. */
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number }
  turns: number
}

const SYSTEM = (cwd: string, mode: 'ask' | 'edit', shell: boolean): string =>
  [
    `You are Caspian's coding agent, working in the repository at ${cwd}.`,
    mode === 'edit'
      ? 'Make the change the user asks for. Look before you edit: list and search to find the right files, read them, then change them with edit_file (small, exact replacements) or write_file (new files, or a whole rewrite of a small file).'
      : 'Answer the user’s question about this repository. You can look at files but not change them.',
    shell ? 'You may run commands (tests, builds) with run_command to check your work.' : 'You cannot run commands.',
    'Keep changes minimal and in the style of the surrounding code. Don’t invent files or APIs — check they exist.',
    'When you are done, call finish with a short summary of what you did (or your answer). If a tool returns an error, fix the call and try again.'
  ].join('\n')

/** Sums a run's steps. A total cost is only kept while every step has reported one. */
export function addUsage(total: BuiltinRunResult['usage'], step: NonNullable<BuiltinRunResult['usage']>): NonNullable<BuiltinRunResult['usage']> {
  const costUsd = step.costUsd !== undefined && (!total || total.costUsd !== undefined) ? (total?.costUsd ?? 0) + step.costUsd : undefined
  return {
    inputTokens: (total?.inputTokens ?? 0) + step.inputTokens,
    outputTokens: (total?.outputTokens ?? 0) + step.outputTokens,
    ...(costUsd !== undefined ? { costUsd } : {})
  }
}

/** The size of what every step sends besides the request itself: system prompt and tools. */
export function fixedPromptChars(cwd: string, mode: 'ask' | 'edit', allowShell: boolean): number {
  return SYSTEM(cwd, mode, mode === 'edit' && allowShell).length + JSON.stringify(toolsFor(mode, allowShell)).length
}

export async function runBuiltinAgent(req: BuiltinRunRequest): Promise<BuiltinRunResult> {
  const problem = await engineProblem(req.engine)
  if (problem) throw new Error(problem)
  const ws = new Workspace(req.cwd)
  const tools = toolsFor(req.mode, req.allowShell)
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM(req.cwd, req.mode, req.mode === 'edit' && req.allowShell) },
    { role: 'user', content: req.prompt }
  ]
  const turn = req.engine.kind === 'caspian-pro' ? proTurn : ossTurn
  let usage: BuiltinRunResult['usage']
  let finalText = ''
  for (let i = 1; i <= MAX_TURNS; i++) {
    if (req.signal?.aborted) throw new Error('Stopped.')
    const reply = await turn(req.engine.model, messages, tools, req.onText, req.signal, req.bill)
    if (reply.usage) usage = addUsage(usage, reply.usage)
    else if (usage) delete usage.costUsd
    if (reply.text.trim()) finalText = reply.text.trim()
    if (!reply.toolCalls.length) {
      if (reply.truncated) throw new Error('The model’s reply was cut off at its length limit. Try a smaller request.')
      return { text: finalText, edited: [...ws.edited], usage, turns: i }
    }
    messages.push({
      role: 'assistant',
      content: reply.text || null,
      tool_calls: reply.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
    })
    for (const call of reply.toolCalls) {
      if (call.name === 'finish') {
        const summary = String(parseArgs(call.arguments).summary ?? '').trim()
        if (summary) {
          req.onText(`${finalText ? '\n' : ''}${summary}\n`)
          finalText = summary
        }
        return { text: finalText, edited: [...ws.edited], usage, turns: i }
      }
      let content: string
      try {
        const { result, detail } = await runTool(ws, call, req.mode, req.allowShell, req.signal)
        req.onTool(call.name, detail)
        content = result
      } catch (err) {
        content = `Error: ${err instanceof Error ? err.message : String(err)}`
        req.onTool(call.name, content.slice(0, 120))
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content })
    }
  }
  throw new Error(`Stopped after ${MAX_TURNS} steps without finishing. What’s changed so far is kept.`)
}
