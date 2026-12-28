import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReport, reportLines, requestTotal, wordWrap, type ReportInput } from '../src/sessionReport.js'

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  savings: {
    baseline: { agent: 'claude-code', model: 'claude-opus-5-5' },
    totals: {
      api: { actualUsd: 0, baselineUsd: 0, savedTokens: 0, unpriced: 0 },
      plan: { actualUsd: 0.4, baselineUsd: 2, savedTokens: 19000.4, unpriced: 1 }
    }
  },
  counters: {
    outcomes: { completed: 3, cancelled: 1, stopped: 1, failed: 0 },
    tiers: { fast: 2, balanced: 2, capable: 0, none: 1 },
    redone: 1,
    calls: [{ agent: 'claude-code', model: 'claude-sonnet-5-5', paid: 'plan', calls: 4, inputTokens: 30000, outputTokens: 2000 }],
    durationSec: 840
  },
  ...over
})

test('buildReport: the session\'s counters, numbers rounded', () => {
  const r = buildReport(input())
  assert.equal(requestTotal(r), 5)
  assert.equal(r.requests.redone, 1)
  assert.equal(r.savings?.plan.savedTokens, 19000)
  assert.equal(r.savings?.unpriced, 1)
})

test('wordWrap: breaks at spaces, never inside a word', () => {
  assert.deepEqual(wordWrap('one two three four', 9), ['one two', 'three', 'four'])
  assert.deepEqual(wordWrap('averyveryverylongword x', 5), ['averyveryverylongword', 'x'])
})

test('reportLines: the numbers, as a table', () => {
  const text = reportLines(buildReport(input())).join('\n')
  assert.match(text, /Requests +│ 3 done · 1 stopped · 1 cancelled · 1 sent again/)
  assert.match(text, /Routing +│ fast 2 · balanced 2 · no triage 1/)
  assert.match(text, /4 calls · 32K tokens/)
  assert.match(text, /Savings +│ ~19K .* tokens saved/)
  assert.match(text, /┌─+┬─+┐/)
})
