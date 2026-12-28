import { spawnSync } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'

/**
 * What caspian knows about the folder it's run in — enough for the triage pass to resolve
 * "it"/"the login page" and size a change, and for the pre-flight estimate to know how big
 * the files an agent will read tend to be. Cheap: git metadata, a file listing with sizes,
 * and the head of the repo's own instruction/readme files. No file contents beyond that.
 */

export interface RepoInfo {
  root: string
  isGit: boolean
  branch?: string
  fileCount: number
  /** Roughly how many tokens the whole tracked tree is (text files under 1 MB). */
  totalTokens: number
  /** Average tokens per such file. */
  avgFileTokens: number
  /** Prompt-ready summary for the triage pass. */
  background: string
}

export const CHARS_PER_TOKEN = 4
const MAX_FILES_STATTED = 20_000
const MAX_FILE_BYTES = 1_000_000
const DOC_CHARS = 3000
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'target', 'vendor', '__pycache__', '.venv', 'venv'])
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|icns|pdf|zip|gz|tgz|tar|7z|exe|dll|so|dylib|bin|woff2?|ttf|otf|mp[34]|mov|wav|glb|gltf|wasm|lock)$/i
const DOC_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', 'README.md']

function git(cwd: string, args: string[]): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  return r.status === 0 ? r.stdout : null
}

async function walk(root: string, limit: number): Promise<string[]> {
  const out: string[] = []
  const queue = ['']
  while (queue.length && out.length < limit) {
    const rel = queue.shift()!
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) queue.push(child)
      } else if (e.isFile()) {
        out.push(child)
        if (out.length >= limit) break
      }
    }
  }
  return out
}

/** The top-level entries, folders marked with a trailing slash. */
function topLevel(files: string[]): string[] {
  const seen = new Set<string>()
  for (const f of files) {
    const slash = f.indexOf('/')
    seen.add(slash === -1 ? f : f.slice(0, slash + 1))
  }
  return [...seen].sort()
}

export async function inspectRepo(cwd: string): Promise<RepoInfo> {
  const gitRoot = git(cwd, ['rev-parse', '--show-toplevel'])?.trim()
  const root = gitRoot ? path.resolve(gitRoot) : cwd
  const isGit = !!gitRoot

  const listed = isGit ? (git(root, ['ls-files', '-z']) ?? '').split('\0').filter(Boolean) : await walk(root, MAX_FILES_STATTED)
  const textFiles = listed.filter((f) => !BINARY_EXT.test(f))

  let totalBytes = 0
  let counted = 0
  await Promise.all(
    textFiles.slice(0, MAX_FILES_STATTED).map(async (f) => {
      try {
        const st = await fs.stat(path.join(root, f))
        if (st.size <= MAX_FILE_BYTES) {
          totalBytes += st.size
          counted++
        }
      } catch {
        /* deleted but still tracked, or unreadable */
      }
    })
  )
  // Files past the stat cap count at the average of the ones that were measured.
  const avgBytes = counted ? totalBytes / counted : 0
  const totalTokens = Math.round((totalBytes + avgBytes * Math.max(0, textFiles.length - MAX_FILES_STATTED)) / CHARS_PER_TOKEN)
  const avgFileTokens = Math.round(avgBytes / CHARS_PER_TOKEN)

  const branch = isGit ? git(root, ['branch', '--show-current'])?.trim() || undefined : undefined
  const status = isGit ? (git(root, ['status', '--short']) ?? '').split('\n').filter(Boolean) : []

  const parts: string[] = [`## Repository\n\nFolder: ${path.basename(root)}${branch ? ` (git branch ${branch})` : isGit ? ' (git)' : ' (not a git repo)'}`]
  parts.push(`${listed.length} files. Top level: ${topLevel(listed).slice(0, 60).join(', ')}`)
  if (status.length) {
    parts.push(`Uncommitted changes:\n${status.slice(0, 30).join('\n')}${status.length > 30 ? `\n… and ${status.length - 30} more` : ''}`)
  }
  for (const doc of DOC_FILES) {
    const text = await fs.readFile(path.join(root, doc), 'utf-8').catch(() => null)
    if (!text?.trim()) continue
    const head = text.length > DOC_CHARS ? `${text.slice(0, DOC_CHARS)}\n…(truncated)` : text
    parts.push(`## ${doc} (start)\n\n${head.trim()}`)
  }

  return { root, isGit, branch, fileCount: listed.length, totalTokens, avgFileTokens, background: parts.join('\n\n') + '\n\n' }
}
