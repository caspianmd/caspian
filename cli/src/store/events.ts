import type { AgentId } from '../agents.js'

/**
 * The transcript's event schema — one JSON object per line of `<session-uuid>.jsonl`, the same
 * whichever tool ran. Adapters (adapters.ts) turn each tool's own output into these.
 *
 * Every event says which tool, provider, exact model and tool version it happened under, so a
 * transcript alone answers "what ran this?" for every line, across switches.
 */

export const SCHEMA_VERSION = 1

/** Who serves the model: "anthropic", "openai", "google", "xai", or the tool's own name when the
 *  model doesn't say (Cursor's "auto"). */
export type Provider = string

export interface Runner {
  tool: AgentId
  provider: Provider
  /** The exact model string — what the tool reported running when it says, else what caspian
   *  asked for. Null: the tool's own default, unreported. */
  model: string | null
  /** The tool's `--version`, when it answered. */
  toolVersion: string | null
}

interface Base extends Runner {
  v: typeof SCHEMA_VERSION
  sessionId: string
  /** Position in the file, from 1. */
  seq: number
  /** ISO time. */
  ts: string
  /** The request this belongs to, from 1 (0: before the first). */
  turn: number
}

export type SwitchReason = 'user' | 'auto'

export type EventBody =
  | { type: 'session_start'; cwd: string; root: string; caspianVersion: string }
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
  | { type: 'tool_call'; callId: string; name: string; input: unknown }
  | { type: 'tool_result'; callId: string; output: string; isError: boolean; truncatedFrom?: number }
  | {
      type: 'model_switch'
      from: Pick<Runner, 'tool' | 'model'>
      to: Pick<Runner, 'tool' | 'model'>
      reason: SwitchReason
      /** "/use", "/model", "/grok", "pre-flight pick", "routing: cheapest on your subscriptions", … */
      detail: string
    }
  | {
      type: 'run_end'
      mode: 'ask' | 'edit'
      ok: boolean
      durationMs: number
      usage?: { inputTokens: number; outputTokens: number }
      turns?: number
      files: string[]
      costUsd?: number
      error?: string
    }
  | { type: 'aux_call'; purpose: AuxPurpose; usage?: { inputTokens: number; outputTokens: number }; ok: boolean }
  | { type: 'context_injected'; tokens: number; memories: number; handoff: string | null; trimmed: boolean }
  | { type: 'handoff'; file: string }
  | { type: 'session_end' }

/** caspian's own model calls around a request — not the request itself. */
export type AuxPurpose = 'triage' | 'refine' | 'context' | 'handoff' | 'feedback' | 'other'

export type TranscriptEvent = Base & EventBody

/** A tool result is cut to this many characters; the original length is kept beside it. */
export const MAX_RESULT_CHARS = 4096

export function truncateResult(output: string): { output: string; truncatedFrom?: number } {
  if (output.length <= MAX_RESULT_CHARS) return { output }
  return { output: `${output.slice(0, MAX_RESULT_CHARS)}\n… [${output.length - MAX_RESULT_CHARS} more characters]`, truncatedFrom: output.length }
}

const TOOL_PROVIDER: Record<AgentId, Provider> = {
  'claude-code': 'anthropic',
  codex: 'openai',
  gemini: 'google',
  grok: 'xai',
  cursor: 'cursor',
  devin: 'cognition'
}

/** The model's maker when its name says (Cursor and Devin run several makers' models), else the
 *  tool's own. Claude Code on Bedrock/Vertex/Foundry is still Anthropic's model. */
export function providerOf(tool: AgentId, model: string | null | undefined): Provider {
  const m = (model ?? '').toLowerCase()
  if (/^(claude|opus|sonnet|haiku|fable)/.test(m)) return 'anthropic'
  if (/^(gpt|o\d|codex)/.test(m)) return 'openai'
  if (/^(gemini|flash|pro$)/.test(m)) return 'google'
  if (/^grok/.test(m)) return 'xai'
  return TOOL_PROVIDER[tool]
}

/** Untrusted line → event, or null when it isn't one (a torn last line, a newer schema). */
export function parseEvent(line: string): TranscriptEvent | null {
  try {
    const e = JSON.parse(line) as Partial<TranscriptEvent>
    return e && e.v === SCHEMA_VERSION && typeof e.type === 'string' && typeof e.seq === 'number' && typeof e.tool === 'string'
      ? (e as TranscriptEvent)
      : null
  } catch {
    return null
  }
}
