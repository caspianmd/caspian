import { readJsonFileSync } from './jsonFile.js'
import path from 'path'
import type { AgentId } from './agents.js'
import { CASPIAN_HOME, writeJson } from './config.js'
import type { Estimate, ModelPricing } from './estimate.js'

/**
 * Pre-flight estimates that learn from what changes actually took. After each change caspian
 * keeps the estimate it showed next to what the tool reported (tokens, turns) and how long it
 * ran. The next pre-flight scales its formula by the median actual/estimate ratio of that
 * tool's recent runs — on that model when there are enough, else on any of the tool's models —
 * so a tool that always reads twice what the formula guesses gets estimated that way.
 *
 * Kept in ~/.caspian/calibration.json, the last RUNS_KEPT changes.
 */

export type Metric = 'turns' | 'inputTokens' | 'outputTokens' | 'seconds'
const METRICS: readonly Metric[] = ['turns', 'inputTokens', 'outputTokens', 'seconds']

export interface RunSample {
  agent: AgentId
  model?: string
  /** Unix ms. */
  at: number
  estimate: Record<Metric, number>
  /** Only what the tool reported; `seconds` always. */
  actual: Partial<Record<Metric, number>>
}

export interface Calibration {
  /** actual/estimate per metric; missing = not enough runs to say. */
  factors: Partial<Record<Metric, number>>
  /** How many past runs the factors come from (0: uncalibrated). */
  runs: number
  /** Whether those were on this very model (else on the tool's other models). */
  sameModel: boolean
}

const RUNS_KEPT = 200
/** Recent runs looked at per estimate. */
const WINDOW = 20
/** Fewer than this many runs and the formula is shown as it is. */
export const MIN_RUNS = 3
/** One odd run (a huge refactor, a stuck tool) can't swing the estimate past these. */
const MIN_FACTOR = 0.2
const MAX_FACTOR = 5

const calibrationPath = (): string => path.join(CASPIAN_HOME, 'calibration.json')

let samples: RunSample[] | null = null

function load(): RunSample[] {
  if (samples) return samples
  const raw = readJsonFileSync<{ runs?: unknown }>(calibrationPath())
  samples = raw && Array.isArray(raw.runs) ? (raw.runs as RunSample[]).filter((r) => r && typeof r.agent === 'string' && r.estimate && r.actual) : []
  return samples
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Pure: the factors `runs` give for `agent`/`model`. Exported for tests. */
export function calibrationFrom(runs: readonly RunSample[], agent: AgentId, model: string | undefined): Calibration {
  const recent = (pool: RunSample[]): RunSample[] => pool.sort((a, b) => b.at - a.at).slice(0, WINDOW)
  const mine = runs.filter((r) => r.agent === agent)
  const sameModel = recent(mine.filter((r) => r.model === model))
  const pool = sameModel.length >= MIN_RUNS ? sameModel : recent(mine)
  if (pool.length < MIN_RUNS) return { factors: {}, runs: 0, sameModel: false }
  const factors: Partial<Record<Metric, number>> = {}
  for (const m of METRICS) {
    const ratios = pool.filter((r) => r.actual[m] !== undefined && r.estimate[m] > 0).map((r) => r.actual[m]! / r.estimate[m])
    if (ratios.length >= MIN_RUNS) factors[m] = Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, median(ratios)))
  }
  return { factors, runs: Object.keys(factors).length ? pool.length : 0, sameModel: pool === sameModel }
}

export function calibrationFor(agent: AgentId, model: string | undefined): Calibration {
  return calibrationFrom(load(), agent, model)
}

/** `e` scaled by `c`, with the cost worked out again from the scaled tokens. */
export function calibrate(e: Estimate, c: Calibration, pricing: ModelPricing): Estimate {
  const f = (m: Metric): number => c.factors[m] ?? 1
  const inputTokens = Math.round(e.inputTokens * f('inputTokens'))
  const outputTokens = Math.round(e.outputTokens * f('outputTokens'))
  return {
    turns: Math.max(1, Math.round(e.turns * f('turns'))),
    inputTokens,
    outputTokens,
    costUsd: (inputTokens * pricing.inputPerM + outputTokens * pricing.outputPerM) / 1_000_000,
    seconds: Math.max(1, Math.round(e.seconds * f('seconds')))
  }
}

let saving: Promise<void> = Promise.resolve()

/** After a change: what the formula said (uncalibrated) next to what happened. */
export function recordRun(sample: RunSample): void {
  const runs = load()
  runs.push(sample)
  if (runs.length > RUNS_KEPT) runs.splice(0, runs.length - RUNS_KEPT)
  saving = saving.then(() => writeJson(calibrationPath(), { runs }).catch(() => undefined))
}

/** Lets the last write land before the process exits. */
export const flushCalibration = (): Promise<void> => saving
