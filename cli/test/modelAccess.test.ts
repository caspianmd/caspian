import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { enabledModels, modelAccessPath, modelEnabled, readModelAccess, toolEnabled, writeModelAccess } from '../src/modelAccess.js'
import { modelForTier } from '../src/routing.js'
import { decisionModels, findExecutable } from '../src/agents.js'

// Every test here works in its own ~/.caspian.
function freshHome(): void {
  process.env.CASPIAN_HOME = mkdtempSync(path.join(os.tmpdir(), 'caspian-models-'))
}

test('modelAccess: nothing turned off without a file, and a bad file counts as nothing', () => {
  freshHome()
  assert.deepEqual(readModelAccess(), { disabledTools: [], disabledModels: {} })
  writeFileSync(modelAccessPath(), '{ not json')
  assert.equal(toolEnabled('claude-code'), true)
  assert.equal(modelEnabled('codex', 'gpt-5.5'), true)
})

test('modelAccess: turned-off tools and models are skipped, and the file is re-read when it changes', () => {
  freshHome()
  writeModelAccess({ disabledTools: ['grok'], disabledModels: { 'claude-code': ['claude-opus-5-5'], codex: [] } })
  assert.equal(toolEnabled('grok'), false)
  assert.equal(modelEnabled('grok', 'grok-4.7'), false)
  assert.equal(modelEnabled('claude-code', 'claude-opus-5-5'), false)
  assert.equal(modelEnabled('claude-code', 'claude-sonnet-5-5'), true)
  assert.deepEqual(enabledModels('claude-code', ['claude-opus-5-5', 'claude-sonnet-5-5']), ['claude-sonnet-5-5'])
  // Empty lists aren't kept.
  assert.deepEqual(readModelAccess().disabledModels, { 'claude-code': ['claude-opus-5-5'] })
  writeModelAccess({ disabledTools: [], disabledModels: {} })
  assert.equal(toolEnabled('grok'), true)
})

test('modelForTier: a turned-off tier model falls back to the nearest tier, then any model left on', () => {
  freshHome()
  const config = { models: { codex: { fast: 'gpt-6-luna', balanced: 'gpt-6.1-sol', capable: 'gpt-6-astra' } } }
  assert.equal(modelForTier(config, 'codex', 'capable'), 'gpt-6-astra')
  writeModelAccess({ disabledTools: [], disabledModels: { codex: ['gpt-6-astra'] } })
  assert.equal(modelForTier(config, 'codex', 'capable'), 'gpt-6.1-sol')
  writeModelAccess({ disabledTools: [], disabledModels: { codex: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna'] } })
  assert.equal(modelForTier(config, 'codex', 'capable'), 'gpt-5.5')
})

test('a turned-off tool counts as not installed, and its turned-off models are not offered', async () => {
  freshHome()
  writeModelAccess({ disabledTools: ['claude-code'], disabledModels: { codex: ['gpt-5.5'] } })
  assert.equal(findExecutable('claude-code'), null)
  assert.ok(!(await decisionModels('codex')).includes('gpt-5.5'))
})
