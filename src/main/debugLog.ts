import { appendFileSync, renameSync, statSync } from 'fs'
import os from 'os'
import path from 'path'

/** One local diagnostics log for the whole app — model requests and replies (see `designCanvas.ts`), failed
 *  builds and revisions, backend installs, starts, stops, crashes and the backend's own error output. Lives in the
 *  system temp folder next to `caspian-last-bad-reply.txt`, so a failure can be read back afterwards.
 *  It holds prompts and replies in full — never API keys — and never leaves this machine. */
export const LOG_FILE = path.join(os.tmpdir(), 'caspian-llm.log')
const LOG_MAX_BYTES = 25 * 1024 * 1024

export function appendLog(text: string): void {
  try {
    try {
      if (statSync(LOG_FILE).size > LOG_MAX_BYTES) renameSync(LOG_FILE, `${LOG_FILE}.1`)
    } catch {
      /* no log yet */
    }
    appendFileSync(LOG_FILE, text)
  } catch {
    /* diagnostics only — never break the app over logging */
  }
}

/** A one-line-headed event: `[time] TAG message`. Errors are logged with their stack. */
export function logEvent(tag: string, detail: unknown): void {
  const text = detail instanceof Error ? (detail.stack ?? detail.message) : String(detail)
  appendLog(`\n[${new Date().toISOString()}] ${tag}: ${text}\n`)
}
