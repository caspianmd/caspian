import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { childEnv } from '../src/agents.js'
import { engineProblem, parseEngine } from '../src/builtinAgent.js'
import { videoStatus } from '../src/mediaGen.js'
import { NO_KEY_MESSAGE, openrouterKey, openrouterKeyFile, openrouterKeySource, saveOpenrouterKey, withoutOpenRouterKey } from '../src/openrouter.js'
import { PRO_DEFAULT_MODEL } from '../src/proModels.js'

async function isolated(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'caspian-openrouter-'))
  const before = { home: process.env.CASPIAN_HOME, key: process.env.OPENROUTER_API_KEY }
  process.env.CASPIAN_HOME = home
  delete process.env.OPENROUTER_API_KEY
  try {
    await fn(home)
  } finally {
    for (const [name, value] of [['CASPIAN_HOME', before.home], ['OPENROUTER_API_KEY', before.key]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  }
}

test('no key: nothing is set, and the engine says how to add one', () => isolated(async () => {
  assert.equal(openrouterKey(), null)
  assert.equal(openrouterKeySource(), null)
  assert.equal(await engineProblem({ kind: 'caspian-pro', model: PRO_DEFAULT_MODEL }), NO_KEY_MESSAGE)
}))

test('a key from OPENROUTER_API_KEY wins over the saved one', () => isolated(async () => {
  saveOpenrouterKey('sk-or-file')
  process.env.OPENROUTER_API_KEY = ' sk-or-env '
  assert.equal(openrouterKey(), 'sk-or-env')
  assert.equal(openrouterKeySource(), 'env')
  assert.equal(await engineProblem({ kind: 'caspian-pro', model: PRO_DEFAULT_MODEL }), null)
}))

test('a saved key is owner-only, and clearing it leaves no key', () => isolated(async (home) => {
  saveOpenrouterKey(' sk-or-file\n')
  assert.equal(openrouterKeyFile(), path.join(home, 'openrouter.key'))
  assert.equal(openrouterKey(), 'sk-or-file')
  assert.equal(openrouterKeySource(), 'file')
  if (process.platform !== 'win32') assert.equal((await stat(openrouterKeyFile())).mode & 0o777, 0o600)
  assert.throws(() => saveOpenrouterKey('two words'))
  saveOpenrouterKey('')
  assert.equal(await readFile(openrouterKeyFile(), 'utf8'), '')
  assert.equal(openrouterKey(), null)
}))

test('AI tools and their commands never get the key', () => isolated(async () => {
  process.env.OPENROUTER_API_KEY = 'sk-or-env'
  assert.equal(childEnv().OPENROUTER_API_KEY, undefined)
  assert.equal(childEnv({ OTHER: '1' }).OTHER, '1')
  assert.deepEqual(withoutOpenRouterKey({ openrouter_api_key: 'x', A: '1' }), { A: '1' })
}))

test('older engine names still mean OpenRouter', () => {
  for (const word of ['openrouter', 'pro', 'caspian-pro', 'caspian']) assert.equal(parseEngine(word), 'caspian-pro', word)
})

test('video status reads the file count and error from OpenRouter', () => isolated(async () => {
  process.env.OPENROUTER_API_KEY = 'sk-or-env'
  const real = globalThis.fetch
  const seen: string[] = []
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url))
    return new Response(JSON.stringify({ id: 'j', status: 'failed', unsigned_urls: ['a', 'b'], error: { message: 'blocked' } }))
  }) as typeof fetch
  try {
    assert.deepEqual(await videoStatus('j'), { status: 'failed', files: 2, error: 'blocked' })
    assert.deepEqual(seen, ['https://openrouter.ai/api/v1/videos/j'])
  } finally {
    globalThis.fetch = real
  }
}))
