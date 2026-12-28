/**
 * What a run of the built-in agent on OpenRouter is likely to cost, worked out from the text it
 * is about to send and the model's list prices. No model call. Shared with the desktop app, so
 * nothing here may depend on Node.
 *
 * An agent run can take one step or many, and each step sends the conversation so far again, so
 * the answer is a range rather than one figure.
 */

export interface TokenPrices {
  inputPerM: number
  outputPerM: number
}

export interface HostedEstimate {
  steps: { low: number; high: number }
  inputTokens: { low: number; typical: number; high: number }
  outputTokens: { low: number; typical: number; high: number }
  costUsd: { low: number; typical: number; high: number }
}

/** Below this, an estimate is shown as "under 1¢" and isn't worth a confirmation. */
export const TINY_USD = 0.01

const CHARS_PER_TOKEN = 4
/** Tool results, checks and the model's own notes added to the history each step. */
const STEP_OVERHEAD_TOKENS = 150
/** Agents compact their history once it reaches about this share of the context window. */
const COMPACT_AT = 0.5

export const tokensOf = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN)

export const costOf = (inputTokens: number, outputTokens: number, p: TokenPrices): number =>
  (inputTokens * p.inputPerM + outputTokens * p.outputPerM) / 1_000_000

export function estimateHostedRun(o: {
  /** The system prompt and tool definitions, resent every step. */
  fixedChars: number
  /** The request with its context, also resent every step. */
  promptChars: number
  /** The size of the project, which limits how much there is to read. */
  repoTokens: number
  contextWindowTokens: number
  maxOutputTokens: number
  prices: TokenPrices
}): HostedEstimate {
  const prompt = tokensOf(o.promptChars)
  const first = tokensOf(o.fixedChars) + prompt
  const run = (steps: number, read: number, output: number): { input: number; output: number } => {
    const written = Math.min(output, o.maxOutputTokens * steps)
    const growth = (read + written) / steps + STEP_OVERHEAD_TOKENS
    let input = 0
    for (let i = 0; i < steps; i++) input += first + Math.min(i * growth, o.contextWindowTokens * COMPACT_AT)
    return { input: Math.round(input), output: Math.round(written) }
  }
  // Low: answered in one go. Typical: a look, an edit and a finish. High: a longer hunt through
  // the project. A longer request usually asks for more work, so output grows with it.
  const highSteps = 8 + Math.min(8, Math.floor(prompt / 2000))
  const low = run(1, 0, 200 + Math.round(prompt * 0.1))
  const typical = run(3, Math.min(o.repoTokens, 3000), 800 + prompt)
  const high = run(highSteps, Math.min(o.repoTokens, 20_000 + prompt * 2), Math.min(32_000, 3000 + prompt * 2))
  return {
    steps: { low: 1, high: highSteps },
    inputTokens: { low: low.input, typical: typical.input, high: high.input },
    outputTokens: { low: low.output, typical: typical.output, high: high.output },
    costUsd: {
      low: costOf(low.input, low.output, o.prices),
      typical: costOf(typical.input, typical.output, o.prices),
      high: costOf(high.input, high.output, o.prices)
    }
  }
}

const dollars = (n: number): string => (n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`)

/** One estimated figure: "about $0.04", or "under 1¢". */
export const estimateText = (usd: number): string => (usd < TINY_USD ? 'under 1¢' : `about ${dollars(usd)}`)

/** An estimated range: "about $0.02 to $0.30", "under 1¢ to about $0.03" or "under 1¢". */
export function estimateRangeText(low: number, high: number): string {
  if (high < TINY_USD) return 'under 1¢'
  if (low < TINY_USD) return `under 1¢ to about ${dollars(high)}`
  return dollars(low) === dollars(high) ? `about ${dollars(high)}` : `about ${dollars(low)} to ${dollars(high)}`
}

/** An estimate that may or may not carry a range, as one phrase. */
export const estimateCostText = (e: { costUsd: number; costLowUsd?: number; costHighUsd?: number }): string =>
  e.costLowUsd !== undefined && e.costHighUsd !== undefined ? estimateRangeText(e.costLowUsd, e.costHighUsd) : estimateText(e.costUsd)

/** What was actually charged, which is often a fraction of a cent. */
export function chargedText(usd: number): string {
  if (usd <= 0) return '$0'
  if (usd < 0.0001) return 'under $0.0001'
  return usd < TINY_USD ? `$${usd.toFixed(4)}` : dollars(usd)
}

/** What OpenRouter has reported charging for one run's calls so far, and how many calls were
 *  sent without a figure coming back: stopped, failed, or still running. */
export interface Bill {
  usd: number
  reported: number
  open: number
}
export const newBill = (): Bill => ({ usd: 0, reported: 0, open: 0 })
export const ACTIVITY_URL = 'https://openrouter.ai/activity'

/** What to say after a run that was stopped or failed. Null when nothing was sent. */
export function stoppedText(b: Bill): string | null {
  if (!b.reported) return b.open ? `OpenRouter may still bill for what ran. Check ${ACTIVITY_URL}` : null
  const rest = b.open ? ` It may also bill for what was cut off: ${ACTIVITY_URL}` : ''
  return `OpenRouter charged ${chargedText(b.usd)} before the run stopped.${rest}`
}
