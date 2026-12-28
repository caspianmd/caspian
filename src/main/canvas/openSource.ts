import { BrowserWindow } from 'electron'
import { IPC, OPEN_SOURCE_MODELS, type OssModelState } from '../../../shared/ipc'
import {
  checkOpenSource,
  deleteOpenSource as deleteModel,
  isDownloaded,
  isOpenSourceUsable,
  ollamaModel,
  pullErrorMessage,
  pullOpenSource,
  readPending,
  runOpenSource
} from '../../../cli/src/ollama.js'

/**
 * The desktop side of open-source models (the work itself — Ollama, checks, downloads, calls —
 * is cli/src/ollama.ts, shared with the caspian CLI). Downloads run here in the main process,
 * on with the drawer or the modal closed; every change is pushed to all windows
 * (`onOssStates`). A download still going when Caspian quits stays noted in
 * `~/.caspian/open-source.json`, so it shows as interrupted (with Retry) on the next start.
 */

export { checkOpenSource, isOpenSourceUsable, ollamaModel, runOpenSource }

interface Job {
  state: OssModelState
  abort: AbortController
}
const jobs = new Map<string, Job>()
/** Last result per model that isn't a running job (errors, a paused download). */
const settled = new Map<string, OssModelState>()

export async function openSourceStates(): Promise<OssModelState[]> {
  const pending = new Set(await readPending())
  return OPEN_SOURCE_MODELS.map((m): OssModelState => {
    const job = jobs.get(m.id)
    if (job) return job.state
    if (isDownloaded(m.id) && !pending.has(m.id)) return { id: m.id, phase: 'ready' }
    const last = settled.get(m.id)
    if (last) return last
    if (pending.has(m.id)) return { id: m.id, phase: 'interrupted', message: 'The download stopped before it finished.' }
    return { id: m.id, phase: 'not-installed' }
  })
}

let lastPush = 0
let pushTimer: NodeJS.Timeout | null = null
/** Pushes every model's state to every window — throttled while bytes stream in. */
function push(force = false): void {
  const send = (): void => {
    pushTimer = null
    lastPush = Date.now()
    void openSourceStates().then((states) => {
      for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.onOssStates, states)
    })
  }
  if (force) {
    if (pushTimer) clearTimeout(pushTimer)
    send()
  } else if (!pushTimer) {
    pushTimer = setTimeout(send, Math.max(0, 300 - (Date.now() - lastPush)))
  }
}

/** Starts — or, after a stop, resumes — downloading and setting up `id`. Returns at once. */
export async function setupOpenSource(id: string): Promise<void> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`Unknown model "${id}".`)
  if (jobs.has(id)) return
  const job: Job = { state: { id, phase: 'downloading', completed: 0, total: m.downloadGB * 1024 ** 3 }, abort: new AbortController() }
  jobs.set(id, job)
  settled.delete(id)
  push(true)
  void pullOpenSource(
    id,
    (p) => {
      job.state = p.phase === 'downloading' ? { id, phase: 'downloading', completed: p.completed, total: p.total } : { id, phase: 'setting-up' }
      push(p.phase === 'setting-up')
    },
    job.abort.signal
  )
    .then(() => {
      jobs.delete(id)
      push(true)
    })
    .catch((err: unknown) => {
      jobs.delete(id)
      settled.set(
        id,
        job.abort.signal.aborted
          ? { id, phase: 'interrupted', message: 'Paused. What’s downloaded is kept.' }
          : { id, phase: 'error', message: pullErrorMessage(err) }
      )
      push(true)
    })
}

export function cancelOpenSource(id: string): void {
  jobs.get(id)?.abort.abort()
}

/** Removes the model from this computer and turns it off in the AI models drawer. */
export async function deleteOpenSource(id: string): Promise<void> {
  cancelOpenSource(id)
  await deleteModel(id)
  settled.delete(id)
  push(true)
}
