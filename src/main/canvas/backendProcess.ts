import { execFile, fork, spawn, type ChildProcess } from 'child_process'
import path from 'path'
import type { AppState } from '../state'
import { canvasBackendDirAbs } from './canvasPaths'
import { sidecarAbsPath } from './sidecar'
import {
  detectBackendKind,
  installBackendDeps,
  installPythonDeps,
  needsInstall,
  needsPythonInstall,
  venvPythonPath,
  VENV_DIRNAME,
  type BackendKind
} from './backendInstall'
import { IPC } from '../../../shared/ipc'
import { logEvent } from '../debugLog'

type BackendStatus = 'installing' | 'running' | 'stopped' | 'crashed' | 'error'

/** Push a backend status change to every open window (the UI shows install progress
 *  and crash notices off this). */
export function sendBackendStatus(state: AppState, canvasId: string, status: BackendStatus, message?: string): void {
  logEvent(`BACKEND ${status} ${canvasId}`, message ?? '')
  for (const win of state.windows) {
    if (!win.isDestroyed()) win.webContents.send(IPC.onCanvasBackendStatus, { canvasId, status, message })
  }
}

interface PendingCall {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
}

interface RunningBackend {
  proc: ChildProcess
  kind: BackendKind
  pending: Map<string, PendingCall>
  /** Set when the child died on its own — the next callBackend respawns once. */
  crashed: boolean
  /** Delivers a request to the child: Node's IPC channel, or a JSON line on a Python
   *  child's stdin. */
  send: (req: BackendRequest) => void
}

const registry = new Map<string, RunningBackend>()

/** Projects whose backend the USER stopped from the header button. Their backend stays down — a call from the
 *  project's page gets a clear error instead of quietly starting it again (which would make Stop look broken
 *  for any page that polls) — until the user presses Start. In memory only: a new session starts lazily, as always. */
const stoppedByUser = new Set<string>()
/** Startups in flight (dependency install + spawn), so a Start click racing the page's own first call — or a
 *  double click — shares one startup instead of running the installer twice. */
const starting = new Map<string, Promise<RunningBackend>>()

/** Request envelope sent to the backend process. */
interface BackendRequest {
  id: string
  fn: string
  args?: unknown
}

/** Response envelope received from the backend process. */
interface BackendResponse {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

const CALL_TIMEOUT_MS = 30_000
const STOP_TIMEOUT_MS = 5_000

let requestIdCounter = 0
function generateRequestId(): string {
  return `${Date.now()}-${++requestIdCounter}`
}

/** The canvas's running backend — started first (dependencies installed if needed) when it isn't up. */
async function ensureBackend(state: AppState, canvasId: string): Promise<RunningBackend> {
  const existing = registry.get(canvasId)
  if (existing && !existing.crashed) return existing
  const inFlight = starting.get(canvasId)
  if (inFlight) return inFlight

  const run = (async (): Promise<RunningBackend> => {
    const vault = state.vault
    if (!vault) throw new Error('No folder is open.')
    const backendDir = canvasBackendDirAbs(vault, canvasId)
    // A crashed process is replaced once per call — if it crashes again the *next* call respawns again, so a
    // broken backend fails loudly rather than looping.
    if (existing) await stopBackend(state, canvasId)
    const kind = await detectBackendKind(backendDir)
    if (kind === 'python' && (await needsPythonInstall(backendDir))) {
      // A copy (or a restore) arrives without a usable .venv — a venv isn't portable, so
      // it's rebuilt here rather than trusted. Same for a requirements.txt that changed.
      sendBackendStatus(state, canvasId, 'installing')
      try {
        await installPythonDeps(backendDir)
      } catch (err) {
        sendBackendStatus(state, canvasId, 'error', err instanceof Error ? err.message : String(err))
        throw err
      }
    }
    if (kind === 'node' && (await needsInstall(backendDir))) {
      // Same self-heal for Node: a copy or restore arrives without node_modules (and a cloned
      // repository brings its own dependency tree).
      sendBackendStatus(state, canvasId, 'installing')
      try {
        await installBackendDeps(backendDir)
      } catch (err) {
        sendBackendStatus(state, canvasId, 'error', err instanceof Error ? err.message : String(err))
        throw err
      }
    }
    const spawned = spawnBackend(state, canvasId, backendDir, kind)
    registry.set(canvasId, spawned)
    await spawned.ready

    return spawned
  })()
  starting.set(canvasId, run)
  try {
    return await run
  } finally {
    starting.delete(canvasId)
  }
}

/** Whether the canvas's backend is up right now, and whether the user has it switched off. */
export function backendStatus(canvasId: string): { running: boolean; stoppedByUser: boolean } {
  const b = registry.get(canvasId)
  return {
    running: !!b && !b.crashed && b.proc.exitCode === null && !b.proc.killed,
    stoppedByUser: stoppedByUser.has(canvasId)
  }
}

/** The header's Start button: clears a user stop and brings the backend up now (installing first if it has to). */
export async function startBackend(state: AppState, canvasId: string): Promise<void> {
  stoppedByUser.delete(canvasId)
  try {
    await ensureBackend(state, canvasId)
  } catch (err) {
    sendBackendStatus(state, canvasId, 'error', err instanceof Error ? err.message : String(err))
    throw err
  }
}

/** The header's Stop button: takes the backend down and keeps it down until Start. */
export async function stopBackendByUser(state: AppState, canvasId: string): Promise<void> {
  stoppedByUser.add(canvasId)
  await stopBackend(state, canvasId)
  // stopBackend only reports when something was actually running; a user stop must always land in the UI.
  sendBackendStatus(state, canvasId, 'stopped')
}

/** Call a function in a canvas's backend process, spawning it on demand. */
export async function callBackend(
  state: AppState,
  canvasId: string,
  fn: string,
  args?: unknown
): Promise<unknown> {
  if (!state.vault) throw new Error('No folder is open.')
  if (stoppedByUser.has(canvasId)) {
    throw new Error("This project's backend is stopped. Press Start in the header to run it again.")
  }
  const backend = await ensureBackend(state, canvasId)

  const requestId = generateRequestId()
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      backend.pending.delete(requestId)
      reject(new Error('Backend call timed out'))
    }, CALL_TIMEOUT_MS)

    backend.pending.set(requestId, {
      resolve: (result) => {
        clearTimeout(timeout)
        resolve(result)
      },
      reject: (error) => {
        clearTimeout(timeout)
        reject(error)
      }
    })

    try {
      backend.send({ id: requestId, fn, args })
    } catch (err) {
      clearTimeout(timeout)
      backend.pending.delete(requestId)
      reject(err instanceof Error ? err : new Error('Failed to reach backend process'))
    }
  })
}

interface SpawnedBackend extends RunningBackend {
  /** Resolves once the child is confirmed alive (or rejects if it failed to spawn). */
  ready: Promise<void>
}

function rejectAllPending(backend: RunningBackend, error: Error): void {
  for (const [, call] of backend.pending) call.reject(error)
  backend.pending.clear()
}

/** Spawn a new backend process for a canvas — Node via `fork` (IPC channel), Python via
 *  its project's own `.venv` interpreter speaking JSON lines over stdin/stdout. */
function spawnBackend(state: AppState, canvasId: string, backendDir: string, kind: BackendKind): SpawnedBackend {
  const pending = new Map<string, PendingCall>()
  // Where the page's saved state is, so backend code never has to work the path out itself.
  const data = state.vault ? { CASPIAN_SIDECAR_PATH: sidecarAbsPath(state.vault, canvasId) } : {}

  const proc =
    kind === 'python'
      ? spawn(venvPythonPath(backendDir), ['-u', '_runtime.py'], {
          cwd: backendDir,
          env: {
            ...process.env,
            ...data,
            VIRTUAL_ENV: path.join(backendDir, VENV_DIRNAME),
            PYTHONUNBUFFERED: '1',
            PYTHONUTF8: '1',
            // No __pycache__ folders cluttering the project's file tree.
            PYTHONDONTWRITEBYTECODE: '1'
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          detached: process.platform !== 'win32' // own process group: stopped as a whole tree, see killTree
        })
      : fork(path.join(backendDir, '_runtime.js'), [], {
          cwd: backendDir,
          env: { ...process.env, ...data, ELECTRON_RUN_AS_NODE: '1' },
          execPath: process.execPath,
          silent: true, // capture stdout/stderr; drained below so the pipes can't fill
          detached: process.platform !== 'win32' // own process group: stopped as a whole tree, see killTree
        })

  const backend: SpawnedBackend = {
    proc,
    kind,
    pending,
    crashed: false,
    ready: Promise.resolve(),
    send:
      kind === 'python'
        ? (req) => {
            if (!proc.stdin || proc.stdin.destroyed) throw new Error('Backend process is not running')
            proc.stdin.write(`${JSON.stringify(req)}\n`)
          }
        : (req) => proc.send(req)
  }

  backend.ready = new Promise<void>((resolve, reject) => {
    proc.once('spawn', () => {
      sendBackendStatus(state, canvasId, 'running')
      resolve()
    })
    proc.once('error', (err) => {
      backend.crashed = true
      sendBackendStatus(state, canvasId, 'error', err.message)
      reject(new Error(`Backend failed to start: ${err.message}`))
    })
  })

  function onResponse(msg: BackendResponse): void {
    const pendingCall = pending.get(msg.id)
    if (!pendingCall) return
    pending.delete(msg.id)
    if (msg.ok) pendingCall.resolve(msg.result)
    else pendingCall.reject(new Error(msg.error || 'Backend call failed'))
  }

  // Drain the child's output so a chatty backend can't block on a full pipe —
  // and so its console.log / print lands somewhere a developer can see it.
  // Keep the last few stderr lines: when the process dies, they're the reason — "exited (code: 2)" alone tells nobody why.
  const stderrTail: string[] = []
  proc.stderr?.on('data', (d: Buffer) => {
    const text = d.toString().trimEnd()
    console.error(`[backend:${canvasId}]`, text)
    logEvent(`BACKEND stderr ${canvasId}`, text)
    stderrTail.push(...text.split(/\r?\n/).filter(Boolean))
    if (stderrTail.length > 12) stderrTail.splice(0, stderrTail.length - 12)
  })
  if (kind === 'python') {
    // stdout is the reply channel: one JSON object per line. (The runtime keeps user
    // print() output off it; a line that still isn't JSON is logged, never fatal.)
    let buffered = ''
    proc.stdout?.on('data', (d: Buffer) => {
      buffered += d.toString('utf-8')
      let nl: number
      while ((nl = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, nl).trim()
        buffered = buffered.slice(nl + 1)
        if (!line) continue
        try {
          onResponse(JSON.parse(line) as BackendResponse)
        } catch {
          console.log(`[backend:${canvasId}]`, line)
        }
      }
    })
  } else {
    proc.stdout?.on('data', (d: Buffer) => console.log(`[backend:${canvasId}]`, d.toString().trimEnd()))
    proc.on('message', onResponse)
  }

  proc.on('exit', (code, signal) => {
    // stopBackend drops the process from the registry first: a non-zero exit after that is our own kill, not a crash.
    if (registry.get(canvasId) !== backend) return
    if (code !== 0 || signal !== null) {
      backend.crashed = true
      sendBackendStatus(state, canvasId, 'crashed', `Exited (code: ${code}, signal: ${signal})`)
      const why = stderrTail.length ? `\n${stderrTail.join('\n')}` : ''
      rejectAllPending(backend, new Error(`Backend process exited (code: ${code}, signal: ${signal})${why}`))
    }
  })

  proc.on('error', (err) => {
    backend.crashed = true
    sendBackendStatus(state, canvasId, 'error', err.message)
    rejectAllPending(backend, new Error(`Backend process error: ${err.message}`))
  })

  return backend
}

/** Kills the child and everything it started. On Windows a venv's `python.exe` is a thin
 *  launcher that starts the real interpreter as a child, and a backend wrapping a cloned repository
 *  starts that repository's servers as children of its own — a plain `kill()` would leave them
 *  running (holding ports and the project's files open), so take the whole tree down. On POSIX the
 *  backend was started as its own process-group leader, so signalling the negative pid does the same. */
function killTree(proc: ChildProcess): void {
  if (process.platform === 'win32') {
    if (proc.pid) execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => undefined)
    return
  }
  try {
    if (proc.pid) process.kill(-proc.pid, 'SIGKILL')
    else proc.kill('SIGKILL')
  } catch {
    try {
      proc.kill('SIGKILL')
    } catch {
      /* already gone */
    }
  }
}

/** Stop a canvas's backend process, if running — and tell the UI it's down. */
export async function stopBackend(state: AppState, canvasId: string): Promise<void> {
  if (!registry.has(canvasId)) return
  await stopBackendProcess(state, canvasId)
  sendBackendStatus(state, canvasId, 'stopped')
}

async function stopBackendProcess(_state: AppState, canvasId: string): Promise<void> {
  const backend = registry.get(canvasId)
  if (!backend) return
  registry.delete(canvasId)

  rejectAllPending(backend, new Error('Backend process stopped'))

  // Already dead — nothing to wait for.
  if (backend.proc.exitCode !== null || backend.proc.killed) return

  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      // Escalate if a polite stop didn't take.
      killTree(backend.proc)
      resolve()
    }, STOP_TIMEOUT_MS)
    backend.proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    if (backend.kind === 'python') {
      // Close stdin (a Python backend exits by itself on EOF) and take the whole tree down so
      // no launcher/child pair outlives it.
      try {
        backend.proc.stdin?.end()
      } catch {
        /* already closed */
      }
      killTree(backend.proc)
    } else {
      killTree(backend.proc)
    }
  })
}

/** Stop all running backend processes. */
export async function stopAllBackends(state: AppState): Promise<void> {
  await Promise.all(Array.from(registry.keys()).map((id) => stopBackend(state, id)))
}
