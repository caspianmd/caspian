import type { AgentId } from '../agents.js'
import { toolVersion } from '../agents.js'
import type { TextCallDone } from '../textCall.js'
import { adapterFor, type Adapter } from './adapters.js'
import { factsFrom, handoffPrompt, HANDOFF_SYSTEM_PROMPT, listHandoffs, parseHandoffReply, writeHandoff, type Handoff } from './handoff.js'
import type { Injection } from './inject.js'
import { providerOf, type EventBody, type Runner, type SwitchReason, type TranscriptEvent } from './events.js'
import { caspianHome, openProject, projectRoot } from './paths.js'
import { recordFromEvents, upsertSessionRecord } from './sessionIndex.js'
import { readTranscript, Transcript, transcriptPath } from './transcript.js'

/**
 * One caspian session's record-keeping: its transcript, the project's sessions index, and which
 * tool and model are running — so a change of either is logged as a `model_switch` with why.
 * Everything here is best-effort: a store that can't be written never stops a request.
 */

export interface RunEnd {
  mode: 'ask' | 'edit'
  ok: boolean
  durationMs: number
  usage?: { inputTokens: number; outputTokens: number }
  turns?: number
  files: string[]
  costUsd?: number
  error?: string
  /** The model the tool said it ran. */
  reportedModel?: string
  /** The reply, for tools whose stream didn't carry it. */
  finalText: string
}

/** Writes a handoff's decisions and open tasks: one text call, reporting what ran it. */
export type Summarizer = (system: string, prompt: string) => Promise<{ text: string; model: string | null; tool: string }>

export class SessionStore {
  /** Every event of this session, earlier runs of it included — the index and handoffs are
   *  built from it. */
  readonly events: TranscriptEvent[] = []
  /** The last request's tool and model (as asked for) — what a switch is measured against. */
  private last: { tool: AgentId; model: string | null } | null = null
  private adapter: Adapter | null = null
  /** The runner the last context_injected event was logged for. */
  private injectedFor: string | null = null
  /** The handoff this session wrote last (makeHandoff) — what the desktop draft is made of. */
  lastHandoff: Handoff | null = null

  private constructor(
    readonly projectDir: string,
    readonly root: string,
    readonly transcript: Transcript
  ) {}

  /** Opens (or, for a session id that has a transcript, continues) a session's record. */
  static async open(o: { cwd: string; sessionId: string; tool: AgentId; caspianVersion: string; home?: string }): Promise<SessionStore> {
    const root = projectRoot(o.cwd)
    const { dir } = await openProject(root, o.home ?? caspianHome())
    const earlier = await readTranscript(transcriptPath(dir, o.sessionId))
    const lastEvent = earlier[earlier.length - 1]
    const runner = await runnerFor(o.tool, null)
    const transcript = new Transcript(dir, o.sessionId, runner, lastEvent && { seq: lastEvent.seq, turn: Math.max(...earlier.map((e) => e.turn)) })
    const store = new SessionStore(dir, root, transcript)
    store.events.push(...earlier)
    const lastRun = [...earlier].reverse().find((e) => e.type === 'run_end')
    if (lastRun) store.last = { tool: lastRun.tool, model: lastRun.model }
    store.log({ type: 'session_start', cwd: o.cwd, root, caspianVersion: o.caspianVersion })
    return store
  }

  /** Appends to the transcript and keeps the in-memory copy. */
  log(body: EventBody, runner?: Partial<Runner>): TranscriptEvent {
    const e = this.transcript.append(body, runner)
    this.events.push(e)
    return e
  }

  /** A new request: the turn moves on and the request is logged. */
  beginTurn(text: string): void {
    this.transcript.turn++
    this.log({ type: 'user', text })
  }

  /** Where this request will run. A different tool or model than the last request's is logged as
   *  a switch — `reason` user when the user picked it, auto when routing did. */
  async route(tool: AgentId, model: string | undefined, reason: SwitchReason, detail: string): Promise<void> {
    const to = { tool, model: model ?? null }
    if (this.last && (this.last.tool !== to.tool || this.last.model !== to.model)) {
      this.log({ type: 'model_switch', from: this.last, to, reason, detail })
    }
    this.last = to
    this.transcript.runner = await runnerFor(tool, model ?? null)
  }

  /** The run is starting: its output goes through the tool's adapter from here. */
  startRun(tool: AgentId): void {
    this.adapter = adapterFor(tool)
  }

  /** One line of the tool's stdout. */
  feed(line: string): void {
    if (!this.adapter) return
    for (const e of this.adapter.feed(line)) this.log(e)
    // The exact model, as soon as the tool says (Claude Code's init event).
    if (this.adapter.model && this.adapter.model !== this.transcript.runner.model) this.exactModel(this.adapter.model)
  }

  /** The run is over: the reply (if the stream didn't carry it), then `run_end`; the index follows. */
  async endRun(r: RunEnd): Promise<void> {
    const exact = r.reportedModel ?? this.adapter?.model
    if (exact) this.exactModel(exact)
    for (const e of (this.adapter ?? adapterFor(this.transcript.runner.tool)).finish(r.finalText)) this.log(e)
    this.adapter = null
    const { finalText: _, reportedModel: __, ...end } = r
    this.log({ type: 'run_end', ...end })
    await this.saveIndex()
  }

  /** One of caspian's own calls (triage, refine, a context update…) — on whatever ran it. */
  aux(e: TextCallDone): void {
    this.log(
      { type: 'aux_call', purpose: e.purpose, usage: e.usage, ok: e.ok },
      { tool: e.agent, provider: providerOf(e.agent, e.model), model: e.model ?? null, toolVersion: knownVersions.get(e.agent) ?? null }
    )
  }

  /** Whether running on `tool`/`model` now would be a switch from the last request's. */
  willSwitch(tool: AgentId, model: string | undefined): boolean {
    return !!this.last && (this.last.tool !== tool || this.last.model !== (model ?? null))
  }

  /** Requests finished since this session's last handoff. */
  runsSinceHandoff(): number {
    let n = 0
    for (let i = this.events.length - 1; i >= 0 && this.events[i].type !== 'handoff'; i--) if (this.events[i].type === 'run_end') n++
    return n
  }

  /** Writes a handoff of this session so far. With `summarize`, a model adds decisions and open
   *  tasks; if it fails (or there's none), the handoff keeps just the transcript's facts. */
  async makeHandoff(summarize?: Summarizer): Promise<string> {
    const facts = factsFrom(this.events)
    let summary: { decisions: string[]; openTasks: string[] } | null = null
    let by: { model: string | null; tool: string | null } = { model: null, tool: null }
    if (summarize) {
      try {
        const reply = await summarize(HANDOFF_SYSTEM_PROMPT, handoffPrompt(this.events))
        summary = parseHandoffReply(reply.text)
        if (summary) by = { model: reply.model, tool: reply.tool }
      } catch {
        /* the facts alone still make a handoff */
      }
    }
    const n = (await listHandoffs(this.projectDir, this.transcript.sessionId)).reduce((max, h) => Math.max(max, h.n), 0) + 1
    const h: Handoff = {
      session: this.transcript.sessionId,
      n,
      created: new Date().toISOString(),
      ...by,
      ...facts,
      decisions: summary?.decisions ?? [],
      openTasks: summary?.openTasks ?? []
    }
    const file = await writeHandoff(this.projectDir, h)
    this.lastHandoff = h
    this.log({ type: 'handoff', file })
    await this.saveIndex()
    return file
  }

  /** Logs what context the run gets — at the session's first run and after each switch (it's
   *  sent with every run, but logging it every time would only repeat itself). */
  noteInjection(i: Injection): void {
    const key = `${this.transcript.runner.tool}/${this.last?.model ?? this.transcript.runner.model}`
    if (this.injectedFor === key) return
    this.injectedFor = key
    this.log({ type: 'context_injected', tokens: i.tokens, memories: i.memories, handoff: i.handoff, trimmed: i.trimmed })
  }

  async saveIndex(): Promise<void> {
    const record = recordFromEvents(this.events, this.root)
    if (record) await upsertSessionRecord(this.projectDir, record).catch(() => undefined)
  }

  /** The session is over: `session_end`, the index's last word, and every write landed. */
  async close(): Promise<void> {
    this.log({ type: 'session_end' })
    await this.transcript.flush()
    await this.saveIndex()
  }

  private exactModel(model: string): void {
    this.transcript.runner = { ...this.transcript.runner, model, provider: providerOf(this.transcript.runner.tool, model) }
  }
}

/** Versions already asked for, so a synchronous event (an aux call) can carry one too. */
const knownVersions = new Map<AgentId, string | null>()

async function runnerFor(tool: AgentId, model: string | null): Promise<Runner> {
  const version = await toolVersion(tool).catch(() => null)
  knownVersions.set(tool, version)
  return { tool, provider: providerOf(tool, model), model, toolVersion: version }
}
