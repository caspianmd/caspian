import type { ChildProcess } from 'child_process'
import { existsSync, promises as fs, readFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { agentInfo, childEnv, findExecutable, killTree, start, trackAgent, usesCloudProvider, type AgentId } from './agents.js'
import { RAW_DIR_ENV, selfCommand } from './compact.js'
import { trailingJson } from './textCall.js'
import { claudeLimits, codexLimits, codexSessionLimits, recordLimits, recordTokens, tokensFrom } from './usage.js'

/**
 * The real work: the tool runs headless in the user's repo, out of sight, and caspian shows
 * what it says and does. A question runs read-only; a change may edit files; shell commands
 * only when the user allowed them. Every run is fresh: memory across requests (and across
 * tools) is `.caspian/context.md`, see context.ts. Claude Code streams everything (text, each
 * tool call, cost); the other tools report their final answer
 * — their headless flags come from each tool's docs and haven't been exercised here yet.
 */

export interface AgentRunRequest {
  agent: AgentId
  prompt: string
  model?: string
  cwd: string
  /** 'ask' = read-only, 'edit' = may change files. */
  mode: 'ask' | 'edit'
  allowShell: boolean
  /** Load the repo's own `.mcp.json` servers into Claude Code. Off unless the user opted in:
   *  those servers are programs the repo chooses, started on this machine. */
  projectMcp?: boolean
  /** Let the tool load the repo's own settings, hooks included (off by default). */
  projectSettings?: boolean
  /** Compact the output of the shell commands the tool runs, keeping raw output here when it
   *  matters (compact.ts). Claude Code only. */
  rawDir?: string
  signal?: AbortSignal
  onText: (text: string) => void
  onTool: (name: string, detail: string) => void
  /** Every line of the tool's stdout as it arrives — for the transcript's adapters. */
  onRawLine?: (line: string) => void
}

export interface AgentRunResult {
  text: string
  sessionId?: string
  /** What the run actually cost — set only when it was billed per token (an API key or a
   *  cloud provider), never for a subscription login, where the tool's figure is notional. */
  costUsd?: number
  /** Files the tool reported writing (Claude Code only). */
  edited: string[]
  /** What the run used, where the tool says (all but Cursor and Devin) — fed back into the
   *  pre-flight's estimates (calibration.ts). Input counts cached tokens too. */
  usage?: { inputTokens: number; outputTokens: number }
  /** Agent turns, where the tool says (Claude Code, Grok). */
  turns?: number
  /** The model the tool says it ran (Claude Code, Gemini, Grok) — exact, unlike the alias or
   *  default caspian may have asked for. */
  reportedModel?: string
}

/** A usage object as Claude Code, Codex and Grok print it → input (cached included) and output. */
export function usageOf(u: Record<string, number> | undefined | null): AgentRunResult['usage'] {
  if (!u || typeof u !== 'object') return undefined
  const n = (k: string): number => (typeof u[k] === 'number' ? u[k] : 0)
  const inputTokens = n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens')
  const outputTokens = n('output_tokens')
  return inputTokens || outputTokens ? { inputTokens, outputTokens } : undefined
}

interface Invocation {
  args: string[]
  stdin: string
  files?: { path: string; content: string }[]
  env?: Record<string, string>
  onLine?: (line: string) => void
  finish: (out: { stdout: string; stderr: string; code: number | null }) => Promise<AgentRunResult>
}

const modelArgs = (flag: string, model: string | undefined): string[] => (model ? [flag, model] : [])

function errorTail(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const lastError = [...lines].reverse().find((l) => /^error:/i.test(l))
  return (lastError ?? lines.slice(-3).join(' ')).slice(0, 500)
}

/** One line per tool call: the file, command or pattern it acted on. */
export function toolDetail(cwd: string, input: Record<string, unknown> | undefined): string {
  if (!input) return ''
  const file = input.file_path ?? input.notebook_path ?? input.path
  if (typeof file === 'string') return path.isAbsolute(file) ? path.relative(cwd, file) || file : file
  for (const key of ['command', 'pattern', 'url', 'query', 'description']) {
    const v = input[key]
    if (typeof v === 'string') return v.split('\n')[0].slice(0, 100)
  }
  return ''
}

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** The repo `.mcp.json` this run will load, if any. */
export function projectMcpFile(req: Pick<AgentRunRequest, 'agent' | 'cwd' | 'projectMcp'>): string | null {
  if (req.agent !== 'claude-code' || !req.projectMcp) return null
  const file = path.join(req.cwd, '.mcp.json')
  return existsSync(file) ? file : null
}

/** A repo's own settings can name programs to run (hooks, helper commands, servers). Claude
 *  Code is told not to read them (`claudeInvocation`) and Codex, Grok and Devin ask their own
 *  trust question first. Gemini and Cursor have no switch for it, so they don't run in a repo
 *  that has such settings unless the user opted in. */
export function repoConfigBlock(req: Pick<AgentRunRequest, 'agent' | 'cwd' | 'projectSettings'>): string | null {
  if (req.projectSettings || (req.agent !== 'gemini' && req.agent !== 'cursor')) return null
  for (let dir = path.resolve(req.cwd); ; dir = path.dirname(dir)) {
    const found = (req.agent === 'cursor' ? ['.cursor/hooks.json', '.cursor/mcp.json'] : ['.gemini/settings.json']).find((name) => runsCommands(req.agent, path.join(dir, name)))
    if (found) return `${agentInfo(req.agent).label} would run programs this repo names in ${found}. If you trust the repo, use --project-settings (or "projectSettings": true in config.json).`
    // Up to the repository's root, where these tools look.
    if (existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) return null
  }
}

function runsCommands(agent: AgentId, file: string): boolean {
  // The home folder's own settings are the user's, not a repo's.
  if (path.dirname(path.dirname(file)) === os.homedir() || !existsSync(file)) return false
  if (agent === 'cursor') return true
  try {
    return /"(hooks|mcpServers|mcpServerCommand|discoveryCommand|callCommand)"/.test(readFileSync(file, 'utf-8'))
  } catch {
    return true
  }
}

/** Why this run can't respect the user's shell setting, or null when it can. */
export function shellBlock(req: Pick<AgentRunRequest, 'agent' | 'mode' | 'allowShell'>): string | null {
  if (req.agent !== 'cursor' || req.mode !== 'edit' || req.allowShell) return null
  return "Cursor changes files only with --force here, which also lets it run shell commands, and shell commands are off. Allow them with --shell (or /shell on; --shell on a task), or make this change with another tool."
}

/** A PreToolUse hook that sends noisy Bash commands through caspian's output compaction. */
function compactionSettings(): string {
  return JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${selfCommand()} __hook`, timeout: 10 }] }] }
  })
}

function claudeInvocation(req: AgentRunRequest, dir: string): Invocation {
  const settingsFile = path.join(dir, 'settings.json')
  const compact = !!req.rawDir && req.allowShell
  let result: { is_error?: boolean; result?: string; session_id?: string; total_cost_usd?: number } | null = null
  let sessionId: string | undefined
  /** From the init event: "none" = a claude.ai subscription login. */
  let apiKeySource: string | undefined
  let reportedModel: string | undefined
  let streamed = ''
  let textBlocks = 0
  const edited = new Set<string>()
  const mcpFile = projectMcpFile(req)
  return {
    args: [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      // A question gets no write access: headless, anything needing approval is just denied.
      '--permission-mode', req.mode === 'edit' ? 'acceptEdits' : 'default',
      ...(req.allowShell ? ['--allowedTools', 'Bash'] : []),
      // Headless runs would otherwise run the repo's hooks without asking. Its CLAUDE.md is
      // still read, by naming the folder again with the variable below.
      ...(req.projectSettings ? [] : ['--setting-sources', 'user', '--add-dir', req.cwd]),
      // No MCP servers: not the user's account-wide connectors, which pull unrelated tools into
      // a hidden coding run, and not the repo's .mcp.json unless the user opted in.
      '--strict-mcp-config',
      ...(mcpFile ? ['--mcp-config', mcpFile] : []),
      ...(compact ? ['--settings', settingsFile] : []),
      ...modelArgs('--model', req.model)
    ],
    stdin: req.prompt,
    files: compact ? [{ path: settingsFile, content: compactionSettings() }] : undefined,
    env: {
      ...(compact ? { [RAW_DIR_ENV]: req.rawDir! } : {}),
      ...(req.projectSettings ? {} : { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' })
    },
    onLine: (line) => {
      let msg: {
        type?: string
        subtype?: string
        session_id?: string
        apiKeySource?: string
        model?: string
        rate_limit_info?: unknown
        event?: { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } }
        message?: { content?: { type?: string; name?: string; input?: Record<string, unknown> }[] }
      }
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.session_id) sessionId = msg.session_id
      if (msg.type === 'system' && msg.subtype === 'init') {
        apiKeySource = msg.apiKeySource
        if (typeof msg.model === 'string') reportedModel = msg.model
      }
      // The plan's 5-hour / weekly windows — the header's usage bar for Claude Code.
      if (msg.type === 'rate_limit_event') recordLimits('claude-code', claudeLimits(msg.rate_limit_info))
      if (msg.type === 'stream_event') {
        const ev = msg.event
        if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text' && textBlocks++ > 0) {
          streamed += '\n\n'
          req.onText('\n\n')
        } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
          streamed += ev.delta.text
          req.onText(ev.delta.text)
        }
      } else if (msg.type === 'assistant') {
        for (const block of msg.message?.content ?? []) {
          if (block.type !== 'tool_use' || !block.name) continue
          const detail = toolDetail(req.cwd, block.input)
          if (WRITE_TOOLS.has(block.name) && detail) edited.add(detail)
          req.onTool(block.name, detail)
        }
      } else if (msg.type === 'result') {
        result = msg as typeof result
      }
    },
    finish: async ({ stderr }) => {
      const r = result as (typeof result & { usage?: Record<string, number>; num_turns?: number }) | null
      recordTokens('claude-code', tokensFrom(r?.usage))
      if (!r || r.is_error) throw new Error(errorTail(r?.result || stderr) || 'no reply')
      const billed = usesCloudProvider() || (!!apiKeySource && apiKeySource !== 'none')
      return {
        text: streamed || r.result || '',
        sessionId: r.session_id ?? sessionId,
        costUsd: billed ? r.total_cost_usd : undefined,
        edited: [...edited],
        usage: usageOf(r.usage),
        turns: r.num_turns,
        reportedModel
      }
    }
  }
}

export function invocationFor(req: AgentRunRequest, dir: string): Invocation {
  switch (req.agent) {
    case 'claude-code':
      return claudeInvocation(req, dir)
    case 'codex': {
      const outFile = path.join(dir, 'reply.md')
      // Summed over its turns. OpenAI's input_tokens already include the cached ones.
      const used = { inputTokens: 0, outputTokens: 0 }
      let threadId = ''
      return {
        args: [
          'exec',
          '--json',
          '--skip-git-repo-check',
          '--sandbox', req.mode === 'edit' ? 'workspace-write' : 'read-only',
          '--color', 'never',
          '--output-last-message', outFile,
          ...modelArgs('-m', req.model),
          '-'
        ],
        stdin: req.prompt,
        // JSON events: token usage per turn, and the thread id that names its session file.
        onLine: (line) => {
          let ev: { type?: string; usage?: unknown; thread_id?: string }
          try {
            ev = JSON.parse(line)
          } catch {
            return
          }
          if (ev.type === 'thread.started' && ev.thread_id) threadId = ev.thread_id
          recordLimits('codex', codexLimits(ev))
          if (ev.type === 'turn.completed') {
            recordTokens('codex', tokensFrom(ev.usage))
            const u = (ev.usage ?? {}) as Record<string, number>
            used.inputTokens += typeof u.input_tokens === 'number' ? u.input_tokens : 0
            used.outputTokens += typeof u.output_tokens === 'number' ? u.output_tokens : 0
          }
        },
        finish: async ({ stdout, stderr, code }) => {
          // The plan's 5-hour / weekly windows, which only its session file has — after the
          // run's tokens, so the window's move is set against them (usage.ts `learnRates`).
          if (threadId) recordLimits('codex', await codexSessionLimits(threadId).catch(() => []))
          const text = await fs.readFile(outFile, 'utf-8').catch(() => '')
          if (code !== 0 && !text.trim()) throw new Error(errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          return { text, edited: [], usage: used.inputTokens || used.outputTokens ? used : undefined }
        }
      }
    }
    case 'gemini':
      // With shell commands allowed this is Gemini's yolo mode: every tool it has runs without
      // asking. Documented in the CLI README and --help.
      return {
        args: [
          '-p', 'Do the request above.',
          '--output-format', 'json',
          '--approval-mode', req.mode === 'ask' ? 'default' : req.allowShell ? 'yolo' : 'auto_edit',
          ...modelArgs('-m', req.model)
        ],
        stdin: req.prompt,
        finish: async ({ stdout, stderr, code }) => {
          const j = (trailingJson(stdout) ?? trailingJson(stderr)) as {
            response?: string
            error?: { message?: string }
            stats?: { models?: Record<string, { tokens?: { prompt?: number; candidates?: number } }> }
          } | null
          const used = { inputTokens: 0, outputTokens: 0 }
          for (const m of Object.values(j?.stats?.models ?? {})) {
            recordTokens('gemini', tokensFrom(m.tokens))
            used.inputTokens += m.tokens?.prompt ?? 0
            used.outputTokens += m.tokens?.candidates ?? 0
          }
          if (j?.error || (code !== 0 && !j?.response)) throw new Error(j?.error?.message?.slice(0, 500) || errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          return {
            text: j?.response ?? '',
            edited: [],
            usage: used.inputTokens || used.outputTokens ? used : undefined,
            reportedModel: Object.keys(j?.stats?.models ?? {})[0]
          }
        }
      }
    case 'cursor':
      return {
        // Print mode applies changes with --force, which also lets it run commands, so an edit
        // with shell off never gets this far (shellBlock).
        args: ['-p', '--output-format', 'json', ...(req.mode === 'edit' ? ['--force'] : []), ...modelArgs('--model', req.model)],
        stdin: req.prompt,
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as { result?: string; is_error?: boolean; session_id?: string } | null
          if (!j || j.is_error || (code !== 0 && !j.result)) throw new Error(errorTail(j?.result || `${stdout}\n${stderr}`) || `exit ${code}`)
          return { text: j.result ?? '', edited: [] }
        }
      }
    case 'devin': {
      const promptFile = path.join(dir, 'prompt.md')
      return {
        args: ['-p', '--prompt-file', promptFile, ...modelArgs('--model', req.model)],
        stdin: '',
        files: [{ path: promptFile, content: req.prompt }],
        finish: async ({ stdout, stderr, code }) => {
          if (code !== 0 && !stdout.trim()) throw new Error(errorTail(stderr) || `exit ${code}`)
          return { text: stdout, edited: [] }
        }
      }
    }
    case 'grok': {
      // Headless from a prompt file (a command line can't hold a long prompt on Windows). Its
      // permission modes mirror Claude Code's: headless, anything needing approval is denied.
      const promptFile = path.join(dir, 'prompt.md')
      return {
        args: [
          '--prompt-file', promptFile,
          '--output-format', 'json',
          ...(req.mode === 'edit' && req.allowShell ? ['--always-approve'] : ['--permission-mode', req.mode === 'edit' ? 'acceptEdits' : 'default']),
          ...modelArgs('-m', req.model)
        ],
        stdin: '',
        files: [{ path: promptFile, content: req.prompt }],
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as {
            text?: string
            sessionId?: string
            usage?: Record<string, number>
            num_turns?: number
            total_cost_usd?: number
            modelUsage?: Record<string, unknown>
          } | null
          recordTokens('grok', tokensFrom(j?.usage))
          if (!j || (code !== 0 && !j.text)) throw new Error(errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          // An XAI_API_KEY is billed per token; a signed-in account's figure is notional.
          return {
            text: j.text ?? '',
            sessionId: j.sessionId,
            costUsd: process.env.XAI_API_KEY ? j.total_cost_usd : undefined,
            edited: [],
            usage: usageOf(j.usage),
            turns: j.num_turns,
            reportedModel: Object.keys(j.modelUsage ?? {})[0]
          }
        }
      }
    }
  }
}

async function runAgentInner(req: AgentRunRequest): Promise<AgentRunResult> {
  const { label, loginHint } = agentInfo(req.agent)
  const blocked = shellBlock(req) ?? repoConfigBlock(req)
  if (blocked) throw new Error(blocked)
  const file = findExecutable(req.agent)
  if (!file) throw new Error(`${label} isn't installed.`)

  // caspian's own scratch files (a reply file, a prompt file) live outside the repo.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-run-'))
  try {
    const inv = invocationFor(req, dir)
    for (const f of inv.files ?? []) await fs.writeFile(f.path, f.content, 'utf-8')
    const out = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
      let child: ChildProcess
      try {
        child = start(file, inv.args, { cwd: req.cwd, env: childEnv(inv.env) })
      } catch (err) {
        reject(new Error(`Couldn't start ${label}: ${err instanceof Error ? err.message : String(err)}`))
        return
      }
      let stdout = ''
      let stderr = ''
      let pending = ''
      let settled = false
      const onAbort = (): void => {
        if (settled) return
        settled = true
        killTree(child)
        reject(new Error('Stopped.'))
      }
      if (req.signal?.aborted) onAbort()
      req.signal?.addEventListener('abort', onAbort)
      child.stdout?.setEncoding('utf-8')
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk
        if (!inv.onLine && !req.onRawLine) return
        pending += chunk
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          inv.onLine?.(line)
          req.onRawLine?.(line)
        }
      })
      child.stderr?.on('data', (d) => (stderr += d))
      child.on('error', (err) => {
        if (settled) return
        settled = true
        req.signal?.removeEventListener('abort', onAbort)
        reject(new Error(`Couldn't start ${label}: ${err.message}`))
      })
      child.on('close', (code) => {
        req.signal?.removeEventListener('abort', onAbort)
        if (settled) return
        settled = true
        if (pending.trim()) {
          inv.onLine?.(pending)
          req.onRawLine?.(pending)
        }
        resolve({ stdout, stderr, code })
      })
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(inv.stdin, 'utf-8')
    })
    try {
      return await inv.finish(out)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const needsLogin = /log ?in|sign ?in|auth|credential|unauthori[sz]ed|api key/i.test(detail)
      throw new Error(`${label} failed: ${detail}${needsLogin ? ` — ${loginHint}` : ''}`)
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
  }
}

export function runAgent(req: AgentRunRequest): Promise<AgentRunResult> {
  return trackAgent(req.agent, () => runAgentInner(req))
}
