import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rankLocalDecisionModels, runLocalDecision } from '../src/localAutopilot.js'
import { parseModelTable } from '../src/estimate.js'

test('local selection compares every offered model by input AND output cost, authentication and quota', () => {
  const table = parseModelTable({ pricing: {
    anthropic: { 'claude-opus-5-5': { inputPerM: 4, outputPerM: 20, tokensPerSec: 40 }, 'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 } },
    openai: { 'gpt-6-luna': { inputPerM: .1, outputPerM: .5, tokensPerSec: 120 } },
    gemini: { 'gemini-lite': { inputPerM: .05, outputPerM: .25, tokensPerSec: 100 } }
  }, toolModels: { gemini: { 'flash-lite': 'gemini/gemini-lite' } } })!
  const tools = [
    { agent: 'claude-code' as const, usable: true, room: true, models: ['claude-opus-5-5', 'claude-haiku-4-5-20251001'] },
    { agent: 'codex' as const, usable: true, room: true, models: ['gpt-6-luna'] },
    { agent: 'gemini' as const, usable: true, room: true, models: ['flash-lite'] }
  ]
  assert.equal(rankLocalDecisionModels(tools, table)[0].agent, 'gemini')
  tools[2].usable = false
  assert.equal(rankLocalDecisionModels(tools, table)[0].agent, 'codex')
  tools[1].room = false
  assert.equal(rankLocalDecisionModels(tools, table)[0].model, 'claude-haiku-4-5-20251001')
  table.pricing.anthropic['claude-opus-5-5'] = { inputPerM: .01, outputPerM: .01, tokensPerSec: 40 }
  assert.equal(rankLocalDecisionModels(tools, table)[0].model, 'claude-opus-5-5', 'selection follows current prices, not hardcoded fast-model names')
  assert.equal(rankLocalDecisionModels([{ agent: 'cursor', usable: true, room: true, models: ['auto', 'claude-opus-5-5'] }], table)[0].cost, 45)
})
test('local tool/model failures fall through in price order, with no implicit model default', async () => {
  const tried: string[] = []
  const result = await runLocalDecision([{ agent: 'gemini', model: 'flash-lite', cost: 1 }, { agent: 'codex', model: 'gpt-6-luna', cost: 2 }],
    { system: 'classify', prompt: 'question', maxTokens: 500, timeoutMs: 1000 }, async (agent, request) => {
      tried.push(`${agent}/${request.model}`); if (agent === 'gemini') throw new Error('Account cannot use that model'); return 'question'
    })
  assert.equal(result, 'question'); assert.deepEqual(tried, ['gemini/flash-lite', 'codex/gpt-6-luna'])
  await assert.rejects(runLocalDecision([], { system: '', prompt: '', maxTokens: 500, timeoutMs: 1000 }, async () => ''), /No authenticated AI tool/)
})
