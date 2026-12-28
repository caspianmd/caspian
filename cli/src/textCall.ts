import type { ChildProcess } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { agentInfo, childEnv, findExecutable, killTree, start, trackAgent, type AgentId } from './agents.js'
import { claudeLimits, recordLimits, recordTokens, tokensFrom } from './usage.js'
import { recordCall } from './savings.js'
import type { AuxPurpose } from './store/events.js'

/**
 * One locked-down, text-only model call through a local tool — used for caspian's own triage
 * pass, never for the real work. Ported from the desktop app's `localAgents.ts`: the tool runs
 * in an empty temp folder with its tools off (Claude) or denied by policy (Codex, Gemini,
 * Cursor, Devin, Grok), so it only ever sees the text it's handed.
 */

export interface TextRequest {
  system: string
  prompt: string
  maxTokens: number
  /** Unset = the tool's own default. */
  model?: string
  timeoutMs: number
  signal?: AbortSignal
  /** What caspian makes the call for — the transcript's aux_call events. */
  purpose?: AuxPurpose
}

/** A finished text call, as the transcript records it. */
export interface TextCallDone {
  agent: AgentId
  model?: string
  purpose: AuxPurpose
  usage?: { inputTokens: number; outputTokens: number }
  ok: boolean
}

const textCallListeners = new Set<(e: TextCallDone) => void>()

/** Called after every text call, failed ones too; returns an unsubscribe function. */
export function onTextCall(fn: (e: TextCallDone) => void): () => void {
  textCallListeners.add(fn)
  return () => textCallListeners.delete(fn)
}

const announce = (e: TextCallDone): void => {
  for (const fn of textCallListeners) fn(e)
}

export interface TextReply {
  text: string
  usage?: { promptTokens: number; completionTokens: number }
}

interface Invocation {
  args: string[]
  stdin: string
  env?: Record<string, string>
  files?: { path: string; content: string }[]
  finish: (out: { stdout: string; stderr: string; code: number | null }) => Promise<TextReply>
}

/** Tools with no system-prompt option that leaves their own instructions intact get ours
 *  leading the prompt, clearly fenced. */
function combined(system: string, prompt: string): string {
  return `<instructions>\n${system}\n</instructions>\n\nFollow the instructions above exactly. Reply with only what they ask for.\n\n${prompt}`
}

/** The JSON object a tool printed at the end of its output — some print warnings first. */
export function trailingJson(output: string): Record<string, unknown> | null {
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

function errorTail(output: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const lastError = [...lines].reverse().find((l) => /^error:/i.test(l))
  return (lastError ?? lines.slice(-3).join(' ')).slice(0, 500)
}

const modelArgs = (flag: string, model: string | undefined): string[] => (model ? [flag, model] : [])

function invocationFor(id: AgentId, req: TextRequest, dir: string): Invocation {
  switch (id) {
    case 'claude-code':
      return {
        args: [
          '-p',
          // stream-json (not json) because only the stream carries the plan-limit event.
          '--output-format', 'stream-json',
          '--verbose',
          '--tools', '',
          '--setting-sources', '',
          '--strict-mcp-config',
          '--no-session-persistence',
          '--system-prompt-file', path.join(dir, 'system.md'),
          ...modelArgs('--model', req.model)
        ],
        stdin: req.prompt,
        env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(req.maxTokens) },
        finish: async ({ stdout, stderr }) => {
          type Result = { is_error?: boolean; result?: string; usage?: Record<string, number> }
          let r: Result | null = null
          for (const line of stdout.split('\n')) {
            let msg: { type?: string; rate_limit_info?: unknown }
            try {
              msg = JSON.parse(line)
            } catch {
              continue
            }
            if (msg.type === 'rate_limit_event') recordLimits('claude-code', claudeLimits(msg.rate_limit_info))
            else if (msg.type === 'result') r = msg as Result
          }
          recordTokens('claude-code', tokensFrom(r?.usage))
          if (!r || r.is_error) throw new Error(errorTail(r?.result || stderr || stdout) || 'no reply')
          const u = r.usage ?? {}
          return {
            text: r.result ?? '',
            usage: {
              promptTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
              completionTokens: u.output_tokens ?? 0
            }
          }
        }
      }
    case 'codex': {
      const outFile = path.join(dir, 'reply.md')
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
          '--ephemeral',
          '--ignore-user-config',
          ...disabled.flatMap((f) => ['--disable', f]),
          '-c', 'web_search="disabled"',
          '--sandbox', 'read-only',
          '--color', 'never',
          '--output-last-message', outFile,
          ...modelArgs('-m', req.model),
          '-'
        ],
        stdin: combined(req.system, req.prompt),
        finish: async ({ stdout, stderr, code }) => {
          const text = await fs.readFile(outFile, 'utf-8').catch(() => '')
          if (code !== 0 && !text.trim()) throw new Error(errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          return { text }
        }
      }
    }
    case 'gemini': {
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
          const j = (trailingJson(stdout) ?? trailingJson(stderr)) as {
            response?: string
            error?: { message?: string }
            stats?: { models?: Record<string, { tokens?: { prompt?: number; candidates?: number } }> }
          } | null
          if (j?.error || (code !== 0 && !j?.response)) throw new Error(j?.error?.message?.slice(0, 500) || errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          const models = Object.values(j?.stats?.models ?? {})
          const usage = models.length
            ? { promptTokens: models.reduce((n, m) => n + (m.tokens?.prompt ?? 0), 0), completionTokens: models.reduce((n, m) => n + (m.tokens?.candidates ?? 0), 0) }
            : undefined
          return { text: j?.response ?? '', usage }
        }
      }
    }
    case 'cursor':
      return {
        args: ['-p', '--output-format', 'json', ...modelArgs('--model', req.model)],
        stdin: combined(req.system, req.prompt),
        files: [
          {
            path: path.join(dir, 'work', '.cursor', 'cli.json'),
            content: JSON.stringify({ permissions: { allow: [], deny: ['Read(**)', 'Write(**)', 'Shell(*)', 'WebFetch(*)', 'Mcp(*:*)'] } }, null, 2)
          }
        ],
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as { result?: string; is_error?: boolean } | null
          if (!j || j.is_error || (code !== 0 && !j.result)) throw new Error(errorTail(j?.result || `${stdout}\n${stderr}`) || `exit ${code}`)
          return { text: j.result ?? '' }
        }
      }
    case 'devin': {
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
          return { text: stdout }
        }
      }
    }
    case 'grok': {
      // Nothing to act on: an empty folder, no web search or subagents, and `dontAsk` denies
      // any tool that would need approval. The prompt goes in a file, like Devin's.
      const promptFile = path.join(dir, 'prompt.md')
      return {
        args: ['--prompt-file', promptFile, '--output-format', 'json', '--permission-mode', 'dontAsk', '--disable-web-search', '--no-subagents', ...modelArgs('-m', req.model)],
        stdin: '',
        files: [{ path: promptFile, content: combined(req.system, req.prompt) }],
        finish: async ({ stdout, stderr, code }) => {
          const j = trailingJson(stdout) as { text?: string; usage?: Record<string, number> } | null
          recordTokens('grok', tokensFrom(j?.usage))
          if (!j || (code !== 0 && !j.text)) throw new Error(errorTail(`${stdout}\n${stderr}`) || `exit ${code}`)
          const u = j.usage ?? {}
          return {
            text: j.text ?? '',
            usage: { promptTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), completionTokens: u.output_tokens ?? 0 }
          }
        }
      }
    }
  }
}

async function textCallInner(id: AgentId, req: TextRequest): Promise<TextReply> {
  const { label, loginHint } = agentInfo(id)
  const file = findExecutable(id)
  if (!file) throw new Error(`${label} isn't installed.`)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-cli-'))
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
        child = start(file, inv.args, { cwd: work, env: childEnv(inv.env) })
      } catch (err) {
        reject(new Error(`Couldn't start ${label}: ${err instanceof Error ? err.message : String(err)}`))
        return
      }
      let stdout = ''
      let stderr = ''
      let settled = false
      const stop = (err: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        req.signal?.removeEventListener('abort', onAbort)
        killTree(child)
        reject(err)
      }
      const onAbort = (): void => stop(new Error('Cancelled.'))
      const timer = setTimeout(() => stop(new Error(`${label} didn't answer within ${Math.round(req.timeoutMs / 1000)}s.`)), req.timeoutMs)
      if (req.signal?.aborted) onAbort()
      req.signal?.addEventListener('abort', onAbort)
      child.stdout?.setEncoding('utf-8')
      child.stdout?.on('data', (chunk: string) => (stdout += chunk))
      child.stderr?.on('data', (d) => (stderr += d))
      child.on('error', (err) => stop(new Error(`Couldn't start ${label}: ${err.message}`)))
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        req.signal?.removeEventListener('abort', onAbort)
        resolve({ stdout, stderr, code })
      })
      child.stdin?.on('error', () => undefined) // the tool exiting early closes stdin under us
      child.stdin?.end(inv.stdin, 'utf-8')
    })
    try {
      let reply: TextReply
      try {
        reply = await inv.finish(out)
      } catch (err) {
        announce({ agent: id, model: req.model, purpose: req.purpose ?? 'other', ok: false })
        throw err
      }
      // Counted for savings.ts even when the reply turns out unusable: it was spent.
      const usage = reply.usage && { inputTokens: reply.usage.promptTokens, outputTokens: reply.usage.completionTokens }
      recordCall(id, req.model, usage)
      announce({ agent: id, model: req.model, purpose: req.purpose ?? 'other', usage, ok: !!reply.text.trim() })
      if (!reply.text.trim()) throw new Error('it returned an empty reply')
      return reply
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const needsLogin = /log ?in|sign ?in|auth|credential|unauthori[sz]ed|api key/i.test(detail)
      throw new Error(`${label} couldn't answer: ${detail}${needsLogin ? ` — ${loginHint}` : ''}`)
    }
  } finally {
    // Retried: on Windows a just-stopped tool can hold its working folder open for a moment.
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
  }
}

/** Runs one text-only call on tool `id`. Throws a readable error naming the tool, with its
 *  login hint when the failure looks like a missing login. */
export function runTextCall(id: AgentId, req: TextRequest): Promise<TextReply> {
  return trackAgent(id, () => textCallInner(id, req))
}
