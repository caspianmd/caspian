import { spawn, type ChildProcess } from 'child_process'
import { withoutOpenRouterKey } from '../../../cli/src/openrouter.js'
import { existsSync, promises as fs, readdirSync } from 'fs'
import os from 'os'
import path from 'path'
import { CASPIAN_PRO, LOCAL_AGENTS, LOCAL_AGENT_MODELS, type AiModelCatalog, type LocalAgentId, type LocalAgentModel, type LocalAgentStatus } from '../../../shared/ipc'
import { enabledModels, readModelAccess, toolEnabled } from '../../../cli/src/modelAccess.js'
import { proImageModels, proTextModels, proVideoModels } from '../../../cli/src/proModels.js'
import { claudeLimits, codexSessionFile, codexSessionLimits, recordLimits, recordTokens } from './planLimits'

/**
 * AI on your own tools: runs a model call through an AI coding CLI the person already has
 * installed and logged in to — Claude Code, OpenAI's Codex CLI, Gemini CLI, Cursor CLI, Devin
 * CLI or Grok (xAI's Grok Build CLI) — on
 * that tool's own login and plan. `designCanvas.ts`'s `runModel` routes here when
 * `resolveModelConfig` picked a local tool (one chosen with the tags above Copilot's message box).
 *
 * Every call is one self-contained prompt in, one reply out — the same contract as a Caspian
 * Pro call. The tool is kept from acting on its own: it runs in an empty temp folder, with its
 * tools off (Claude Code) or denied by its own permission settings (Codex, Gemini, Cursor, Devin,
 * Grok), so it
 * only ever sees the text we pipe in. Prompts go over stdin, never the command line, which on
 * Windows is capped at 32K characters — a canvas's system prompt alone is bigger.
 */

const IS_WIN = process.platform === 'win32'
/** A whole-canvas build can legitimately take many minutes on a CLI; this only catches a hang. */
const CALL_TIMEOUT_MS = 20 * 60 * 1000
const QUERY_TIMEOUT_MS = 5000

/** The names each tool installs its command as, most specific first. */
const COMMANDS: Record<LocalAgentId, string[]> = {
  'claude-code': ['claude'],
  codex: ['codex'],
  gemini: ['gemini'],
  cursor: ['cursor-agent', 'agent'],
  devin: ['devin'],
  grok: ['grok']
}

/** Grok's installer puts its own `agent` command next to `grok` (~/.grok/bin) — never Cursor's. */
const isGrokBin = (dir: string): boolean => path.basename(path.dirname(path.resolve(dir))).toLowerCase() === '.grok'

const labelOf = (id: LocalAgentId): string => LOCAL_AGENTS.find((a) => a.id === id)?.label ?? id
const loginHintOf = (id: LocalAgentId): string => LOCAL_AGENTS.find((a) => a.id === id)?.loginHint ?? ''

/** Where these CLIs install, on top of PATH — an app started from the Dock/Start menu often
 *  gets a much shorter PATH than a terminal does (on macOS, just the system dirs), so the
 *  usual per-user install locations are searched too, and the child gets them on its PATH
 *  (npm-installed CLIs are Node scripts that need `node` found the same way). */
function searchDirs(): string[] {
  const home = os.homedir()
  const extra: (string | undefined)[] = [path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.grok', 'bin')]
  if (IS_WIN) {
    const appData = process.env.APPDATA
    const localAppData = process.env.LOCALAPPDATA
    extra.push(appData && path.join(appData, 'npm'), localAppData && path.join(localAppData, 'cursor-agent'))
  } else {
    extra.push('/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.cursor', 'bin'))
    // nvm keeps each Node version's global installs in its own bin folder.
    const nvm = path.join(home, '.nvm', 'versions', 'node')
    try {
      for (const v of readdirSync(nvm)) extra.push(path.join(nvm, v, 'bin'))
    } catch {
      /* no nvm */
    }
  }
  const fromPath = (process.env.PATH ?? '').split(path.delimiter)
  return [...new Set([...fromPath, ...extra].filter((d): d is string => !!d))]
}

/** Windows: the real executable or npm's .cmd shim — never the extensionless sh script npm
 *  also writes, which Windows can't run. */
const EXTENSIONS = IS_WIN ? ['.exe', '.cmd', '.bat'] : ['']

function findExecutable(id: LocalAgentId): string | null {
  const dirs = searchDirs()
  for (const name of COMMANDS[id]) {
    for (const dir of dirs) {
      if (id === 'cursor' && isGrokBin(dir)) continue
      for (const ext of EXTENSIONS) {
        const candidate = path.join(dir, name + ext)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return null
}

function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return withoutOpenRouterKey({ ...process.env, PATH: searchDirs().join(path.delimiter), ...extra })
}

/** cmd.exe quoting for one argument: wrap in quotes, double any embedded quote. */
function cmdQuote(arg: string): string {
  return `"${arg.replace(/"/g, '""')}"`
}

/** Starts `file` with `args`. A Windows .cmd/.bat (npm's shims) can't be spawned directly,
 *  so it goes through cmd.exe with every argument quoted — our arguments are fixed flags and
 *  temp-file paths, never prompt text, so there's nothing for cmd to misread. */
function start(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  if (IS_WIN && /\.(cmd|bat)$/i.test(file)) {
    const line = [file, ...args].map(cmdQuote).join(' ')
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: true
    })
  }
  return spawn(file, args, { cwd, env, windowsHide: true })
}

/** Stops a call and everything it started (a .cmd shim's Node child, a CLI's own workers). */
function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  // Not waited for: a synchronous call here would freeze every window until it finished.
  if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => undefined)
  else child.kill('SIGTERM')
}

/** Runs a quick informational command (a model listing) and returns its stdout,
 *  or undefined when it fails to start or doesn't finish in time. */
function quickOutput(file: string, args: string[]): Promise<string | undefined> {
  return new Promise<string | undefined>((resolve) => {
    let out = ''
    let child: ChildProcess
    try {
      child = start(file, args, os.tmpdir(), childEnv())
    } catch {
      resolve(undefined)
      return
    }
    const timer = setTimeout(() => {
      killTree(child)
      resolve(undefined)
    }, QUERY_TIMEOUT_MS)
    child.stdout?.on('data', (d) => (out += d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

/** Cursor's model list comes from the account (a network call), so it is never waited for: the
 *  last answer (or the built-in list) is shown at once and a newer one fetched behind it. Kept
 *  for the session, per executable. */
const CURSOR_MODELS_TTL_MS = 10 * 60 * 1000
let cursorModelsCache: { file: string; at: number; models: LocalAgentModel[] } | null = null
let listingCursorModels = false
let toolsChanged: (() => void) | null = null

/** Told when a background check finds something the lists on screen don't show yet. */
export function onLocalAgentsChanged(listener: () => void): void {
  toolsChanged = listener
}

/** `cursor-agent --list-models` prints one `<id> - <Display Name>` line per model, sometimes
 *  with a marker like "(current)" or "(default)" after the name. */
function parseCursorModels(out: string): LocalAgentModel[] {
  const models: LocalAgentModel[] = []
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*([\w.:/[\]-]+)\s+-\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const label = m[2].replace(/\s*\((current|default)\)\s*/gi, ' ').trim()
    if (!models.some((x) => x.id === m[1])) models.push({ id: m[1], label: label || m[1] })
  }
  return models
}

function refreshCursorModels(file: string): void {
  if (listingCursorModels || (cursorModelsCache?.file === file && Date.now() - cursorModelsCache.at < CURSOR_MODELS_TTL_MS)) return
  listingCursorModels = true
  void quickOutput(file, ['--list-models'])
    .then((out) => {
      const listed = parseCursorModels(out ?? '')
      // A failed listing (offline, logged out) isn't cached, so the next look tries again.
      if (!listed.length) return
      const before = JSON.stringify(cursorModelsCache?.models ?? LOCAL_AGENT_MODELS.cursor)
      cursorModelsCache = { file, at: Date.now(), models: listed }
      if (JSON.stringify(listed) !== before) toolsChanged?.()
    })
    .finally(() => {
      listingCursorModels = false
    })
}

function modelsFor(id: LocalAgentId, file: string): LocalAgentModel[] {
  if (id !== 'cursor') return [...LOCAL_AGENT_MODELS[id]]
  refreshCursorModels(file)
  return cursorModelsCache?.file === file ? cursorModelsCache.models : [...LOCAL_AGENT_MODELS.cursor]
}

/** Which tools are installed here and the models each one's dropdown offers. Looks only for the
 *  executables, so it takes milliseconds. */
export async function detectLocalAgents(): Promise<LocalAgentStatus[]> {
  return LOCAL_AGENTS.map((a): LocalAgentStatus => {
    const file = findExecutable(a.id)
    const base = { id: a.id, label: a.label, installHint: a.installHint }
    return file ? { ...base, installed: true, models: modelsFor(a.id, file) } : { ...base, installed: false }
  })
}

/** Whether `id` is installed here — cheap (a few existsSync calls), no process started. */
export function isLocalAgentInstalled(id: LocalAgentId): boolean {
  return findExecutable(id) !== null
}

/** Installed and not turned off in the AI models drawer — what may actually run a call. */
export function isLocalAgentUsable(id: LocalAgentId): boolean {
  return toolEnabled(id) && isLocalAgentInstalled(id)
}

/** `detectLocalAgents` as everything that picks a tool sees it: a tool turned off in the AI
 *  models drawer counts as not installed, and its turned-off models aren't offered. */
export async function usableLocalAgents(): Promise<LocalAgentStatus[]> {
  const access = readModelAccess()
  return (await detectLocalAgents()).map((a) => {
    if (!a.installed) return a
    if (!toolEnabled(a.id, access)) return { id: a.id, label: a.label, installHint: a.installHint, installed: false }
    return { ...a, models: enabledModels(a.id, a.models ?? [], access) }
  })
}

const VENDORS: Record<LocalAgentId, string> = {
  'claude-code': 'Anthropic',
  codex: 'OpenAI',
  gemini: 'Google',
  cursor: 'Cursor',
  devin: 'Cognition',
  grok: 'xAI'
}

/** The AI models drawer: every tool (installed ones say so) with all its models, then Caspian
 *  Pro's text, image and video models (shipped ones, then any added from OpenRouter). */
export async function modelCatalog(): Promise<AiModelCatalog> {
  const access = readModelAccess()
  const found = await detectLocalAgents()
  const tools: AiModelCatalog['tools'] = found.map((a) => ({
    id: a.id,
    label: a.label,
    vendor: VENDORS[a.id],
    installed: a.installed,
    models: a.models ?? [...LOCAL_AGENT_MODELS[a.id]]
  }))
  const pro = (m: { id: string; label: string; added?: boolean; usdPerSecond?: number }): LocalAgentModel => ({
    id: m.id,
    label: m.label,
    ...(m.added ? { added: true } : {}),
    ...(m.usdPerSecond ? { usdPerSecond: m.usdPerSecond } : {})
  })
  tools.push(
    { id: 'caspian-pro', label: CASPIAN_PRO.label, vendor: 'OpenRouter', installed: false, models: proTextModels(access).map(pro) },
    { id: 'caspian-image', label: 'Images', vendor: 'OpenRouter', installed: false, models: proImageModels(access).map(pro) },
    { id: 'caspian-video', label: 'Videos', vendor: 'OpenRouter', installed: false, models: proVideoModels(access).map(pro) }
  )
  return { tools, access }
}

export interface LocalAgentRequest {
  system: string
  prompt: string
  /** Output ceiling — honoured where the tool lets us set one (Claude Code). */
  maxTokens: number
  /** The model to run (the tool's dropdown pick); unset = the tool's own default. */
  model?: string
  /** Streamed reply text as it arrives, where the tool streams (Claude Code). */
  onDelta?: (text: string) => void
  /** Polled while the call runs; true stops it (the build's Stop button). */
  isCancelled?: () => boolean
  cancelledMessage?: string
}

export interface LocalAgentReply {
  text: string
  /** The reply stopped at the output ceiling. */
  truncated: boolean
  usage?: { promptTokens: number; completionTokens: number }
}

interface Invocation {
  args: string[]
  stdin: string
  env?: Record<string, string>
  /** Written before the tool starts — the lockdown config (Gemini's policy, Cursor's and Devin's
   *  permission files) and anything else it's pointed at, e.g. Devin's prompt file. */
  files?: { path: string; content: string }[]
  /** Turns the finished run into a reply; throws with the tool's own error when it failed. */
  finish: (out: { stdout: string; stderr: string; code: number | null; dir: string }) => Promise<LocalAgentReply>
  /** Called per stdout line as it arrives (streaming tools only). */
  onLine?: (line: string) => void
  /** After the run, failed or not, once its tokens are recorded (Codex's limit reading). */
  afterRun?: () => Promise<void>
}

/** Codex, Gemini, Cursor, Devin and Grok have no separate system-prompt option that leaves their own
 *  instructions intact, so ours leads the prompt, clearly fenced. */
function combined(system: string, prompt: string): string {
  return `<instructions>\n${system}\n</instructions>\n\nFollow the instructions above exactly. Reply with only what they ask for.\n\n${prompt}`
}

/** The JSON object a tool printed at the end of its output — some print warnings first. The
 *  object starts on a line of its own (pretty-printed or not), so each line that opens with
 *  `{` is tried as the start of "the rest of the output", earliest first. */
function trailingJson(output: string): Record<string, unknown> | null {
  const text = output.trim()
  const starts = text.startsWith('{') ? [0] : []
  for (const m of text.matchAll(/\n\{/g)) starts.push((m.index ?? 0) + 1)
  for (const s of starts) {
    try {
      return JSON.parse(text.slice(s)) as Record<string, unknown>
    } catch {
      /* not the start of the final object — try the next one */
    }
  }
  return null
}

/** The useful end of a tool's error output: its last "ERROR:" line when it has one (Codex
 *  logs every retry before the real failure), else its last few lines. */
function errorTail(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const lastError = [...lines].reverse().find((l) => /^error:/i.test(l))
  return (lastError ?? lines.slice(-3).join(' ')).slice(0, 500)
}

/** A tool's model flag and value, or nothing to leave it on its own default. */
const modelArgs = (flag: string, model: string | undefined): string[] => (model ? [flag, model] : [])

function invocationFor(id: LocalAgentId, req: LocalAgentRequest, dir: string): Invocation {
  switch (id) {
    case 'claude-code': {
      // Tools off, no settings/MCP/plugins, no saved session; the reply streams as it's written.
      // When a reply hits the output ceiling, Claude Code carries on by itself in a further
      // message ("Output token limit hit. Resume directly…"), and its final `result` holds only
      // that LAST message — so the reply is rebuilt from every streamed piece, across all of them.
      let result: Record<string, unknown> | null = null
      let streamed = ''
      return {
        args: [
          '-p',
          '--output-format', 'stream-json',
          '--verbose',
          '--include-partial-messages',
          '--tools', '',
          '--setting-sources', '',
          '--strict-mcp-config',
          '--no-session-persistence',
          '--system-prompt-file', path.join(dir, 'system.md'),
          ...modelArgs('--model', req.model)
        ],
        stdin: req.prompt,
        env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(req.maxTokens) },
        onLine: (line) => {
          let msg: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; rate_limit_info?: unknown }
          try {
            msg = JSON.parse(line)
          } catch {
            return
          }
          // The plan's 5-hour / weekly windows (planLimits.ts), shared with the caspian CLI.
          if (msg.type === 'rate_limit_event') void recordLimits('claude-code', claudeLimits(msg.rate_limit_info))
          if (msg.type === 'stream_event' && msg.event?.type === 'content_block_delta' && msg.event.delta?.type === 'text_delta') {
            const piece = msg.event.delta.text ?? ''
            streamed += piece
            req.onDelta?.(piece)
          } else if (msg.type === 'result') {
            result = msg as Record<string, unknown>
          }
        },
        finish: async ({ stderr }) => {
          const r = result as { is_error?: boolean; result?: string; stop_reason?: string; usage?: Record<string, number> } | null
          if (!r || r.is_error) throw new Error(errorTail(r?.result || stderr) || 'no reply')
          const u = r.usage ?? {}
          return {
            text: streamed || (r.result ?? ''),
            truncated: r.stop_reason === 'max_tokens',
            usage: {
              promptTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
              completionTokens: u.output_tokens ?? 0
            }
          }
        }
      }
    }
    case 'codex': {
      // No tools: the person's own config.toml (and any MCP servers in it) is skipped, every
      // tool that can run a command, browse, look at files or reach out is switched off, and
      // web search is disabled — what's left can only answer from the prompt. The read-only
      // sandbox stays as a second line. The final message is written to a file.
      // Not --ephemeral: the plan's limit windows are only in its session file, read after the
      // run and then deleted, so these calls stay out of the person's own Codex history.
      const outFile = path.join(dir, 'reply.md')
      // Summed over its turns. OpenAI's input_tokens already include the cached ones.
      const used = { promptTokens: 0, completionTokens: 0 }
      let threadId = ''
      let lastError = ''
      const disabled = [
        'shell_tool',
        'unified_exec',
        'apps',
        'browser_use',
        'browser_use_external',
        'in_app_browser',
        'computer_use',
        'image_generation',
        'view_image',
        'tool_suggest',
        'skill_search'
      ]
      return {
        args: [
          'exec',
          '--skip-git-repo-check',
          '--ignore-user-config',
          ...disabled.flatMap((f) => ['--disable', f]),
          '-c', 'web_search="disabled"',
          '--sandbox', 'read-only',
          '--color', 'never',
          '--json',
          '--output-last-message', outFile,
          ...modelArgs('-m', req.model),
          '-'
        ],
        stdin: combined(req.system, req.prompt),
        // JSON events: the thread id that names its session file, token usage per turn, errors.
        onLine: (line) => {
          let ev: { type?: string; thread_id?: string; usage?: { input_tokens?: number; output_tokens?: number }; message?: string; error?: { message?: string } }
          try {
            ev = JSON.parse(line)
          } catch {
            return
          }
          if (ev.type === 'thread.started' && ev.thread_id) threadId = ev.thread_id
          if (ev.type === 'turn.completed') {
            used.promptTokens += ev.usage?.input_tokens ?? 0
            used.completionTokens += ev.usage?.output_tokens ?? 0
          }
          if (ev.type === 'error' && ev.message) lastError = ev.message
          if (ev.type === 'turn.failed' && ev.error?.message) lastError = ev.error.message
        },
        finish: async ({ stdout, stderr, code }) => {
          const text = await fs.readFile(outFile, 'utf-8').catch(() => '')
          if (code !== 0 && !text.trim()) throw new Error(lastError.slice(0, 500) || errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          return { text, truncated: false, usage: used.promptTokens || used.completionTokens ? used : undefined }
        },
        afterRun: async () => {
          const file = threadId ? await codexSessionFile(threadId) : null
          if (!file) return
          await recordLimits('codex', await codexSessionLimits(file))
          await fs.rm(file, { force: true })
        }
      }
    }
    case 'gemini': {
      // No tools: a policy denying every tool (built-in or MCP) — denied tools are left out of
      // what the model is even offered. Headless (-p, appended to what's on stdin), JSON out.
      // The (empty, throwaway) working folder is trusted for this one run so Gemini applies its
      // settings there without asking. Its error JSON comes on stderr.
      const policy = path.join(dir, 'deny-all-tools.toml')
      return {
        args: ['-p', 'Follow the instructions above.', '--output-format', 'json', '--policy', policy, '--skip-trust', ...modelArgs('-m', req.model)],
        stdin: combined(req.system, req.prompt),
        files: [
          {
            path: policy,
            content: '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\ndenyMessage = "Caspian runs this call without tools."\n'
          }
        ],
        finish: async ({ stdout, stderr, code }) => {
          const j = (trailingJson(stdout) ?? trailingJson(stderr)) as { response?: string; error?: { message?: string } } | null
          if (j?.error || (code !== 0 && !j?.response)) throw new Error(j?.error?.message?.slice(0, 500) || errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          return { text: j?.response ?? '', truncated: false }
        }
      }
    }
    case 'cursor': {
      // No tools: the working folder's own .cursor/cli.json denies every read, write, command,
      // web fetch and MCP tool (deny beats any allow in the person's global config). Print mode
      // without --force wouldn't apply changes anyway.
      return {
        args: ['-p', '--output-format', 'json', ...modelArgs('--model', req.model)],
        stdin: combined(req.system, req.prompt),
        files: [
          {
            path: path.join(dir, 'work', '.cursor', 'cli.json'),
            content: JSON.stringify(
              { permissions: { allow: [], deny: ['Read(**)', 'Write(**)', 'Shell(*)', 'WebFetch(*)', 'Mcp(*:*)'] } },
              null,
              2
            )
          }
        ],
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as { result?: string; is_error?: boolean } | null
          if (!j || j.is_error || (code !== 0 && !j.result)) throw new Error(errorTail(j?.result || `${stdout}\n${stderr}`) || `exit ${code}`)
          return { text: j.result ?? '', truncated: false }
        }
      }
    }
    case 'devin': {
      // No tools: the working folder's own .devin/config.json denies each of Devin's tools by
      // name, every file read and write, and every MCP tool (a deny always wins, at every config
      // level). The prompt is handed over as a file — too long for a command line on Windows —
      // and print mode writes the final reply to stdout.
      const promptFile = path.join(dir, 'prompt.md')
      return {
        args: ['-p', '--prompt-file', promptFile, '--respect-workspace-trust', 'false', ...modelArgs('--model', req.model)],
        stdin: '',
        files: [
          { path: promptFile, content: combined(req.system, req.prompt) },
          {
            path: path.join(dir, 'work', '.devin', 'config.json'),
            content: JSON.stringify(
              { permissions: { allow: [], deny: ['read', 'edit', 'write', 'grep', 'glob', 'exec', 'Read(**)', 'Write(**)', 'mcp__*'] } },
              null,
              2
            )
          }
        ],
        finish: async ({ stdout, stderr, code }) => {
          if (code !== 0 && !stdout.trim()) throw new Error(errorTail(stderr) || `exit ${code}`)
          return { text: stdout, truncated: false }
        }
      }
    }
    case 'grok': {
      // No tools: an empty folder, web search and subagents off, and `dontAsk` (its permission
      // modes mirror Claude Code's) denies anything that would need approval. The prompt is
      // handed over as a file, like Devin's; JSON out, with the reply in `text`.
      const promptFile = path.join(dir, 'prompt.md')
      return {
        args: ['--prompt-file', promptFile, '--output-format', 'json', '--permission-mode', 'dontAsk', '--disable-web-search', '--no-subagents', ...modelArgs('-m', req.model)],
        stdin: '',
        files: [{ path: promptFile, content: combined(req.system, req.prompt) }],
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as { text?: string; stopReason?: string; usage?: Record<string, number> } | null
          if (!j || (code !== 0 && !j.text)) throw new Error(errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          const u = j.usage ?? {}
          return {
            text: j.text ?? '',
            truncated: j.stopReason === 'max_tokens',
            usage: { promptTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), completionTokens: u.output_tokens ?? 0 }
          }
        }
      }
    }
  }
}

/** Runs one model call on local tool `id`. Throws a person-readable error (naming the tool,
 *  with its login hint when the failure looks like a missing login). */
export async function runLocalAgent(id: LocalAgentId, req: LocalAgentRequest): Promise<LocalAgentReply> {
  const label = labelOf(id)
  const file = findExecutable(id)
  if (!file) throw new Error(`${label} isn't installed on this computer. Pick another AI tool in Copilot, or install it.`)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-ai-'))
  try {
    await fs.writeFile(path.join(dir, 'system.md'), req.system, 'utf-8')
    const inv = invocationFor(id, req, dir)
    // The tool works in `work/`, an empty folder — our own files sit one level up, out of view.
    const work = path.join(dir, 'work')
    await fs.mkdir(work)
    for (const f of inv.files ?? []) {
      await fs.mkdir(path.dirname(f.path), { recursive: true })
      await fs.writeFile(f.path, f.content, 'utf-8')
    }
    const out = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      let child: ChildProcess
      try {
        child = start(file, inv.args, work, childEnv(inv.env))
      } catch (err) {
        reject(new Error(`Couldn't start ${label}: ${err instanceof Error ? err.message : String(err)}`))
        return
      }
      let stdout = ''
      let stderr = ''
      let pending = ''
      let settled = false
      const stop = (err: Error): void => {
        if (settled) return
        settled = true
        clearInterval(poll)
        clearTimeout(timer)
        killTree(child)
        reject(err)
      }
      const timer = setTimeout(() => stop(new Error(`${label} didn't finish within 20 minutes.`)), CALL_TIMEOUT_MS)
      const poll = setInterval(() => {
        if (req.isCancelled?.()) stop(new Error(req.cancelledMessage ?? 'Cancelled.'))
      }, 400)
      child.stdout?.setEncoding('utf-8')
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        if (!inv.onLine) return
        pending += chunk
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) if (line.trim()) inv.onLine(line)
      })
      child.stderr?.on('data', (d) => (stderr += d))
      child.on('error', (err) => stop(new Error(`Couldn't start ${label}: ${err.message}`)))
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearInterval(poll)
        clearTimeout(timer)
        if (pending.trim()) inv.onLine?.(pending)
        resolve({ stdout, stderr, code })
      })
      child.stdin?.on('error', () => undefined) // the tool exiting early closes stdin under us
      child.stdin?.end(inv.stdin, 'utf-8')
    })
    let usage: LocalAgentReply['usage']
    try {
      const reply = await inv.finish({ ...out, dir })
      usage = reply.usage
      if (!reply.text.trim()) throw new Error('it returned an empty reply')
      return reply
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const needsLogin = /log ?in|sign ?in|auth|credential|unauthori[sz]ed|api key/i.test(detail)
      throw new Error(`${label} couldn't answer: ${detail}${needsLogin ? ` — ${loginHintOf(id)}` : ''}`)
    } finally {
      // Tokens first, then any limit reading, so the window's move is set against them
      // (planLimits.ts `learnRates`).
      if (usage) await recordTokens(id, usage.promptTokens + usage.completionTokens)
      await inv.afterRun?.().catch(() => undefined)
    }
  } finally {
    // Retried: on Windows a just-stopped tool can hold its working folder open for a moment.
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
  }
}
