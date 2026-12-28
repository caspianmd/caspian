import { AsyncLocalStorage } from 'node:async_hooks'
import type { Bill } from '../../../cli/src/hostedEstimate.js'

/** What OpenRouter says it charged for one build, change or answer, over its model calls. Kept
 *  per async call chain, so runs that overlap don't count each other's. */
const meter = new AsyncLocalStorage<Bill>()

/** A request is about to be sent. */
export function noteRunCall(): void {
  const b = meter.getStore()
  if (b) b.open++
}

/** OpenRouter turned the request down with an error status, so nothing is billed for it. */
export function noteRunRejected(): void {
  const b = meter.getStore()
  if (b?.open) b.open--
}

/** A response's `usage.cost`. */
export function noteRunCost(cost: unknown): void {
  const b = meter.getStore()
  if (!b || typeof cost !== 'number' || !Number.isFinite(cost)) return
  if (b.open) b.open--
  b.reported++
  b.usd += cost
}

/** Runs `run`, adding its calls to `bill` — which stays readable if it throws or is stopped. */
export const meterRunCost = <T>(bill: Bill, run: () => Promise<T>): Promise<T> => meter.run(bill, run)
