import { importedContext } from '../imports/store.js'
import { readProjectInfo } from './paths.js'
import { latestHandoff } from './handoff.js'
import { listMemories, syncIndex } from './memory.js'

/**
 * The context block every tool run gets: the project's memory and where the last session left
 * off — within a token budget (config `contextBudgetTokens`), since it rides along on every
 * request. Filled in priority order, the last piece that fits cut short:
 *
 *   1. MEMORY.md, the index of every memory
 *   2. the user's notes, in full — authoritative
 *   3. the latest handoff (goals, decisions, files, open tasks)
 *   4. the other memories' text (decisions, current state, references)
 */

export const DEFAULT_BUDGET_TOKENS = 4000
const CHARS_PER_TOKEN = 4
/** A piece is only cut short if at least this much of it fits; otherwise it's left out. */
const MIN_PIECE_CHARS = 200

export interface Injection {
  text: string
  /** Roughly, at 4 characters a token. */
  tokens: number
  memories: number
  /** The handoff included (relative to the project folder), if any. */
  handoff: string | null
  /** Something didn't fit the budget. */
  trimmed: boolean
}

export async function buildInjection(projectDir: string, budgetTokens = DEFAULT_BUDGET_TOKENS): Promise<Injection> {
  const [index, memories, handoff] = await Promise.all([syncIndex(projectDir), listMemories(projectDir), latestHandoff(projectDir)])
  const pieces: { title: string; body: string }[] = []
  if (memories.length) pieces.push({ title: 'Memory index (MEMORY.md)', body: index.replace(/^# Memory\n\n[^\n]*\n\n/, '') })
  for (const m of memories.filter((m) => m.type === 'note')) pieces.push({ title: `${m.title} — the developer's notes, always respect these`, body: m.body })
  if (handoff) {
    const by = handoff.model ? `, summarized by ${handoff.model}` : ''
    pieces.push({ title: `Last handoff (${handoff.created.slice(0, 16).replace('T', ' ')}${by})`, body: handoff.body })
  }
  for (const m of memories.filter((m) => m.type !== 'note')) pieces.push({ title: `${m.title}${m.model ? ` (by ${m.model})` : ''}`, body: m.body })
  const project = await readProjectInfo(projectDir)
  const imported = project ? await importedContext(project.root, Math.max(0, budgetTokens * CHARS_PER_TOKEN - 500)) : ''
  if (imported) pieces.push({ title: 'Imported history and context', body: imported })
  if (!pieces.length) return { text: '', tokens: 0, memories: 0, handoff: null, trimmed: false }

  const header = `## Project memory\n\nShared memory from earlier work in this project, possibly by other AI tools and models.\n\n`
  let room = Math.max(0, budgetTokens * CHARS_PER_TOKEN - header.length)
  const out: string[] = []
  let trimmed = false
  let handoffIn = false
  for (const p of pieces) {
    const block = `### ${p.title}\n${p.body.trim()}\n\n`
    if (block.length <= room) {
      out.push(block)
      room -= block.length
      if (handoff && p.body === handoff.body) handoffIn = true
      continue
    }
    trimmed = true
    if (room >= MIN_PIECE_CHARS) {
      out.push(`${block.slice(0, room - 20)}\n… [trimmed]\n\n`)
      if (handoff && p.body === handoff.body) handoffIn = true
    }
    room = 0
  }
  const text = out.length ? header + out.join('') : ''
  return { text, tokens: Math.ceil(text.length / CHARS_PER_TOKEN), memories: memories.length, handoff: handoffIn ? handoff!.file : null, trimmed }
}
