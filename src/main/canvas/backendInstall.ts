import { exec, execFile } from 'child_process'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { promisify } from 'util'
import { missingToolError } from '../../../shared/ipc'
import { logEvent } from '../debugLog'
import { repoBuildNeeded, runRepoBuild } from './repoBuild'

const execAsync = promisify(exec)

/** Progress callback type for installation progress updates. */
export type InstallProgress = (stage: string, message?: string) => void

/** Install npm dependencies for a canvas's backend. */
export async function installBackendDeps(
  backendDir: string,
  onProgress?: InstallProgress
): Promise<void> {
  onProgress?.('installing', 'Checking for npm...')

  // Check if npm is available
  try {
    await execAsync('npm --version', { timeout: 5000 })
  } catch {
    throw new Error(missingToolError('node', 'Backend dependencies need Node.js installed.'))
  }

  onProgress?.('installing', 'Installing dependencies...')

  // Set up environment for Electron-compatible native modules
  const electronVersion = process.versions.electron || process.version
  const env = {
    ...process.env,
    npm_config_runtime: 'electron',
    npm_config_target: electronVersion,
    npm_config_disturl: 'https://electronjs.org/headers',
    npm_config_target_arch: process.arch
  }

  // Run npm install
  try {
    await npmInstall(backendDir, '--omit=dev', env, 300000) // 5 minute timeout
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    throw new Error(`Failed to install backend dependencies: ${message}`)
  }

  // A cloned repository (see repoClone.ts) keeps its own dependency tree inside backend/repo.
  await installRepoNodeDeps(backendDir, env, onProgress)
  // A Go / Rust / Java repository is compiled into backend/bin/ (see repoBuild.ts).
  if (await repoBuildNeeded(backendDir)) await runRepoBuild(backendDir, onProgress)

  // Write .gitignore to exclude node_modules
  onProgress?.('installing', 'Configuring...')
  await ensureGitignore(backendDir, ['node_modules/'])

  onProgress?.('installing', 'Installation complete')
}

/** `npm install` for a backend. It first targets Electron's ABI (a backend runs on Electron's own Node), which suits
 *  native modules built per-ABI. Modules that ship N-API prebuilds (sqlite3, sharp, ...) break under that setting —
 *  their prebuilt lookup reads the Electron version as an N-API version and falls back to compiling, which needs a
 *  C++ toolchain most machines lack. N-API binaries are ABI-stable across Node and Electron, so the retry installs
 *  with plain settings and gets the prebuilt binary. */
async function npmInstall(cwd: string, args: string, electronEnv: NodeJS.ProcessEnv, timeout: number): Promise<void> {
  const opts = { cwd, timeout, maxBuffer: 32 * 1024 * 1024 }
  try {
    await execAsync(`npm install ${args}`.trim(), { ...opts, env: electronEnv })
  } catch (first) {
    const plain = { ...process.env }
    for (const k of ['npm_config_runtime', 'npm_config_target', 'npm_config_disturl', 'npm_config_target_arch']) delete plain[k]
    logEvent('INSTALL retry', `npm install ${args} in ${cwd} failed under Electron settings; retrying with plain settings. ${first instanceof Error ? first.message.slice(0, 500) : first}`)
    await execAsync(`npm install ${args}`.trim(), { ...opts, env: plain })
  }
}

/** Where a "From a public repo" project keeps the cloned repository, inside its backend folder. */
export const REPO_DIRNAME = 'repo'

async function installRepoNodeDeps(
  backendDir: string,
  env: NodeJS.ProcessEnv,
  onProgress?: InstallProgress
): Promise<void> {
  const repoDir = path.join(backendDir, REPO_DIRNAME)
  if (!(await exists(path.join(repoDir, 'package.json')))) return
  onProgress?.('installing', "Installing the repository's dependencies...")
  try {
    await npmInstall(repoDir, '', env, 600_000)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    throw new Error(`Failed to install the repository's dependencies: ${message}`)
  }
}

/** Check if a backend directory has dependencies that need installing. */
export async function needsInstall(backendDir: string): Promise<boolean> {
  const packageJsonPath = path.join(backendDir, 'package.json')
  const nodeModulesPath = path.join(backendDir, 'node_modules')

  // A compiled repo's program is missing (a copy or restore skips bin/).
  if (await repoBuildNeeded(backendDir)) return true

  // A cloned repo's own dependencies are missing (a copy or restore skips node_modules).
  const repoDir = path.join(backendDir, REPO_DIRNAME)
  if ((await exists(path.join(repoDir, 'package.json'))) && !(await exists(path.join(repoDir, 'node_modules')))) {
    return true
  }

  try {
    // If package.json doesn't exist, no install needed
    await fs.access(packageJsonPath)
  } catch {
    return false
  }

  // An adapter with no dependencies of its own never gets a node_modules folder — that's "nothing to install",
  // not "missing" (or it would re-run npm install on every restart).
  try {
    const pkg = JSON.parse(await fs.readFile(packageJsonPath, 'utf-8')) as { dependencies?: Record<string, string> }
    if (Object.keys(pkg.dependencies ?? {}).length === 0) return false
  } catch {
    /* unreadable package.json: fall through to the node_modules check */
  }

  // If node_modules doesn't exist, install needed
  try {
    await fs.access(nodeModulesPath)
    return false
  } catch {
    return true
  }
}

// ---- Python backends -----------------------------------------------------------------
//
// A Python backend lives beside the Node kind in the same `backend/` folder shape but is
// identified by `main.py` + `requirements.txt` (see designCanvas's file contract). Its
// dependencies are installed into a per-project `.venv` so nothing touches the user's
// system Python and two projects can't clash on package versions.

export type BackendKind = 'node' | 'python'

const execFileAsync = promisify(execFile)

export const VENV_DIRNAME = '.venv'
/** Stores a hash of the requirements.txt the venv was last installed from, so a revision
 *  that changes it triggers a re-install (and an unchanged one doesn't). */
const REQ_HASH_FILE = '.caspian-requirements-hash'

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

/** Which kind of backend a folder holds. Caspian's own harness file is the marker: a Python backend it
 *  scaffolded has `_runtime.py`, a Node one `_runtime.js`. That has to come first — a hand-built project
 *  is often a Node adapter (index.js + _runtime.js) that drives its OWN Python code (main.py,
 *  requirements.txt, a .venv) sitting in the same folder, and a bare `main.py` must not be mistaken for a
 *  Caspian Python backend (which would rebuild its venv and try to run a harness that isn't there). */
export async function detectBackendKind(backendDir: string): Promise<BackendKind> {
  if (await exists(path.join(backendDir, '_runtime.py'))) return 'python'
  if ((await exists(path.join(backendDir, '_runtime.js'))) || (await exists(path.join(backendDir, 'index.js')))) return 'node'
  return (await exists(path.join(backendDir, 'main.py'))) ? 'python' : 'node'
}

/** Adds `lines` to `<dir>/.gitignore` without touching anything already in it (creating the file if needed).
 *  Never overwrites: the folder may hold a user's own ignore rules. */
export async function ensureGitignore(dir: string, lines: string[]): Promise<void> {
  const file = path.join(dir, '.gitignore')
  let existing = ''
  try {
    existing = await fs.readFile(file, 'utf-8')
  } catch {
    /* no file yet */
  }
  const have = new Set(existing.split(/\r?\n/).map((l) => l.trim()))
  const missing = lines.filter((l) => !have.has(l))
  if (missing.length === 0) return
  const sep = existing && !existing.endsWith('\n') ? '\n' : ''
  await fs.writeFile(file, `${existing}${sep}${missing.join('\n')}\n`, 'utf-8')
}

/** The venv's own interpreter — what a Python backend is always run with. */
export function venvPythonPath(backendDir: string): string {
  return process.platform === 'win32'
    ? path.join(backendDir, VENV_DIRNAME, 'Scripts', 'python.exe')
    : path.join(backendDir, VENV_DIRNAME, 'bin', 'python')
}

interface PythonCommand {
  cmd: string
  args: string[]
}

/** Finds a working Python 3 on the machine (used only to create the venv). Every
 *  candidate is actually run, not just looked up: on Windows `python3` is often the
 *  Microsoft Store stub, which exists on PATH but only prints a hint and fails. */
async function findPython(): Promise<PythonCommand | null> {
  const candidates: PythonCommand[] =
    process.platform === 'win32'
      ? [
          { cmd: 'py', args: ['-3'] },
          { cmd: 'python', args: [] },
          { cmd: 'python3', args: [] }
        ]
      : [
          { cmd: 'python3', args: [] },
          { cmd: 'python', args: [] }
        ]
  for (const c of candidates) {
    try {
      const { stdout, stderr } = await execFileAsync(c.cmd, [...c.args, '--version'], { timeout: 8000 })
      const m = `${stdout}${stderr}`.match(/Python (\d+)\.(\d+)/)
      if (m && Number(m[1]) === 3 && Number(m[2]) >= 8) return c
    } catch {
      /* not installed, or a stub — try the next */
    }
  }
  return null
}

/** The repo's own Python dependency manifests, when this project wraps a cloned repository. */
const REPO_PY_MANIFESTS = ['requirements.txt', 'pyproject.toml', 'setup.py', 'setup.cfg']

/** A fingerprint of everything the venv is built from: the adapter's requirements.txt plus the
 *  cloned repo's manifests — so a change to either re-installs, and an unchanged pair doesn't. */
async function requirementsHash(backendDir: string): Promise<string | null> {
  let adapter: Buffer
  try {
    adapter = await fs.readFile(path.join(backendDir, 'requirements.txt'))
  } catch {
    return null
  }
  const h = createHash('sha1').update(adapter)
  for (const name of REPO_PY_MANIFESTS) {
    try {
      h.update(name).update(await fs.readFile(path.join(backendDir, REPO_DIRNAME, name)))
    } catch {
      /* not in the repo */
    }
  }
  return h.digest('hex')
}

async function pipInstall(venvPython: string, args: string[], cwd: string, what: string): Promise<void> {
  try {
    await execFileAsync(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', ...args], {
      cwd,
      env: { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' },
      timeout: 600_000, // 10 minutes — wheels for things like numpy/pandas are large
      maxBuffer: 32 * 1024 * 1024
    })
  } catch (error) {
    const e = error as { message?: string; stderr?: string }
    const tail = (e.stderr ?? '').trim().split('\n').slice(-6).join('\n')
    throw new Error(`Failed to install ${what}: ${tail || e.message || 'Unknown error'}`)
  }
}

/** True when a Python backend needs (re)installing: no working venv yet, or its
 *  requirements.txt changed since the last install. False for a folder with no
 *  requirements.txt. */
export async function needsPythonInstall(backendDir: string): Promise<boolean> {
  const hash = await requirementsHash(backendDir)
  if (hash === null) return false
  if (!(await exists(venvPythonPath(backendDir)))) return true
  try {
    return (await fs.readFile(path.join(backendDir, VENV_DIRNAME, REQ_HASH_FILE), 'utf-8')).trim() !== hash
  } catch {
    return true
  }
}

/** Creates `<backend>/.venv` (if it isn't already there and working) and
 *  `pip install -r requirements.txt` into it. */
export async function installPythonDeps(backendDir: string, onProgress?: InstallProgress): Promise<void> {
  onProgress?.('installing', 'Looking for Python...')
  const python = await findPython()
  if (!python) {
    throw new Error(missingToolError('python', 'This project needs Python 3.8 or newer installed.'))
  }

  const venvPython = venvPythonPath(backendDir)
  if (!(await exists(venvPython))) {
    onProgress?.('installing', 'Creating the Python environment (.venv)...')
    try {
      await execFileAsync(python.cmd, [...python.args, '-m', 'venv', path.join(backendDir, VENV_DIRNAME)], {
        cwd: backendDir,
        timeout: 120_000
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      throw new Error(`Could not create the Python environment: ${message}`)
    }
  }

  // A cloned repository (repoClone.ts) lives in backend/repo: install ITS dependencies first, then
  // the adapter's own extras on top.
  const repoDir = path.join(backendDir, REPO_DIRNAME)
  if (await exists(repoDir)) {
    const hasReqs = await exists(path.join(repoDir, 'requirements.txt'))
    if (hasReqs) {
      onProgress?.('installing', "Installing the repository's Python packages...")
      await pipInstall(venvPython, ['-r', 'requirements.txt'], repoDir, "the repository's Python packages")
    }
    if ((await exists(path.join(repoDir, 'pyproject.toml'))) || (await exists(path.join(repoDir, 'setup.py')))) {
      onProgress?.('installing', 'Installing the repository...')
      await pipInstall(venvPython, [...(hasReqs ? ['--no-deps'] : []), '.'], repoDir, 'the repository')
    }
  }

  onProgress?.('installing', 'Installing Python packages...')
  await pipInstall(venvPython, ['-r', 'requirements.txt'], backendDir, 'Python packages')

  const hash = await requirementsHash(backendDir)
  if (hash) await fs.writeFile(path.join(backendDir, VENV_DIRNAME, REQ_HASH_FILE), hash, 'utf-8')
  await ensureGitignore(backendDir, [`${VENV_DIRNAME}/`, '__pycache__/'])
  onProgress?.('installing', 'Installation complete')
}

/** Whichever kind of backend `backendDir` holds — does it need an install right now? */
export async function needsBackendInstall(backendDir: string): Promise<boolean> {
  return (await detectBackendKind(backendDir)) === 'python' ? needsPythonInstall(backendDir) : needsInstall(backendDir)
}

/** Installs whichever kind of backend `backendDir` holds. */
export async function installBackend(backendDir: string, onProgress?: InstallProgress): Promise<void> {
  if ((await detectBackendKind(backendDir)) === 'python') await installPythonDeps(backendDir, onProgress)
  else await installBackendDeps(backendDir, onProgress)
}
