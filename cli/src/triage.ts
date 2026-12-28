import { runTextCall } from './textCall.js'
import type { AgentId } from './agents.js'

/**
 * The two cheap-model passes a request can get, kept apart:
 *
 * - **Triage** (autopilot on — every request): question or change, FAST / BALANCED / CAPABLE,
 *   and roughly how big a change is, which is what routing and the pre-flight estimate run on.
 *   It never touches the wording.
 * - **Refine** (only on `/refine <request>` or `--refine`): rewrites the request to be clear and
 *   self-contained — the CLI counterpart of the desktop app's "Refine prompt" pass
 *   (`REFINE_CHAT_SYSTEM_PROMPT` in designCanvas.ts).
 */

/** How much model a request needs — each tool maps these to a cheap, mid and top model. */
export type Tier = 'fast' | 'balanced' | 'capable'
export const TIERS: readonly Tier[] = ['fast', 'balanced', 'capable']

/** Where a request goes when the triage can't say (no answer, or one it can't read). */
export const UNDECIDED_TIER: Tier = 'balanced'

export interface Triage {
  kind: 'question' | 'change'
  tier: Tier
  /** Best guess for a change; 0 for a question. */
  files: number
  lines: number
}

export const TRIAGE_SYSTEM_PROMPT = `You triage a request a developer typed to their AI coding assistant, before it reaches the
model that will actually do the work in their repository. You are a smaller/cheaper model used
only for this quick pass — be fast and literal, don't overthink it. You cannot see file
contents; you only get the repository summary below and the request. Don't rewrite or answer
the request; only classify it.

Respond in EXACTLY this format, nothing before or after it:

===KIND===
QUESTION or CHANGE — QUESTION when they want an answer or explanation and nothing edited;
CHANGE when files should be created, edited or deleted, or commands run to alter the project.
===TIER===
FAST, BALANCED or CAPABLE —
FAST: a small, mechanical, low-risk change (rename, copy/label tweak, a config value, fixing an
obvious bug in one place) or a simple factual question (where is X defined, what does this
flag do).
BALANCED: ordinary, well-defined work — a contained feature or fix touching a few files,
writing tests for existing code, explaining how a part of the code works.
CAPABLE: a large or cross-cutting change, a new subsystem, a refactor across many files,
debugging a cause that isn't known yet, design or architecture questions, or anything risky.
If you can't tell which tier fits, answer BALANCED.
===SCOPE===
FILES: <number> LINES: <number> — for a CHANGE, your best guess of how many files it touches
and how many lines get added or changed in total. For a QUESTION: FILES: 0 LINES: 0`

const REFINE_SYSTEM_PROMPT = `You rewrite a request a developer typed to their AI coding assistant so the model doing the
work gets it clear, specific and self-contained. Fix typos and shorthand; resolve vague
references ("it", "that", "the thing") using the repository summary and the earlier requests in
this session. Preserve the developer's intent exactly — never add scope they didn't ask for,
never invent file names you weren't given. Write it as an instruction to the coding agent, in
the developer's voice: no notes, caveats or questions of your own — if a reference is
ambiguous, keep the developer's own words for it. If the request is already clear, return it
unchanged.

Reply with the rewritten request only — no heading, no quotes, nothing before or after it.`

export function parseTriage(text: string): Triage {
  const section = (name: string): string | undefined =>
    new RegExp(`===${name}===\\s*([\\s\\S]*?)(?====[A-Z]+===|$)`, 'i').exec(text)?.[1]?.trim()
  const kind = section('KIND')?.toUpperCase().startsWith('QUESTION') ? 'question' : 'change'
  const tierText = section('TIER')?.toUpperCase() ?? ''
  const tier: Tier = tierText.startsWith('FAST')
    ? 'fast'
    : tierText.startsWith('CAPABLE')
      ? 'capable'
      : tierText.startsWith('BALANCED')
        ? 'balanced'
        : UNDECIDED_TIER
  const scope = section('SCOPE') ?? ''
  const num = (label: string): number => {
    const m = new RegExp(`${label}\\s*:?\\s*~?(\\d[\\d,]*)`, 'i').exec(scope)
    return m ? Number(m[1].replace(/,/g, '')) : 0
  }
  return { kind, tier, files: kind === 'question' ? 0 : num('FILES'), lines: kind === 'question' ? 0 : num('LINES') }
}

export interface PassInput {
  agent: AgentId
  model?: string
  background: string
  /** Earlier requests in this session, oldest first — for resolving "it"/"that". */
  history: string[]
  message: string
  signal?: AbortSignal
}

function passPrompt(input: PassInput, ask: string): string {
  const history = input.history.length
    ? `## Earlier requests this session (oldest first)\n\n${input.history.slice(-8).map((h, i) => `${i + 1}. ${h}`).join('\n')}\n\n`
    : ''
  return `${input.background}${history}## The request\n\n"""\n${input.message}\n"""\n\n${ask}`
}

/** Throws when the tool fails — the caller carries on without a triage (UNDECIDED_TIER). */
export async function triage(input: PassInput): Promise<Triage> {
  const reply = await runTextCall(input.agent, {
    system: TRIAGE_SYSTEM_PROMPT,
    prompt: passPrompt(input, 'Reply in the ===KIND===/===TIER===/===SCOPE=== format described.'),
    maxTokens: 500,
    model: input.model,
    timeoutMs: 120_000,
    signal: input.signal,
    purpose: 'triage'
  })
  return parseTriage(reply.text)
}

/** Strips what a model may wrap a one-paragraph answer in anyway: a fence, quotes, a label. */
export function cleanRefined(text: string): string {
  let t = text.trim()
  const fence = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(t)
  if (fence) t = fence[1].trim()
  t = t.replace(/^(refined( request)?|rewritten( request)?)\s*:\s*/i, '')
  if (/^"""[\s\S]*"""$/.test(t)) t = t.slice(3, -3).trim()
  else if (/^(["“'])[\s\S]*(["”'])$/.test(t)) t = t.slice(1, -1).trim()
  return t
}

/** The request reworded; the original when the reply is empty. Throws when the tool fails. */
export async function refineRequest(input: PassInput): Promise<string> {
  const reply = await runTextCall(input.agent, {
    system: REFINE_SYSTEM_PROMPT,
    prompt: passPrompt(input, 'Reply with the rewritten request only.'),
    maxTokens: 2000,
    model: input.model,
    timeoutMs: 120_000,
    signal: input.signal,
    purpose: 'refine'
  })
  return cleanRefined(reply.text) || input.message
}
