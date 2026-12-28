import { app } from 'electron'
import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { promisify } from 'util'
import { genId } from '../idgen'
import { missingToolError, type RepoPrep } from '../../../shared/ipc'
import { checkRepoRequirements } from './repoRequirements'
import { adapterRuntime, analyzeRepo, type RepoAnalysis } from './repoAnalyze'
import { assessRepoFit } from './repoFit'

const execFileAsync = promisify(execFile)

/**
 * "From a public repo": validate the URL, shallow-clone it into a temp folder, analyze it, and
 * hold it (by an opaque id) until the user has reviewed it and the build copies it into the new
 * project's `backend/repo/`. Cloning never runs repo code (no hooks travel with a clone, no
 * submodules, no LFS smudge, no symlinks); running the repo only ever happens later, after the
 * user explicitly trusts it.
 */

/** Hosts a repo URL may point at. An allowlist, not "any URL": it keeps this from being a way to
 *  make the app fetch arbitrary internal/hostile addresses. */
const ALLOWED_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org'])
/** GitLab allows nested groups (group/subgroup/repo); the others are exactly owner/repo. */
const MAX_GITLAB_SEGMENTS = 6

const CLONE_TIMEOUT_MS = 180_000
/** Kept below the 200 MB cloud-backup cap so a project wrapping this repo can still be backed up. */
const MAX_REPO_BYTES = 150 * 1024 * 1024
const MAX_REPO_FILES = 20_000

const SEGMENT = /^[A-Za-z0-9._-]+$/

export interface ParsedRepoUrl {
  host: string
  /** `https://host/owner/repo` — no `.git`, no branch — what's shown and stored. */
  webUrl: string
  cloneUrl: string
  name: string
  branch: string | null
}

/** Accepts `https://github.com/owner/repo`, with or without `.git`, a `/tree/<branch>` suffix, or
 *  a missing scheme. Throws a friendly Error for anything else (ssh, file:, other hosts, userinfo,
 *  ports, odd characters). */
export function parseRepoUrl(input: string): ParsedRepoUrl {
  const raw = input.trim()
  if (!raw) throw new Error('Paste a repository URL first.')
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    throw new Error("That doesn't look like a repository URL.")
  }
  if (url.protocol !== 'https:') throw new Error('Only https:// repository URLs are supported.')
  if (url.username || url.password || url.port) throw new Error('Use a plain https URL, without credentials or a port.')
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(`Repositories can be cloned from ${[...ALLOWED_HOSTS].join(', ')}.`)
  }

  let segments = decodeURIComponent(url.pathname).split('/').filter(Boolean)
  // Pull a branch out of a UI link (/tree/<branch> on GitHub/Codeberg/Bitbucket-ish, /-/tree/<branch> on GitLab).
  let branch: string | null = null
  const treeAt = segments.findIndex((s, i) => s === 'tree' && i >= 2)
  if (treeAt !== -1) {
    branch = segments.slice(treeAt + 1).join('/') || null
    segments = segments.slice(0, treeAt)
    if (segments[segments.length - 1] === '-') segments.pop()
  }
  if (segments.length > 0) segments[segments.length - 1] = segments[segments.length - 1].replace(/\.git$/i, '')

  const max = host === 'gitlab.com' ? MAX_GITLAB_SEGMENTS : 2
  if (segments.length < 2 || segments.length > max) {
    throw new Error('Use the repository\'s own URL, like https://github.com/owner/repo.')
  }
  if (segments.some((s) => !SEGMENT.test(s) || s === '.' || s === '..' || s.startsWith('-'))) {
    throw new Error('That repository URL has characters Caspian can\'t use.')
  }
  if (branch !== null && (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-') || branch.includes('..'))) {
    throw new Error('That branch name has characters Caspian can\'t use.')
  }

  const pathPart = segments.join('/')
  return {
    host,
    webUrl: `https://${host}/${pathPart}`,
    cloneUrl: `https://${host}/${pathPart}.git`,
    name: segments[segments.length - 1],
    branch
  }
}

// ---- Temp storage ---------------------------------------------------------------------

const tempRoot = (): string => path.join(app.getPath('temp'), 'caspian-repos')

export interface PreparedRepo {
  id: string
  dir: string
  url: string
  branch: string
  commit: string
  name: string
  kind: RepoAnalysis['kind']
  /** The adapter's runtime: Python for a Python repo, Node.js for everything else. */
  adapter: 'python' | 'node'
  analysis: RepoAnalysis
}

const prepared = new Map<string, PreparedRepo>()

const rmTree = (p: string): Promise<void> =>
  fs.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)

export function getPreparedRepo(id: string): PreparedRepo | undefined {
  return prepared.get(id)
}

export async function discardPreparedRepo(id: string): Promise<void> {
  const repo = prepared.get(id)
  if (!repo) return
  prepared.delete(id)
  await rmTree(path.dirname(repo.dir))
}

/** At startup: anything left in the temp folder is from a session that never finished (the
 *  in-memory registry starts empty), so it can go. */
export async function sweepStaleRepos(): Promise<void> {
  await rmTree(tempRoot())
}

/** The prompt section that carries a repo's analysis into a build (and its cost estimate). */
export function repoSection(repo: PreparedRepo): string {
  return (
    `\n\n## The repository (already cloned to backend/repo/ — see section 2.9)\n\n` +
    `Source: ${repo.url} (${repo.branch} @ ${repo.commit.slice(0, 10)}).\n\n${repo.analysis.text}`
  )
}

async function dirStats(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0
  let files = 0
  async function walkDir(d: string): Promise<void> {
    for (const entry of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name)
      if (entry.isDirectory()) await walkDir(p)
      else if (entry.isFile()) {
        files++
        bytes += (await fs.stat(p)).size
        if (bytes > MAX_REPO_BYTES || files > MAX_REPO_FILES) return
      }
    }
  }
  await walkDir(dir)
  return { bytes, files }
}

async function git(args: string[], opts?: { cwd?: string; timeout?: number }): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: opts?.cwd,
    timeout: opts?.timeout ?? 30_000,
    maxBuffer: 4 * 1024 * 1024,
    // Never prompt (private/nonexistent repos must fail, not hang on a credential dialog), and
    // never fetch LFS blobs.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_LFS_SKIP_SMUDGE: '1' },
    windowsHide: true
  })
  return stdout.trim()
}

/** Clones and analyzes `input`, returning what the review screen shows. The clone stays in a temp
 *  folder, registered under `tempId`, until the build takes it or it's discarded. */
export async function prepareRepo(input: string): Promise<RepoPrep> {
  const parsed = parseRepoUrl(input)

  try {
    await git(['--version'], { timeout: 8000 })
  } catch {
    throw new Error(missingToolError('git', 'Cloning needs Git installed.'))
  }

  const id = genId(10)
  const holder = path.join(tempRoot(), id)
  const dir = path.join(holder, 'repo')
  await fs.mkdir(holder, { recursive: true })

  try {
    await git(
      [
        'clone', '--depth', '1', '--single-branch', '--no-tags',
        '--config', 'core.symlinks=false',
        ...(parsed.branch ? ['--branch', parsed.branch] : []),
        '--', parsed.cloneUrl, dir
      ],
      { timeout: CLONE_TIMEOUT_MS }
    )
  } catch (err) {
    await rmTree(holder)
    const e = err as { killed?: boolean; stderr?: string; message?: string }
    if (e.killed) throw new Error('Cloning took too long. Check the URL and your connection, then try again.')
    const detail = `${e.stderr ?? ''} ${e.message ?? ''}`
    // The branch check must come first: git's missing-branch message also contains "not found".
    if (/remote branch .* not found|couldn't find remote ref/i.test(detail)) {
      throw new Error("That branch doesn't exist in the repository.")
    }
    if (/not found|could not read|authentication|access denied|repository .* not|does not exist|403|404/i.test(detail)) {
      throw new Error("Couldn't clone that repository — it may be private, misspelled, or not public.")
    }
    throw new Error(`Could not clone the repository: ${(e.stderr ?? e.message ?? 'unknown error').trim().split('\n').pop()}`)
  }

  try {
    const commit = await git(['rev-parse', 'HEAD'], { cwd: dir })
    const branch = parsed.branch ?? (await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir }).catch(() => 'HEAD'))
    // Only the working tree is wanted: drop the history (and any hooks/config with it).
    await rmTree(path.join(dir, '.git'))

    const { bytes, files } = await dirStats(dir)
    if (bytes > MAX_REPO_BYTES || files > MAX_REPO_FILES) {
      throw new Error(
        `This repository is too large to set up (limit ${MAX_REPO_BYTES / (1024 * 1024)} MB / ${MAX_REPO_FILES.toLocaleString()} files).`
      )
    }

    const analysis = await analyzeRepo(dir, parsed.name)
    const requirements = await checkRepoRequirements(dir)
    prepared.set(id, { id, dir, url: parsed.webUrl, branch, commit, name: parsed.name, kind: analysis.kind, adapter: adapterRuntime(analysis.kind), analysis })
    return {
      tempId: id,
      name: parsed.name,
      url: parsed.webUrl,
      host: parsed.host,
      branch,
      commit,
      kind: analysis.kind,
      fileCount: analysis.fileCount,
      sizeBytes: analysis.sizeBytes,
      readmeExcerpt: analysis.readmeExcerpt,
      defaultGoal: `Build a clear, friendly UI for ${parsed.name} that exposes what it does for a user.`,
      requirements,
      fit: await assessRepoFit(dir, analysis.kind, requirements, { fileCount: analysis.fileCount, sizeBytes: analysis.sizeBytes })
    }
  } catch (err) {
    await rmTree(holder)
    throw err
  }
}
