import type { AgentId } from '../agents.js'
import { truncateResult, type EventBody } from './events.js'

/**
 * Tool output → transcript events. Each adapter is fed the tool's stdout one line at a time as it
 * arrives and returns the events that line completes; `finish` gets the run's final reply text
 * and adds the reply as an event if the stream didn't carry it.
 *
 * - Claude Code (`-p --output-format stream-json`): assistant text, tool calls and their results,
 *   and the exact model it ran (its init event / each message).
 * - Codex (`exec --json`): items — agent messages, shell commands with their output, file
 *   changes, MCP and web-search calls. It doesn't name the model.
 * - Everything else (Gemini, Cursor, Devin, Grok in caspian's use): only the final reply.
 */

export type StreamEvent = Extract<EventBody, { type: 'assistant' | 'tool_call' | 'tool_result' }>

export interface Adapter {
  feed(line: string): StreamEvent[]
  finish(finalText: string): StreamEvent[]
  /** The model the tool said it ran, once it has. */
  readonly model: string | undefined
}

const parse = (line: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(line) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const result = (callId: string, output: string, isError: boolean): StreamEvent => ({ type: 'tool_result', callId, isError, ...truncateResult(output) })

/** A tool result's content: a string, or blocks with text in them. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
      .filter(Boolean)
      .join('\n')
  }
  return content === undefined || content === null ? '' : JSON.stringify(content)
}

export function claudeAdapter(): Adapter {
  let model: string | undefined
  let saidSomething = false
  return {
    get model() {
      return model
    },
    feed(line) {
      const msg = parse(line)
      if (!msg) return []
      if (msg.type === 'system' && msg.subtype === 'init' && typeof msg.model === 'string') model = msg.model
      const message = msg.message as { model?: string; content?: unknown } | undefined
      if (typeof message?.model === 'string') model = message.model
      const blocks = Array.isArray(message?.content) ? (message!.content as Record<string, unknown>[]) : []
      const out: StreamEvent[] = []
      if (msg.type === 'assistant') {
        for (const b of blocks) {
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            out.push({ type: 'assistant', text: b.text })
            saidSomething = true
          } else if (b.type === 'tool_use') {
            out.push({ type: 'tool_call', callId: String(b.id ?? ''), name: String(b.name ?? 'tool'), input: b.input ?? {} })
          }
        }
      } else if (msg.type === 'user') {
        for (const b of blocks) {
          if (b.type === 'tool_result') out.push(result(String(b.tool_use_id ?? ''), resultText(b.content), b.is_error === true))
        }
      }
      return out
    },
    finish(finalText) {
      return !saidSomething && finalText.trim() ? [{ type: 'assistant', text: finalText }] : []
    }
  }
}

export function codexAdapter(): Adapter {
  /** Items whose call was already logged on item.started, so item.completed only adds the result. */
  const started = new Set<string>()
  let saidSomething = false
  const call = (item: Record<string, unknown>): StreamEvent | null => {
    const id = String(item.id ?? '')
    switch (item.type) {
      case 'command_execution':
        return { type: 'tool_call', callId: id, name: 'shell', input: { command: item.command } }
      case 'file_change':
        return { type: 'tool_call', callId: id, name: 'apply_patch', input: { changes: item.changes } }
      case 'mcp_tool_call':
        return { type: 'tool_call', callId: id, name: `mcp:${String(item.server ?? '')}/${String(item.tool ?? '')}`, input: item.arguments ?? {} }
      case 'web_search':
        return { type: 'tool_call', callId: id, name: 'web_search', input: { query: item.query } }
      default:
        return null
    }
  }
  const done = (item: Record<string, unknown>): StreamEvent | null => {
    const id = String(item.id ?? '')
    switch (item.type) {
      case 'command_execution': {
        const code = typeof item.exit_code === 'number' ? item.exit_code : null
        return result(id, String(item.aggregated_output ?? ''), item.status === 'failed' || (code !== null && code !== 0))
      }
      case 'file_change': {
        const changes = Array.isArray(item.changes) ? (item.changes as { path?: string; kind?: string }[]) : []
        return result(id, changes.map((c) => `${c.kind ?? 'update'} ${c.path ?? ''}`).join('\n'), item.status === 'failed')
      }
      case 'mcp_tool_call':
        return result(id, resultText((item.result as { content?: unknown } | undefined)?.content ?? item.error ?? ''), item.status === 'failed')
      case 'web_search':
        return result(id, '', false)
      default:
        return null
    }
  }
  return {
    model: undefined,
    feed(line) {
      const ev = parse(line)
      const item = ev?.item as Record<string, unknown> | undefined
      if (!ev || !item) return []
      const id = String(item.id ?? '')
      if (ev.type === 'item.started') {
        const c = call(item)
        if (!c) return []
        started.add(id)
        return [c]
      }
      if (ev.type !== 'item.completed') return []
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        saidSomething = true
        return [{ type: 'assistant', text: item.text }]
      }
      const out: StreamEvent[] = []
      if (!started.has(id)) {
        const c = call(item)
        if (c) out.push(c)
      }
      const r = done(item)
      if (r) out.push(r)
      return out
    },
    finish(finalText) {
      return !saidSomething && finalText.trim() ? [{ type: 'assistant', text: finalText }] : []
    }
  }
}

/** Tools that hand over only a final reply. */
export function plainAdapter(): Adapter {
  return {
    model: undefined,
    feed: () => [],
    finish: (finalText) => (finalText.trim() ? [{ type: 'assistant', text: finalText }] : [])
  }
}

export function adapterFor(tool: AgentId): Adapter {
  return tool === 'claude-code' ? claudeAdapter() : tool === 'codex' ? codexAdapter() : plainAdapter()
}
