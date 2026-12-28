import assert from 'node:assert/strict'
import { cleanProjectName, cheapestNamingModel } from '../src/main/canvas/projectNaming'
import type { ModelTable } from '../src/main/canvas/modelTable'

assert.equal(cleanProjectName('"Budget Tracker"'), 'Budget Tracker')
assert.equal(cleanProjectName('Title: Weekly Meal Planner\nHere is why'), 'Weekly Meal Planner')
assert.equal(cleanProjectName('Personal Finance Dashboard'), 'Personal Finance')
assert.equal(cleanProjectName(''), '')
assert.ok(Array.from(cleanProjectName('abcdefghijklmnopqrstuvwxyz')).length <= 20)
assert.ok(Array.from(cleanProjectName(String.fromCodePoint(0x1f600).repeat(25))).length <= 20)

const table: ModelTable = {
  pricing: { openai: {
    'gpt-6-astra': { inputPerM: 10, outputPerM: 50, tokensPerSec: 40 },
    'gpt-6-luna': { inputPerM: 0.1, outputPerM: 0.5, tokensPerSec: 140 },
    'gpt-6.1-sol': { inputPerM: 2, outputPerM: 10, tokensPerSec: 100 }
  } },
  capability: {}, defaultCapability: { contextWindow: 128000, maxOutputTokens: 8000 },
  defaultPricing: { inputPerM: 3, outputPerM: 15, tokensPerSec: 60 },
  openRouterVendors: { openai: 'openai' }
}
assert.equal(cheapestNamingModel('codex', table), 'gpt-6-luna')
// Selection must follow refreshed pricing instead of always using the same model.
table.pricing.openai!['gpt-6.1-sol'].inputPerM = 0
table.pricing.openai!['gpt-6.1-sol'].outputPerM = 0
assert.equal(cheapestNamingModel('codex', table), 'gpt-6.1-sol')
assert.equal(cheapestNamingModel('gemini', table), 'flash-lite')
console.log('Project naming checks passed.')
