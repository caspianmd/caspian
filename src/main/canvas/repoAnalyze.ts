import { promises as fs } from 'fs'
import path from 'path'
import { isCompiledKind, planRepoBuild } from './repoBuild'

/**
 * A quick, bounded read of a freshly cloned repository: which runtime it needs (Python or
 * Node.js), how big it is, and a compact text summary — file tree, README, manifests, likely
 * entry points — that goes into the build prompt so the model can write a UI and a thin adapter
 * around what the repo REALLY offers instead of guessing. Nothing here executes repo code.
 */

export type RepoKind = 'python' | 'node' | 'go' | 'rust' | 'java'

/** The adapter Caspian writes around a repo is always Python or Node.js; Go, Rust and Java repos get a Node adapter
 *  that starts the program Caspian compiled. */
export const adapterRuntime = (kind: RepoKind): 'python' | 'node' => (kind === 'python' ? 'python' : 'node')

export interface RepoAnalysis {
  kind: RepoKind
  fileCount: number
  sizeBytes: number
  /** The prompt-ready summary (bounded). */
  text: string
  /** A short README excerpt for the review screen. */
  readmeExcerpt: string
}

/** Never descended into — dependencies, build output and VCS/tool folders. */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', 'vendor', 'coverage',
  '__pycache__', '.venv', 'venv', 'env', '.tox', '.mypy_cache', '.pytest_cache', '.next', '.nuxt',
  '.idea', '.vscode', '.gradle'
])

const PYTHON_MANIFESTS = ['requirements.txt', 'pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile']
const COMPILED_MANIFESTS = ['go.mod', 'go.sum', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts']
const OTHER_LANGUAGES: [string, string][] = [
  ['Gemfile', 'Ruby'],
  ['composer.json', 'PHP']
]
const ENTRY_CANDIDATES = [
  'app.py', 'main.py', 'server.py', 'run.py', 'cli.py', 'manage.py', 'wsgi.py', 'asgi.py', '__main__.py',
  'index.js', 'server.js', 'app.js', 'main.js', 'cli.js', 'index.mjs', 'server.ts', 'index.ts',
  'main.go', 'main.rs', 'Main.java', 'Application.java'
]

const MAX_TREE_LINES = 160
const MAX_TREE_DEPTH = 3
const MAX_README_CHARS = 8000
const MAX_MANIFEST_CHARS = 4000
const MAX_ENTRY_CHARS = 3000
const MAX_ENTRY_FILES = 3

interface FileInfo {
  rel: string
  size: number
}

async function walk(root: string, dir: string, out: FileInfo[], stats: { files: number; bytes: number }): Promise<void> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(path.join(root, dir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(root, rel, out, stats)
    } else if (entry.isFile()) {
      const size = (await fs.stat(path.join(root, rel)).catch(() => null))?.size ?? 0
      stats.files++
      stats.bytes += size
      out.push({ rel, size })
    }
  }
}

async function readText(root: string, rel: string, maxChars: number): Promise<string | null> {
  try {
    const buf = await fs.readFile(path.join(root, rel))
    if (buf.includes(0)) return null // binary
    const text = buf.toString('utf-8')
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(truncated)` : text
  } catch {
    return null
  }
}

function treeLines(files: FileInfo[]): string {
  // Directories first-level summary + files, depth-limited so a huge repo stays readable.
  const shown = new Set<string>()
  for (const f of files) {
    const parts = f.rel.split('/')
    if (parts.length <= MAX_TREE_DEPTH) shown.add(f.rel)
    else shown.add(`${parts.slice(0, MAX_TREE_DEPTH).join('/')}/…`)
  }
  const lines = [...shown].sort()
  const clipped = lines.slice(0, MAX_TREE_LINES)
  if (lines.length > clipped.length) clipped.push(`… ${lines.length - clipped.length} more paths`)
  return clipped.join('\n')
}

/** Analyzes `dir` (the cloned repo root). Throws a user-readable Error for repos Caspian can't set
 *  up (no Python or Node.js code). `displayName` is the repo's name, for the summary header. */
export async function analyzeRepo(dir: string, displayName: string): Promise<RepoAnalysis> {
  const files: FileInfo[] = []
  const stats = { files: 0, bytes: 0 }
  await walk(dir, '', files, stats)

  const rootNames = new Set(files.filter((f) => !f.rel.includes('/')).map((f) => f.rel))
  const count = (exts: string[]): number => files.filter((f) => exts.some((e) => f.rel.toLowerCase().endsWith(e))).length
  const pyFiles = count(['.py'])
  const jsFiles = count(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])
  const hasPyManifest = PYTHON_MANIFESTS.some((m) => rootNames.has(m))
  const hasPackageJson = rootNames.has('package.json')

  let kind: RepoKind | null = null
  // A compiled program's root manifest wins over a package.json (which in Go/Rust/Java repos is just the frontend's).
  if (rootNames.has('go.mod')) kind = 'go'
  else if (rootNames.has('Cargo.toml')) kind = 'rust'
  else if (rootNames.has('pom.xml') || rootNames.has('build.gradle') || rootNames.has('build.gradle.kts')) kind = 'java'
  else if (hasPackageJson && !hasPyManifest) kind = 'node'
  else if (hasPyManifest && !hasPackageJson) kind = 'python'
  else if (hasPackageJson && hasPyManifest) kind = pyFiles >= jsFiles ? 'python' : 'node'
  else if (pyFiles > 0 && pyFiles >= jsFiles) kind = 'python'
  else if (jsFiles > 0) kind = 'node'

  if (!kind) {
    const other = OTHER_LANGUAGES.find(([manifest]) => rootNames.has(manifest))
    throw new Error(
      other
        ? `This looks like a ${other[1]} project. Caspian can currently set up Python, Node.js, Go, Rust and Java repositories.`
        : "Couldn't find Python, Node.js, Go, Rust or Java code in this repository, which is all Caspian can set up for now."
    )
  }

  const sections: string[] = [
    `Name: ${displayName}`,
    `Language: ${{ python: 'Python', node: 'Node.js', go: 'Go', rust: 'Rust', java: 'Java' }[kind]}   |   ${stats.files} files, ${(stats.bytes / 1e6).toFixed(1)} MB`,
    '',
    '### File tree (depth-limited)',
    treeLines(files)
  ]

  // Compiled kinds: say exactly what Caspian builds and where the result lands, so the adapter can start it.
  const build = await planRepoBuild(dir, kind, displayName)
  if (isCompiledKind(kind)) {
    sections.push('', '### Build (done by Caspian before the adapter runs)', build ? build.describe : 'No buildable program was found in this repository.')
  }

  const readmeName = [...rootNames].find((n) => /^readme(\.(md|markdown|rst|txt))?$/i.test(n))
  const readme = readmeName ? await readText(dir, readmeName, MAX_README_CHARS) : null
  if (readme) sections.push('', `### ${readmeName}`, readme)

  const manifests = [
    'package.json', ...PYTHON_MANIFESTS, ...COMPILED_MANIFESTS.filter((m) => m !== 'go.sum'), 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'Makefile', '.env.example'
  ].filter((n) => rootNames.has(n))
  for (const name of manifests) {
    const text = await readText(dir, name, MAX_MANIFEST_CHARS)
    if (text) sections.push('', `### ${name}`, text)
  }

  // Likely entry points: root first, then one level down (src/, app/, a package folder).
  const entries = files
    .filter((f) => ENTRY_CANDIDATES.includes(f.rel.split('/').pop() ?? '') && f.rel.split('/').length <= 2)
    .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length)
    .slice(0, MAX_ENTRY_FILES)
  for (const e of entries) {
    const text = await readText(dir, e.rel, MAX_ENTRY_CHARS)
    if (text) sections.push('', `### ${e.rel} (entry point)`, text)
  }

  return {
    kind,
    fileCount: stats.files,
    sizeBytes: stats.bytes,
    text: sections.join('\n'),
    readmeExcerpt: (readme ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
  }
}
