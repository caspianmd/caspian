import type { ModelCapability } from './modelTable'

/**
 * Plans the steps of an AI build ("Design my project") or change ("Change this project")
 * from the task itself and the model's own limits, instead of a fixed list of phases:
 *
 * 1. A quick call on the fast model (see designCanvas.ts) breaks the brief or change into
 *    concrete, named parts, each with a rough size and — for a change — the pages it touches.
 * 2. `packTasks` fits them to the model: if the whole job (its input plus all of its output)
 *    fits in one call, it's ONE step; otherwise parts are packed, in order, into as few calls
 *    as fit the model's output budget. The progress checklist shows those parts' names.
 * 3. For a change whose project source is too big for the context window, each step is
 *    given only the pages its parts touch (`pagesForStep`).
 *
 * Pure (no model calls, no I/O) so it can be tested; the planning call itself and its
 * fallback live in designCanvas.ts.
 */

export type TaskSize = 'S' | 'M' | 'L'

export interface PlannedTask {
  /** Short, user-facing name for the checklist ("Parcel list and balances"). */
  label: string
  /** What to build or change in this part, one or two sentences. */
  scope: string
  size: TaskSize
  /** For a change: which files (renderer.html, extra pages) this part touches. */
  files?: string[]
}

/** Output tokens a part of each size typically needs. */
export const SIZE_TOKENS: Record<TaskSize, number> = { S: 3_000, M: 8_000, L: 16_000 }

/** Fixed output for a new project's foundation (bridge client, sidecar wiring, layout). */
export const FOUNDATION_TOKENS = 5_000

/** Our own ceiling on one response, however high a model's output limit is: long single
 *  responses get slow and more prone to being cut off. */
export const MAX_CALL_OUTPUT_TOKENS = 64_000
/** Keeps a step's output budget under what the model reliably returns before its own limit. */
export const OUTPUT_MARGIN = 0.8
/** Keeps a step's input + output under the context window, with room for estimation error. */
export const CONTEXT_MARGIN = 0.85
export const MIN_CALL_OUTPUT_TOKENS = 4_000

/** The most one call may be asked to write with this model. */
export function callOutputBudget(capability: ModelCapability): number {
  return Math.max(MIN_CALL_OUTPUT_TOKENS, Math.min(MAX_CALL_OUTPUT_TOKENS, Math.floor(capability.maxOutputTokens * OUTPUT_MARGIN)))
}

/** Whether a call with this much input and output fits the model's context window. */
export function fitsContext(capability: ModelCapability, inputTokens: number, outputTokens: number): boolean {
  return inputTokens + outputTokens <= capability.contextWindow * CONTEXT_MARGIN
}

export interface PlannedStep {
  label: string
  /** The parts this step covers (their `scope`s go into the step's instruction). */
  tasks: PlannedTask[]
  /** Output budget for this step. */
  maxTokens: number
}

function joinLabels(tasks: PlannedTask[]): string {
  const text = tasks.map((t) => t.label).join(' · ')
  return text.length > 90 ? `${text.slice(0, 87)}…` : text
}

/**
 * Fits the parts to the model. `inputTokens` is the fixed input every call carries (system
 * prompt, brief/background, current source); `baseOutput` is output every plan needs on top
 * of the parts (a new project's foundation). `wholeLabel` names the single step when
 * everything fits in one call.
 */
export function packTasks(
  tasks: PlannedTask[],
  capability: ModelCapability,
  opts: { inputTokens: number; baseOutput?: number; wholeLabel: string }
): PlannedStep[] {
  const budget = callOutputBudget(capability)
  const base = opts.baseOutput ?? 0
  const sizes = tasks.map((t) => SIZE_TOKENS[t.size])
  const total = base + sizes.reduce((a, b) => a + b, 0)

  // Everything in one call when it fits both the output budget and the context window.
  if (total <= budget && fitsContext(capability, opts.inputTokens, total)) {
    return [{ label: opts.wholeLabel, tasks, maxTokens: Math.max(MIN_CALL_OUTPUT_TOKENS, Math.min(budget, Math.ceil(total * 1.5))) }]
  }

  // Otherwise pack parts, in order, into as few calls as fit. A part bigger than a whole
  // call still gets its own step (the build loop's truncation guard scopes it down further).
  // When the input itself is what doesn't fit, each part gets its own step, so each can be
  // sent only the pages it touches (see `pagesForStep`).
  const onePerStep = !fitsContext(capability, opts.inputTokens, Math.min(total, budget))
  const steps: PlannedStep[] = []
  let current: PlannedTask[] = []
  let used = base
  tasks.forEach((task, i) => {
    const size = sizes[i]
    if (current.length > 0 && (onePerStep || used + size > budget)) {
      steps.push({ label: joinLabels(current), tasks: current, maxTokens: budget })
      current = []
      used = 0
    }
    current.push(task)
    used += size
  })
  if (current.length > 0 || steps.length === 0) steps.push({ label: joinLabels(current), tasks: current, maxTokens: budget })
  return steps
}

/**
 * For a change: the pages to send with one step. Everything when the whole project fits the
 * context window alongside the step's output; otherwise only the files the step's parts
 * touch (renderer.html always, as the entry page), so a big project still fits.
 */
export function pagesForStep(
  step: PlannedStep,
  allFiles: Record<string, number>,
  capability: ModelCapability,
  fixedInputTokens: number
): { files: string[]; partial: boolean } {
  const all = Object.keys(allFiles)
  const allTokens = Object.values(allFiles).reduce((a, b) => a + b, 0)
  if (fitsContext(capability, fixedInputTokens + allTokens, step.maxTokens)) return { files: all, partial: false }
  const wanted = new Set(['renderer.html', ...step.tasks.flatMap((t) => t.files ?? [])])
  return { files: all.filter((f) => wanted.has(f)), partial: true }
}

const SIZES: readonly TaskSize[] = ['S', 'M', 'L']

/** Reads the planning call's JSON reply (tolerating code fences and stray text around it).
 *  Returns null when it isn't a usable plan, so the caller falls back. */
export function parsePlannedTasks(text: string, knownFiles?: string[]): PlannedTask[] | null {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start < 0 || end <= start) return null
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(raw)) return null
  const known = knownFiles ? new Set(knownFiles) : null
  const tasks: PlannedTask[] = []
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const label = typeof r.label === 'string' ? r.label.trim().slice(0, 60) : ''
    const scope = typeof r.scope === 'string' ? r.scope.trim().slice(0, 600) : ''
    if (!label || !scope) continue
    const size = SIZES.includes(r.size as TaskSize) ? (r.size as TaskSize) : 'M'
    const files = Array.isArray(r.files)
      ? r.files.filter((f): f is string => typeof f === 'string' && (!known || known.has(f)))
      : undefined
    tasks.push({ label, scope, size, ...(files && files.length ? { files } : {}) })
  }
  return tasks.length ? tasks : null
}

/** Rough output size of a new project from its brief, for the pre-build estimate (which
 *  makes no model call, so it can't see the real plan yet). */
export function estimateBuildOutputTokens(briefChars: number): number {
  return Math.min(90_000, Math.max(8_000, FOUNDATION_TOKENS + Math.round((briefChars / 4) * 6)))
}
