import { promises as fs } from 'fs'
import path from 'path'
import { parse, stringify } from './frontmatter.js'
import { writeFileAtomic } from './paths.js'

/**
 * The project's memory: `memory/` in its store folder, one Markdown file per memory with YAML
 * frontmatter (what it is, who wrote it — the user, or which model on which tool), plus
 * `MEMORY.md`, an index of them all. The index is generated: rewritten after every write or
 * delete, and repaired whenever it's read and found out of step (a file edited or removed by
 * hand), so it always matches the folder.
 *
 * What fills it: the cheap model's refresh after each change keeps `decisions` and
 * `current-state` up to date; `notes` is the user's — imported from the old context file's
 * Notes, and never rewritten by a model. Any other .md dropped in the folder is a memory too.
 */

export type MemoryType = 'decision' | 'state' | 'note' | 'reference'
const TYPES: readonly MemoryType[] = ['note', 'decision', 'state', 'reference']

export interface Memory {
  /** The file's name without ".md" — also how commands refer to it. */
  name: string
  title: string
  description: string
  type: MemoryType
  author: 'user' | 'model'
  /** The model and tool that wrote it (author "model"). */
  model: string | null
  tool: string | null
  /** The session it was written in. */
  session: string | null
  created: string
  updated: string
  body: string
}

export const INDEX_FILE = 'MEMORY.md'
export const memoryDir = (projectDir: string): string => path.join(projectDir, 'memory')
const fileOf = (projectDir: string, name: string): string => path.join(memoryDir(projectDir), `${name}.md`)

/** "Current state!" → "current-state". */
export function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'memory'
  )
}

function fromFile(name: string, text: string): Memory {
  const { meta, body } = parse(text)
  const type = TYPES.includes(meta.type as MemoryType) ? (meta.type as MemoryType) : 'reference'
  return {
    name,
    title: meta.title || name,
    description: meta.description || body.split('\n').find((l) => l.trim())?.replace(/^[-#*\s]+/, '').slice(0, 100) || '',
    type,
    author: meta.author === 'model' ? 'model' : 'user',
    model: meta.model ?? null,
    tool: meta.tool ?? null,
    session: meta.session ?? null,
    created: meta.created ?? '',
    updated: meta.updated ?? meta.created ?? '',
    body
  }
}

function toFile(m: Memory): string {
  return stringify(
    {
      title: m.title,
      description: m.description,
      type: m.type,
      author: m.author,
      model: m.model,
      tool: m.tool,
      session: m.session,
      created: m.created,
      updated: m.updated
    },
    m.body
  )
}

/** Every memory, notes first, then decisions, state, references; by name within each. */
export async function listMemories(projectDir: string): Promise<Memory[]> {
  const names = (await fs.readdir(memoryDir(projectDir)).catch(() => [] as string[])).filter((n) => n.endsWith('.md') && n !== INDEX_FILE)
  const all = await Promise.all(
    names.map(async (n) => {
      const text = await fs.readFile(path.join(memoryDir(projectDir), n), 'utf-8').catch(() => null)
      return text === null ? null : fromFile(n.slice(0, -3), text)
    })
  )
  return all
    .filter((m): m is Memory => !!m)
    .sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || a.name.localeCompare(b.name))
}

export async function readMemory(projectDir: string, name: string): Promise<Memory | null> {
  const text = await fs.readFile(fileOf(projectDir, slug(name)), 'utf-8').catch(() => null)
  return text === null ? null : fromFile(slug(name), text)
}

/** Creates or replaces a memory (keeping its creation time), then the index. */
export async function writeMemory(
  projectDir: string,
  m: Omit<Memory, 'name' | 'created' | 'updated'> & { name?: string }
): Promise<Memory> {
  const name = slug(m.name ?? m.title)
  const before = await readMemory(projectDir, name)
  const now = new Date().toISOString()
  const memory: Memory = { ...m, name, created: before?.created || now, updated: now }
  await writeFileAtomic(fileOf(projectDir, name), toFile(memory))
  await syncIndex(projectDir)
  return memory
}

/** Removes a memory and its index line. False when there was none. */
export async function deleteMemory(projectDir: string, name: string): Promise<boolean> {
  const removed = await fs.rm(fileOf(projectDir, slug(name))).then(
    () => true,
    () => false
  )
  if (removed) await syncIndex(projectDir)
  return removed
}

const byWhom = (m: Memory): string => (m.author === 'user' ? 'yours' : `by ${m.model ?? 'a model'}${m.tool ? ` via ${m.tool}` : ''}`)

/** What MEMORY.md should say for `memories`. */
export function indexText(memories: readonly Memory[]): string {
  const lines = memories.map((m) => `- [${m.title}](${m.name}.md) — ${m.description || '(no description)'} _(${m.type}, ${byWhom(m)})_`)
  return `# Memory\n\nOne file per memory in this folder; this index is rewritten by caspian to match them.\n\n${lines.join('\n') || '_No memories yet._'}\n`
}

/** Rewrites MEMORY.md from the files when it doesn't already match; returns its text. */
export async function syncIndex(projectDir: string): Promise<string> {
  const want = indexText(await listMemories(projectDir))
  const file = path.join(memoryDir(projectDir), INDEX_FILE)
  const have = await fs.readFile(file, 'utf-8').catch(() => null)
  if (have !== want) await writeFileAtomic(file, want)
  return want
}
