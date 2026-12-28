import { AsyncLocalStorage } from 'node:async_hooks'

/** What OpenRouter says it charged for one build, change or answer, summed over its model calls.
 *  Kept per async call chain, so runs that overlap don't count each other's. */
const meter = new AsyncLocalStorage<{ usd: number; calls: number; unreported: boolean }>()

/** Called with each OpenRouter response's `usage.cost`. */
export function noteRunCost(cost: unknown): void {
  const m = meter.getStore()
  if (!m) return
  m.calls++
  if (typeof cost === 'number' && Number.isFinite(cost)) m.usd += cost
  else m.unreported = true
}

/** `costUsd` is absent when no OpenRouter call was made, or one of them reported no cost. */
export async function meterRunCost<T>(run: () => Promise<T>): Promise<{ result: T; costUsd?: number }> {
  const m = { usd: 0, calls: 0, unreported: false }
  const result = await meter.run(m, run)
  return { result, costUsd: m.calls && !m.unreported ? m.usd : undefined }
}
