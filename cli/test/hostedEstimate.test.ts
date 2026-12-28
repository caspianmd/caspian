import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { addUsage, runBuiltinAgent } from '../src/builtinAgent.js'
import { modelTableCachePath } from '../src/config.js'
import { hostedCostText, hostedEstimate, hostedPreflight, type Session } from '../src/copilot.js'
import { chargedText, estimateCostText, estimateHostedRun, estimateRangeText, newBill, stoppedText, TINY_USD } from '../src/hostedEstimate.js'

const prices = { inputPerM: 0.75, outputPerM: 3.75 }
const run = (promptChars: number, repoTokens: number) =>
  estimateHostedRun({ fixedChars: 3600, promptChars, repoTokens, contextWindowTokens: 1_000_000, maxOutputTokens: 32_000, prices })

test('a small request is most likely under 1¢', () => {
  const e = run(60, 100)
  assert.ok(e.inputTokens.low < 1200, `${e.inputTokens.low}`)
  assert.ok(e.costUsd.typical < TINY_USD)
  assert.ok(e.costUsd.low < e.costUsd.typical && e.costUsd.typical < e.costUsd.high)
  assert.match(estimateRangeText(e.costUsd.low, e.costUsd.high), /^under 1¢ to about \$0\.0\d$/)
})

test('a medium request costs more than a small one', () => {
  const small = run(60, 100)
  const medium = run(12_000, 60_000)
  assert.ok(medium.inputTokens.typical > small.inputTokens.typical * 3)
  assert.ok(medium.costUsd.typical >= TINY_USD)
  assert.ok(medium.costUsd.high > small.costUsd.high)
})

test('a large request gets more steps and a much higher range', () => {
  const medium = run(12_000, 60_000)
  const large = run(200_000, 500_000)
  assert.ok(large.steps.high > medium.steps.high)
  assert.ok(large.inputTokens.low > 50_000)
  assert.ok(large.costUsd.low > TINY_USD)
  assert.match(estimateRangeText(large.costUsd.low, large.costUsd.high), /^about \$[\d.]+ to \$[\d.]+$/)
})

test('how estimates and charges are written', () => {
  assert.equal(estimateRangeText(0.001, 0.009), 'under 1¢')
  assert.equal(estimateRangeText(0.021, 0.3), 'about $0.02 to $0.30')
  assert.equal(estimateRangeText(0.021, 0.022), 'about $0.02')
  assert.equal(estimateCostText({ costUsd: 0.004 }), 'under 1¢')
  assert.equal(estimateCostText({ costUsd: 0.2, costLowUsd: 0.05, costHighUsd: 0.6 }), 'about $0.05 to $0.60')
  assert.equal(chargedText(0.00123), '$0.0012')
  assert.equal(chargedText(0.00001), 'under $0.0001')
  assert.equal(chargedText(0.25), '$0.25')
})

test('a model missing from the price table is priced at default rates and says so', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'caspian-estimate-'))
  const before = process.env.CASPIAN_HOME
  process.env.CASPIAN_HOME = home
  try {
    // A fresh cached table, so nothing is fetched.
    await writeFile(modelTableCachePath(), JSON.stringify({ pricing: { gemini: { 'gemini-3.8-flash': { inputPerM: 0.75, outputPerM: 3.75, tokensPerSec: 110 } } } }))
    const session = { cwd: home, allowShell: false, repo: { totalTokens: 100 } } as unknown as Session
    const listed = await hostedEstimate(session, { kind: 'caspian-pro', model: 'google/gemini-3.8-flash' }, 'hello', 'edit')
    const unlisted = await hostedEstimate(session, { kind: 'caspian-pro', model: 'nobody/unheard-of' }, 'hello', 'edit')
    assert.equal(listed.defaultRates, false)
    assert.equal(unlisted.defaultRates, true)
    assert.ok(unlisted.costUsd.high > 0)
    assert.doesNotMatch(hostedCostText(listed), /default rates/)
    assert.match(hostedCostText(unlisted), /default rates/)
  } finally {
    if (before === undefined) delete process.env.CASPIAN_HOME
    else process.env.CASPIAN_HOME = before
    await rm(home, { recursive: true, force: true })
  }
})

test('a run’s cost is what OpenRouter reports, summed over its steps', async () => {
  const events = [
    { choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 40, completion_tokens: 2, cost: 0.0012 } }
  ]
  const realFetch = globalThis.fetch
  const key = process.env.OPENROUTER_API_KEY
  process.env.OPENROUTER_API_KEY = 'sk-or-test'
  globalThis.fetch = (async () => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n')) as typeof fetch
  try {
    const result = await runBuiltinAgent({
      engine: { kind: 'caspian-pro', model: 'google/gemini-3.8-flash' },
      prompt: 'hello', cwd: os.tmpdir(), mode: 'ask', allowShell: false, onText: () => undefined, onTool: () => undefined
    })
    assert.equal(result.usage?.costUsd, 0.0012)
  } finally {
    globalThis.fetch = realFetch
    if (key === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = key
  }
  const step = { inputTokens: 1, outputTokens: 1, costUsd: 0.5 }
  assert.equal(addUsage(addUsage(undefined, step), step).costUsd, 1)
  // One step without a figure means there is no true total to show.
  assert.equal(addUsage(addUsage(undefined, { inputTokens: 1, outputTokens: 1 }), step).costUsd, undefined)
})

/** Runs `fn` as if at a terminal, typing `reply` at the first prompt. Returns what was shown. */
async function atTerminal<T>(reply: string, fn: () => Promise<T>): Promise<{ result: T; shown: string }> {
  const input = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void }
  input.isTTY = true
  input.setRawMode = () => undefined
  const realIn = Object.getOwnPropertyDescriptor(process, 'stdin')!
  const realTty = process.stdout.isTTY
  const realWrite = process.stdout.write.bind(process.stdout)
  let shown = ''
  let typed = false
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => input })
  process.stdout.isTTY = true
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    // The test runner reports over stdout in bytes; only the prompt's text is captured.
    if (typeof chunk !== 'string') return (realWrite as (...a: unknown[]) => boolean)(chunk, ...rest)
    shown += chunk
    if (!typed && shown.includes('[Y/n]')) {
      typed = true
      setImmediate(() => input.write(`${reply}\r`))
    }
    return true
  }) as typeof process.stdout.write
  try {
    return { result: await fn(), shown }
  } finally {
    process.stdout.write = realWrite
    process.stdout.isTTY = realTty
    Object.defineProperty(process, 'stdin', realIn)
  }
}

test('under 1¢, a run that can edit still asks; only a read-only question just runs', async () => {
  const tiny = {
    steps: { low: 1, high: 8 },
    inputTokens: { low: 1, typical: 1, high: 1 },
    outputTokens: { low: 1, typical: 1, high: 1 },
    costUsd: { low: 0.001, typical: 0.002, high: 0.003 },
    defaultRates: false
  }
  const engine = { kind: 'caspian-pro', model: 'google/gemini-3.8-flash' } as const
  const session = { allowShell: false, yes: false, repo: { isGit: true } } as unknown as Session
  const yes = await atTerminal('', () => hostedPreflight(session, engine, tiny, 'edit'))
  assert.equal(yes.result, true)
  assert.match(yes.shown, /Estimated cost: under 1¢\. Run\? It may edit files\./)
  const no = await atTerminal('n', () => hostedPreflight(session, engine, tiny, 'edit'))
  assert.equal(no.result, false)
  const question = await atTerminal('n', () => hostedPreflight(session, engine, tiny, 'ask'))
  assert.equal(question.result, true)
  assert.doesNotMatch(question.shown, /\[Y\/n\]/)
  const dear = { ...tiny, costUsd: { low: 0.02, typical: 0.05, high: 0.2 } }
  assert.equal((await atTerminal('n', () => hostedPreflight(session, engine, dear, 'ask'))).result, false)
})

/** Runs the agent against stubbed OpenRouter responses, one per step. */
async function billFor(steps: (() => Promise<Response>)[]) {
  const realFetch = globalThis.fetch
  const key = process.env.OPENROUTER_API_KEY
  process.env.OPENROUTER_API_KEY = 'sk-or-test'
  let i = 0
  globalThis.fetch = (async () => steps[i++]!()) as typeof fetch
  const bill = newBill()
  try {
    await assert.rejects(runBuiltinAgent({
      bill, engine: { kind: 'caspian-pro', model: 'google/gemini-3.8-flash' },
      prompt: 'hello', cwd: os.tmpdir(), mode: 'ask', allowShell: false, onText: () => undefined, onTool: () => undefined
    }))
  } finally {
    globalThis.fetch = realFetch
    if (key === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = key
  }
  return bill
}

test('a stopped or failed run says what was charged, or that it may still be', async () => {
  const toolStep = async () => new Response([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'no_such_tool', arguments: '{}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, cost: 0.002 } }
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))
  const lost = async (): Promise<Response> => {
    throw new Error('aborted')
  }
  const refused = async () => new Response('{"error":{"message":"no credit"}}', { status: 402 })

  assert.equal(stoppedText(await billFor([lost])), 'OpenRouter may still bill for what ran. Check https://openrouter.ai/activity')
  assert.equal(stoppedText(await billFor([toolStep, lost])), 'OpenRouter charged $0.0020 before the run stopped. It may also bill for what was cut off: https://openrouter.ai/activity')
  assert.equal(stoppedText(await billFor([toolStep, refused])), 'OpenRouter charged $0.0020 before the run stopped.')
  assert.equal(stoppedText(await billFor([refused])), null)
})
