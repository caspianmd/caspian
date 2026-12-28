import { randomUUID } from 'crypto'
import { readJsonFileSync } from '../../../cli/src/jsonFile.js'
import { promises as fs } from 'fs'
import path from 'path'
import type { CodeFileContent, CodeFileRecord } from '../../../shared/types'

const CASPIAN_DIR = '.caspian'
const TRASH_DIR = path.join(CASPIAN_DIR, 'trash')

/** Windows can hold a lock on a path for anywhere from a moment (a handle not yet
 *  released by the OS cache, an iframe that only just navigated away) to several
 *  seconds (a sync client like OneDrive hashing/uploading it right after a change,
 *  a search indexer, Explorer itself showing the folder) — a plain `fs.rename` fails
 *  with EBUSY/EPERM for the whole span. Retrying with backoff rides out either case
 *  without the caller ever seeing it; anything that isn't EBUSY/EPERM (or the retries
 *  run out) propagates instead of failing silently — an operation that silently no-ops
 *  leaves the UI showing something that isn't really true anymore. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if ((code === 'EBUSY' || code === 'EPERM') && attempt < 10) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 150))
        continue
      }
      throw err
    }
  }
}

/** `renameWithRetry`, but for moving something into `.caspian/trash` specifically —
 *  ENOENT (already gone) is a no-op success there, not an error. */
async function renameToTrash(from: string, to: string): Promise<void> {
  try {
    await renameWithRetry(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
}
/** Relative paths cross the IPC boundary posix-style ('/'-separated) so the renderer can
 *  build a folder tree by splitting on '/' regardless of host OS. */
function toPosix(relPath: string): string {
  return relPath.split(path.sep).join('/')
}

function toOsRel(relPath: string): string {
  return relPath.split('/').join(path.sep)
}

async function walkFolders(root: string, dir: string, out: string[]): Promise<void> {
  const abs = path.join(root, dir)
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(abs, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name === CASPIAN_DIR || entry.name.startsWith('.')) continue
    const rel = path.join(dir, entry.name)
    if (isIgnoredVaultDir(rel, entry.name)) continue
    out.push(toPosix(rel))
    await walkFolders(root, rel, out)
  }
}

/** Extensions (and a few extensionless names) treated as viewable code/text for the
 *  explorer and file editor. An allowlist rather than "everything" — a vault is full of
 *  images, models and other binaries that must never show up as files to open. */
const CODE_EXTENSIONS = new Set([
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'json', 'jsonc', 'css', 'scss', 'sass', 'less',
  'html', 'htm', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc',
  'cpp', 'cxx', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'yml', 'yaml', 'toml',
  'ini', 'cfg', 'conf', 'sql', 'xml', 'svg', 'txt', 'csv', 'lua', 'r', 'dart', 'scala', 'gradle',
  'graphql', 'gql', 'proto', 'md', 'markdown'
])
const CODE_FILENAMES = new Set(['dockerfile', 'makefile'])
/** Folders whose contents are dependencies/build noise, never something to browse. */
const CODE_SKIP_DIRS = new Set(['node_modules'])
const MAX_CODE_FILES = 5000
/** The viewer shows at most this much of a file — bigger ones (minified bundles, lockfiles)
 *  would freeze the editor. */
const MAX_CODE_READ_BYTES = 1_000_000

/** Directories the vault never walks: dependency trees, and the read-only clone a "From a public
 *  repo" project keeps at `<project>/backend/repo` (hundreds of README/docs files that would
 *  otherwise flood the explorer). `rel` is OS-style, relative to the vault root. */
function isIgnoredVaultDir(rel: string, name: string): boolean {
  if (name === 'node_modules' || name === '__pycache__') return true
  return toPosix(rel).endsWith('/backend/repo')
}

/** A project's `Artefacts/` folder (main/canvas/artefacts.ts): files Copilot saved from a chat,
 *  kept exactly as written. Code mode lists it as plain files, like a cloned repo's docs. */
function isArtefactsDir(rel: string): boolean {
  const parts = toPosix(rel).split('/')
  return parts.length === 2 && parts[1] === 'Artefacts'
}

/** Inside a cloned repository (or Artefacts/), other doc formats are worth reading too. */
const REPO_EXTRA_EXTENSIONS = new Set(['mdx', 'rst'])
const MAX_REPO_CODE_FILES = 3000

/** A file inside a project's read-only repo clone (`<project>/backend/repo/…`). */
function isInRepo(relPath: string): boolean {
  return relPath.includes('/backend/repo/')
}

/** True for the read-only clone a "From a public repo" project keeps at `<project>/backend/repo`. */
function isRepoRoot(rel: string): boolean {
  return toPosix(rel).endsWith('/backend/repo')
}

function isCodeFileName(name: string, inRepo = false): boolean {
  const lower = name.toLowerCase()
  if (CODE_FILENAMES.has(lower)) return true
  const dot = lower.lastIndexOf('.')
  if (dot <= 0) return false
  const ext = lower.slice(dot + 1)
  return CODE_EXTENSIONS.has(ext) || (inRepo && REPO_EXTRA_EXTENSIONS.has(ext))
}

/** Lists a cloned repo's files for Code mode. It has its own budget — a big repo must not use up the
 *  vault-wide cap and starve every other project's files out of the list. */
async function walkRepoCode(root: string, dir: string, out: CodeFileRecord[], budget: { left: number }): Promise<void> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(path.join(root, dir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (budget.left <= 0) return
    if (entry.name.startsWith('.')) continue
    const rel = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!CODE_SKIP_DIRS.has(entry.name) && entry.name !== '__pycache__') await walkRepoCode(root, rel, out, budget)
    } else if (entry.isFile() && isCodeFileName(entry.name, true)) {
      try {
        const stat = await fs.stat(path.join(root, rel))
        out.push({ path: toPosix(rel), size: stat.size, mtime: stat.mtimeMs })
        budget.left--
      } catch {
        /* vanished between readdir and stat */
      }
    }
  }
}

async function walkCodeFiles(root: string, dir: string, out: CodeFileRecord[], budget: { main: number }, docsAsCode = false): Promise<void> {
  const abs = path.join(root, dir)
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(abs, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (budget.main >= MAX_CODE_FILES) return
    if (entry.name === CASPIAN_DIR || entry.name.startsWith('.')) continue
    const rel = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (CODE_SKIP_DIRS.has(entry.name) || entry.name === '__pycache__') continue
      // The cloned repo is hidden from the No-Code explorer (folder walk skips it), but Code mode
      // shows its files, read-only, on a budget of their own.
      if (isRepoRoot(rel)) await walkRepoCode(root, rel, out, { left: MAX_REPO_CODE_FILES })
      else await walkCodeFiles(root, rel, out, budget, docsAsCode || isArtefactsDir(rel))
    } else if (entry.isFile() && isCodeFileName(entry.name, docsAsCode)) {
      try {
        const stat = await fs.stat(path.join(root, rel))
        budget.main++
        out.push({ path: toPosix(rel), size: stat.size, mtime: stat.mtimeMs })
      } catch {
        /* vanished between readdir and stat */
      }
    }
  }
}

export class VaultManager {
  readonly vaultPath: string

  constructor(vaultPath: string) {
    this.vaultPath = vaultPath
  }

  async init(): Promise<void> {
    await fs.mkdir(path.join(this.vaultPath, CASPIAN_DIR), { recursive: true })
    await fs.mkdir(path.join(this.vaultPath, TRASH_DIR), { recursive: true })
  }

  /** Every folder in the vault (excluding `.caspian`), including empty ones. */
  async listFolders(): Promise<string[]> {
    const out: string[] = []
    await walkFolders(this.vaultPath, '', out)
    return out
  }

  /** Every viewable code/text file in the workbench (see `CODE_EXTENSIONS`). */
  async listCodeFiles(): Promise<CodeFileRecord[]> {
    const out: CodeFileRecord[] = []
    await walkCodeFiles(this.vaultPath, '', out, { main: 0 })
    return out
  }

  /** The path comes from the renderer, so it's re-validated rather than trusted: it has to
   *  stay inside the folder, avoid hidden/internal/dependency folders, and be a file
   *  `listCodeFiles` would list. Returns its absolute path, or null. */
  private codeFileAbs(relPath: string): string | null {
    const segments = relPath.split('/')
    const name = segments[segments.length - 1]
    if (
      segments.some((s) => !s || s === '..' || s.startsWith('.') || CODE_SKIP_DIRS.has(s)) ||
      !isCodeFileName(name, relPath.includes('/backend/repo/') || segments[1] === 'Artefacts')
    ) {
      return null
    }
    // Compare RESOLVED paths, so the check holds however the vault path was spelled (slashes, trailing slash).
    const rootAbs = path.resolve(this.vaultPath)
    const abs = path.resolve(rootAbs, toOsRel(relPath))
    return abs.startsWith(rootAbs + path.sep) ? abs : null
  }

  /** Content of one file for the editor. Null for a path `codeFileAbs` rejects, a missing
   *  file, or a binary one (NUL byte). `readOnly` for a cloned repo (`backend/repo`, which
   *  the project treats as read-only) and for a file too big to load whole. */
  async readCodeFile(relPath: string): Promise<CodeFileContent | null> {
    const abs = this.codeFileAbs(relPath)
    if (!abs) return null
    let handle: import('fs').promises.FileHandle | null = null
    try {
      handle = await fs.open(abs, 'r')
      const { size } = await handle.stat()
      const buf = Buffer.alloc(Math.min(size, MAX_CODE_READ_BYTES))
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
      const bytes = buf.subarray(0, bytesRead)
      if (bytes.includes(0)) return null
      const truncated = size > MAX_CODE_READ_BYTES
      return { path: relPath, content: bytes.toString('utf-8'), truncated, readOnly: truncated || isInRepo(relPath) }
    } catch {
      return null
    } finally {
      await handle?.close()
    }
  }

  /** Saves the editor's content over an existing file. Refuses read-only files (see
   *  `readCodeFile`) — the check is repeated here, never trusted from the renderer. */
  async writeCodeFile(relPath: string, content: string): Promise<void> {
    const abs = this.codeFileAbs(relPath)
    if (!abs || isInRepo(relPath)) throw new Error('This file can’t be edited.')
    const { size } = await fs.stat(abs)
    if (size > MAX_CODE_READ_BYTES) throw new Error('This file is too large to edit here.')
    await fs.writeFile(abs, content, 'utf-8')
  }

  async createFolder(relPath: string): Promise<void> {
    await fs.mkdir(this.explorerPathAbs(relPath), { recursive: true })
  }

  /** Metadata travels with its project but cannot be removed/renamed on its own.
   * Enforce this in the main process as well as hiding it in explorer listings. */
  private explorerPathAbs(relPath: string): string {
    const segments = relPath.replace(/\\/g, '/').split('/')
    if (segments.some((s) => s.toLowerCase() === CASPIAN_DIR)) {
      throw new Error('Caspian project metadata cannot be changed separately. Delete the entire project to remove it.')
    }
    const root = path.resolve(this.vaultPath)
    const abs = path.resolve(root, toOsRel(relPath))
    const rel = path.relative(root, abs)
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error('Choose a file or folder inside this workbench.')
    }
    return abs
  }

  /** Renames or moves a file/folder. */
  async movePath(fromRelPath: string, toRelPath: string): Promise<void> {
    const fromAbs = this.explorerPathAbs(fromRelPath)
    const toAbs = this.explorerPathAbs(toRelPath)
    await fs.mkdir(path.dirname(toAbs), { recursive: true })
    await renameWithRetry(fromAbs, toAbs)
  }

  /** Soft-delete a whole folder: moves it into .caspian/trash rather than unlinking it. */
  async deleteFolder(relPath: string): Promise<void> {
    const abs = this.explorerPathAbs(relPath)
    const trashName = `${Date.now()}-${path.basename(toOsRel(relPath))}`
    const trashPath = path.join(this.vaultPath, TRASH_DIR, trashName)
    await renameToTrash(abs, trashPath)
  }

  // -- .caspian-owned data ---------------------------------------------------

  async readJson<T>(relPath: string, fallback: T): Promise<T> {
    return readJsonFileSync<T>(path.join(this.vaultPath, CASPIAN_DIR, relPath)) ?? fallback
  }

  async writeJson(relPath: string, data: unknown): Promise<void> {
    const abs = path.join(this.vaultPath, CASPIAN_DIR, relPath)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    const tmp = `${abs}.${randomUUID()}.tmp`
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8')
    await renameWithRetry(tmp, abs)
  }
}
