import { promises as fs } from 'fs'
import path from 'path'
import { parseEvent, SCHEMA_VERSION, type EventBody, type Runner, type TranscriptEvent } from './events.js'

/**
 * One session's transcript: `<projectDir>/<session-uuid>.jsonl`, append-only. Writes are queued
 * so events land in order even when they're sent without waiting; a failed write never stops
 * the session (the transcript is a record, not a dependency).
 */

export const transcriptPath = (projectDir: string, sessionId: string): string => path.join(projectDir, `${sessionId}.jsonl`)

export class Transcript {
  readonly file: string
  private seq: number
  private queue: Promise<void> = Promise.resolve()
  /** What's running now — stamped on every event. */
  runner: Runner
  /** The request in progress (0 before the first). */
  turn: number

  constructor(projectDir: string, readonly sessionId: string, runner: Runner, resumeFrom?: { seq: number; turn: number }) {
    this.file = transcriptPath(projectDir, sessionId)
    this.runner = runner
    this.seq = resumeFrom?.seq ?? 0
    this.turn = resumeFrom?.turn ?? 0
  }

  /** Appends `body` stamped with the session, time, turn and runner (overridable per event —
   *  an aux call can run on a different tool than the request). Returns the event. */
  append(body: EventBody, runner: Partial<Runner> = {}): TranscriptEvent {
    const event = {
      v: SCHEMA_VERSION,
      sessionId: this.sessionId,
      seq: ++this.seq,
      ts: new Date().toISOString(),
      turn: this.turn,
      ...this.runner,
      ...runner,
      ...body
    } as TranscriptEvent
    const line = `${JSON.stringify(event)}\n`
    this.queue = this.queue.then(() => fs.appendFile(this.file, line, 'utf-8')).catch(() => undefined)
    return event
  }

  /** Waits for every queued write. */
  flush(): Promise<void> {
    return this.queue
  }
}

/** Every event in a transcript file, in order. A torn or foreign line is skipped. */
export async function readTranscript(file: string): Promise<TranscriptEvent[]> {
  const text = await fs.readFile(file, 'utf-8').catch(() => '')
  return text
    .split('\n')
    .map((l) => (l.trim() ? parseEvent(l) : null))
    .filter((e): e is TranscriptEvent => !!e)
}
