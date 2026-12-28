import { IPC } from '../../../shared/ipc'
import type { AppState } from '../state'

/**
 * "Busy" tracking for a project's context file. While any model call for a project is
 * running — and while the app is writing that call's result back into `context.md` — the
 * Context tab is read-only and `contextSave` refuses, so a hand edit can never race the AI's
 * own write. Counted rather than boolean because calls for one project can overlap
 * (a question while a change is still applying).
 */

const busy = new Map<string, number>()

export function isContextBusy(canvasId: string): boolean {
  return (busy.get(canvasId) ?? 0) > 0
}

function broadcast(state: AppState, canvasId: string): void {
  const payload = { canvasId, busy: isContextBusy(canvasId) }
  for (const win of state.windows) {
    if (!win.isDestroyed()) win.webContents.send(IPC.onCanvasContextBusy, payload)
  }
}

/** Marks the project busy; returns the function that releases it (safe to call twice). */
export function beginContextBusy(state: AppState, canvasId: string): () => void {
  busy.set(canvasId, (busy.get(canvasId) ?? 0) + 1)
  broadcast(state, canvasId)
  let released = false
  return () => {
    if (released) return
    released = true
    const n = (busy.get(canvasId) ?? 1) - 1
    if (n <= 0) busy.delete(canvasId)
    else busy.set(canvasId, n)
    broadcast(state, canvasId)
  }
}

/** Runs `fn` with the project marked busy for its whole duration, success or failure. */
export async function withContextBusy<T>(state: AppState, canvasId: string, fn: () => Promise<T>): Promise<T> {
  const release = beginContextBusy(state, canvasId)
  try {
    return await fn()
  } finally {
    release()
  }
}
