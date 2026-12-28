import { promises as fs } from 'fs'
import path from 'path'
import { genId } from '../idgen'
import type { CopilotChatMessage } from '../../../shared/ipc'

export type { CopilotChatMessage }

/**
 * Copilot's chat transcript for one canvas — stored beside its version history at
 * `<dir>/versions/copilot-chat.json`, so it travels with that canvas's own folder like
 * everything else about it (renderer, versions, design-memory context). Covers every
 * turn, not just ones that changed the canvas: a question and its answer are a turn
 * here too, they just never touch `versions/`.
 */

const MAX_MESSAGES = 300
const chatPath = (dir: string): string => path.join(dir, 'versions', 'copilot-chat.json')

export async function readCopilotChat(dir: string): Promise<CopilotChatMessage[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(chatPath(dir), 'utf-8')) as unknown
    return Array.isArray(parsed) ? (parsed as CopilotChatMessage[]) : []
  } catch {
    return []
  }
}

async function write(dir: string, messages: CopilotChatMessage[]): Promise<void> {
  await fs.mkdir(path.dirname(chatPath(dir)), { recursive: true })
  await fs.writeFile(chatPath(dir), JSON.stringify(messages.slice(-MAX_MESSAGES), null, 2), 'utf-8')
}

export async function appendCopilotMessage(
  dir: string,
  msg: Omit<CopilotChatMessage, 'id' | 'at'>
): Promise<CopilotChatMessage> {
  const messages = await readCopilotChat(dir)
  const full: CopilotChatMessage = { id: genId(10), at: new Date().toISOString(), ...msg }
  messages.push(full)
  await write(dir, messages)
  return full
}

/** Mutates a proposal message in place once it's resolved (built, accepted, rejected,
 *  dismissed without building, or failed) — a no-op if `id` isn't found (e.g. chat was
 *  since cleared some other way). */
export async function updateCopilotMessage(dir: string, id: string, patch: Partial<CopilotChatMessage>): Promise<void> {
  const messages = await readCopilotChat(dir)
  const idx = messages.findIndex((m) => m.id === id)
  if (idx === -1) return
  messages[idx] = { ...messages[idx], ...patch }
  await write(dir, messages)
}

/** Adds a conversation exported from another AI tool to the end of a project's chat, behind a
 *  one-line heading. A no-op when that conversation (by import id) is already in the chat. */
export async function importCopilotConversation(
  dir: string,
  importId: string,
  title: string,
  provider: string,
  messages: { role: 'user' | 'assistant'; text: string; at?: string }[]
): Promise<number> {
  const chat = await readCopilotChat(dir)
  if (chat.some((m) => m.importedFrom === importId)) return 0
  const stamp = (at?: string): string => (at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : new Date().toISOString())
  const kept = messages.slice(-(MAX_MESSAGES - 1))
  const added: CopilotChatMessage[] = [
    { id: genId(10), role: 'assistant', kind: 'summary', importedFrom: importId, at: new Date().toISOString(),
      text: `Imported from ${provider}: "${title}"${kept.length < messages.length ? ` (the latest ${kept.length} of ${messages.length} messages)` : ''}.` },
    ...kept.map((m): CopilotChatMessage => ({ id: genId(10), role: m.role, text: m.text, at: stamp(m.at), importedFrom: importId, ...(m.role === 'assistant' ? { kind: 'answer' as const } : {}) }))
  ]
  await write(dir, [...chat, ...added])
  return kept.length
}
