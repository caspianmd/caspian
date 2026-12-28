import { createHash } from 'node:crypto'
import path from 'node:path'
import type { ImportedMessage, ImportItem } from './types.js'

type Obj = Record<string, unknown>
const obj = (x: unknown): Obj => x && typeof x === 'object' && !Array.isArray(x) ? x as Obj : {}
const str = (x: unknown): string => typeof x === 'string' ? x : ''
export const normalized = (s: string): string => s.replace(/\r\n?/g, '\n').trim()
export const digest = (s: string): string => createHash('sha256').update(s).digest('hex')
export function textOf(x: unknown): string {
  if (typeof x === 'string') return x
  if (Array.isArray(x)) return x.map(textOf).filter(Boolean).join('\n')
  const o = obj(x)
  // Only visible text. Never import tool invocations, reasoning, or attachment bytes.
  if (o.thought === true || /tool|thinking|reasoning|image|audio|file/.test(str(o.type))) return ''
  return str(o.text) || (o.parts ? textOf(o.parts) : '')
}
function message(x: unknown): ImportedMessage | null {
  const o = obj(x)
  if (o.channel === 'analysis' || obj(o.metadata).is_visually_hidden_from_conversation === true || (o.recipient && o.recipient !== 'all')) return null
  const role = str(o.role) || str(obj(o.author).role) || str(o.sender) || str(o.type)
  const mapped = /^(human|user)$/.test(role) ? 'user' : /^(assistant|model|gemini|bot|grok)$/.test(role) ? 'assistant' : null
  const text = normalized(str(o.text) || textOf(o.content) || textOf(o.parts) || str(o.message))
  if (!mapped || !text) return null
  return { role: mapped, text, ...(typeof o.timestamp === 'string' ? { at: o.timestamp } : {}) }
}
function history(messages: unknown[], title: string, provider: string, source: string, nativeId = ''): ImportItem | null {
  const visible = messages.map(message).filter((x): x is ImportedMessage => !!x)
  if (!visible.length) return null
  // A stable first exchange also identifies exports moved to another directory and growing logs.
  const identity = nativeId || JSON.stringify(visible.slice(0, 2).map(({ role, text }) => ({ role, text })))
  return { id: digest(`history:${provider}:${identity}`), kind: 'history', title: title || visible[0].text.slice(0, 70), provider, source, messages: visible }
}
function chatGPT(o: Obj): unknown[] {
  const mapping = obj(o.mapping)
  const chain: unknown[] = []
  const visited = new Set<string>()
  let node = str(o.current_node)
  if (!node) {
    // Old exports can omit current_node. Choose the most recently created leaf.
    node = Object.keys(mapping).filter((k) => !(obj(mapping[k]).children as unknown[] | undefined)?.length)
      .sort((a, b) => Number(obj(obj(mapping[b]).message).create_time || 0) - Number(obj(obj(mapping[a]).message).create_time || 0))[0] || ''
  }
  while (node && !visited.has(node)) {
    visited.add(node)
    const n = obj(mapping[node])
    if (n.message) chain.unshift(n.message)
    node = str(n.parent)
  }
  return chain
}

/** Normalize only recognized conversation shapes; unfamiliar JSON is reported, never stringified. */
export function parseJsonExport(data: unknown, source: string): ImportItem[] {
  const label = path.basename(source, path.extname(source))
  const parse = (value: unknown): ImportItem[] => {
    const o = obj(value)
    if (o.mapping) {
      const item = history(chatGPT(o), str(o.title), 'ChatGPT', source, str(o.id) || str(o.conversation_id))
      return item ? [item] : []
    }
    // Claude exports, Gemini CLI sessions, OpenAI/Anthropic API messages, Grok exports,
    // and most other tools' portable message-array exports.
    const nested = obj(o.conversation)
    const rows = o.chat_messages ?? o.messages ?? o.responses ?? o.turns ?? o.chunkedPrompts ?? o.history ?? nested.messages ?? nested.responses
    if (Array.isArray(rows)) {
      const expanded = rows.flatMap((r) => {
        const outer = obj(r)
        const row = outer.response && typeof outer.response === 'object' && outer.prompt === undefined ? obj(outer.response) : outer
        const response = obj(row.response)
        if (typeof row.isHuman === 'boolean') return [{ role: row.isHuman ? 'user' : 'assistant', content: row.message ?? row.text }]
        if (row.prompt !== undefined && (row.response !== undefined || row.answer !== undefined)) return [
          { role: 'user', content: row.prompt }, { role: 'assistant', content: response.text ?? row.response ?? row.answer }
        ]
        return [row]
      })
      const provider = o.chat_messages ? 'Claude' : o.projectHash || o.sessionId && rows.some((r) => obj(r).type === 'gemini') ? 'Gemini CLI' : expanded.some((r) => typeof obj(r).isHuman === 'boolean') || o.responses ? 'Grok' : 'Chat export'
      const item = history(expanded, str(o.title) || str(o.name) || str(nested.title) || label, provider, source, str(o.uuid) || str(o.sessionId) || str(o.conversationId) || str(o.id) || str(nested.id))
      return item ? [item] : []
    }
    for (const key of ['conversations', 'chats', 'data', 'chatHistory']) {
      if (Array.isArray(o[key])) return (o[key] as unknown[]).flatMap(parse)
    }
    if (Array.isArray(value)) {
      if (value.some((r) => message(r))) {
        const item = history(value, label, 'Chat export', source)
        return item ? [item] : []
      }
      return value.flatMap(parse)
    }
    return []
  }
  return parse(data)
}

export function parseJsonLines(raw: string, source: string): { items: ImportItem[]; warnings: string[] } {
  const warnings: string[] = []
  const rows: Obj[] = []
  for (const [i, line] of raw.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    try { rows.push(obj(JSON.parse(line))) }
    catch { warnings.push(`${path.basename(source)}: skipped invalid JSON on line ${i + 1}.`) }
  }
  let provider = 'CLI transcript'
  let nativeId = ''
  let messages: unknown[] = []
  if (rows.some((r) => r.type === 'session_meta' || r.type === 'response_item')) {
    provider = 'Codex'
    nativeId = str(obj(rows.find((r) => r.type === 'session_meta')?.payload).id)
    const responseItems = rows.filter((r) => r.type === 'response_item' && obj(r.payload).type === 'message').map((r) => r.payload)
    messages = responseItems.length ? responseItems : rows.filter((r) => r.type === 'event_msg').map((r) => {
      const p = obj(r.payload)
      return { role: p.type === 'user_message' ? 'user' : p.type === 'agent_message' ? 'assistant' : '', text: p.message }
    })
  } else if (rows.some((r) => r.projectHash || r.$set || r.$patch)) {
    provider = 'Gemini CLI'
    nativeId = str(rows.find((r) => r.sessionId)?.sessionId)
    let current: Obj[] = []
    for (const row of rows) {
      if (row.$set) {
        const set = obj(row.$set)
        if (Array.isArray(set.messages)) current = set.messages.map(obj)
      } else if (row.$rewindTo) {
        const at = current.findIndex((m) => m.id === row.$rewindTo)
        if (at >= 0) current = current.slice(0, at + 1)
      } else if (row.$patch) {
        const patch = obj(row.$patch)
        const updates = Array.isArray(patch.updates) ? patch.updates.map(obj) : [patch]
        for (const update of updates) {
          const at = current.findIndex((m) => m.id === update.id)
          if (at >= 0 && update.content !== undefined) current[at] = { ...current[at], content: update.content }
        }
        if (Array.isArray(patch.removeIds)) current = current.filter((m) => !(patch.removeIds as unknown[]).includes(m.id))
        if (Array.isArray(patch.orderIds)) {
          const byId = new Map(current.map((m) => [m.id, m]))
          current = (patch.orderIds as unknown[]).map((id) => byId.get(id)).filter((m): m is Obj => !!m)
        }
      } else if (row.type === 'user' || row.type === 'gemini') current.push(row)
    }
    messages = current
  } else {
    if (rows.some((r) => r.sessionId && r.message)) provider = 'Claude Code'
    else if (rows.some((r) => r.v && r.sessionId)) provider = 'Caspian CLI'
    nativeId = str(rows.find((r) => r.sessionId)?.sessionId)
    messages = rows.filter((r) => !r.isSidechain).map((r) => r.message && typeof r.message === 'object' ? r.message : r)
  }
  const item = history(messages, path.basename(source, path.extname(source)), provider, source, nativeId)
  return { items: item ? [item] : [], warnings }
}

export function parseTextExport(raw: string, source: string): ImportItem[] {
  const content = normalized(raw)
  if (!content) return []
  const base = path.basename(source)
  const skill = /^skill\.md$/i.test(base)
  const name = content.match(/^name:\s*["']?([^\r\n"']+)/m)?.[1]?.trim() || path.basename(path.dirname(source))
  return [{ id: digest(`${skill ? 'skill' : 'context'}:${content}`), kind: skill ? 'skill' : 'context', title: skill ? name : base,
    provider: skill ? 'Skill file' : 'Markdown / text', source, content, ...(skill ? { skillName: name } : {}) }]
}
