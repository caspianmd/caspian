import type { AgentId } from '../agents.js'
import type { Turn } from '../sessions.js'
import type { TranscriptEvent } from './events.js'

/**
 * Reading transcripts back: which models were used, how often and when (`caspian usage`), and a
 * session's requests and replies as turns again (`caspian resume`).
 */

export interface ModelUse {
  tool: AgentId
  provider: string
  /** "default" when the tool ran its own default and didn't say which. */
  model: string
  /** Requests run on it. */
  runs: number
  /** caspian's own calls on it: triage, refine, memory refresh, handoffs… */
  aux: number
  inputTokens: number
  outputTokens: number
  sessions: number
  first: string
  last: string
}

/** Every tool/model used across `sessions` (each a transcript's events), most used first. */
export function modelUsage(sessions: readonly (readonly TranscriptEvent[])[]): ModelUse[] {
  const byKey = new Map<string, ModelUse & { ids: Set<string> }>()
  for (const events of sessions) {
    for (const e of events) {
      if (e.type !== 'run_end' && e.type !== 'aux_call') continue
      const model = e.model ?? 'default'
      const key = `${e.tool}/${model}`
      let u = byKey.get(key)
      if (!u) {
        u = { tool: e.tool, provider: e.provider, model, runs: 0, aux: 0, inputTokens: 0, outputTokens: 0, sessions: 0, first: e.ts, last: e.ts, ids: new Set() }
        byKey.set(key, u)
      }
      if (e.type === 'run_end') u.runs++
      else u.aux++
      u.inputTokens += e.usage?.inputTokens ?? 0
      u.outputTokens += e.usage?.outputTokens ?? 0
      u.ids.add(e.sessionId)
      if (e.ts < u.first) u.first = e.ts
      if (e.ts > u.last) u.last = e.ts
    }
  }
  return [...byKey.values()]
    .map(({ ids, ...u }) => ({ ...u, sessions: ids.size }))
    .sort((a, b) => b.runs - a.runs || b.aux - a.aux || b.last.localeCompare(a.last))
}

/** A transcript's requests as turns: the request, the replies, where it ran, what it changed.
 *  Requests that never ran (cancelled at pre-flight) are left out. */
export function turnsFromEvents(events: readonly TranscriptEvent[]): Turn[] {
  const turns: Turn[] = []
  let request: string | null = null
  let replies: string[] = []
  for (const e of events) {
    if (e.type === 'user') {
      request = e.text
      replies = []
    } else if (e.type === 'assistant' && request !== null) {
      replies.push(e.text)
    } else if (e.type === 'run_end' && request !== null) {
      if (e.ok) turns.push({ request, answer: replies.join('\n\n'), agent: e.tool, model: e.model ?? undefined, files: e.files, at: e.ts })
      request = null
    }
  }
  return turns
}
