import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { mediaSlug, mightAskForMedia, parseMediaJson } from '../src/mediaGen.js'
import { addProModel, modelEnabled, readModelAccess, removeProModel, writeModelAccess } from '../src/modelAccess.js'
import { searchOpenRouter } from '../src/openrouterCatalog.js'
import { proImageModels, proTextModels, proVideoModels, videoCostUsd, videoSeconds } from '../src/proModels.js'

function freshHome(): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'caspian-media-'))
  process.env.CASPIAN_HOME = home
  return home
}

test('mightAskForMedia: a request to make a picture or video, not code about them', () => {
  assert.equal(mightAskForMedia('make me a logo for this app'), true)
  assert.equal(mightAskForMedia('generate a 5 second video of waves'), true)
  assert.equal(mightAskForMedia('fix the bug in the login form'), false)
  assert.equal(mightAskForMedia('what does this image component do?'), false)
})

test('parseMediaJson: the classifier’s answer → a request, or null', () => {
  assert.deepEqual(parseMediaJson('{"kind":"video","prompt":"waves at dusk","aspect":"16:9","seconds":40,"name":"Waves At Dusk"}'), {
    kind: 'video',
    prompt: 'waves at dusk',
    aspectRatio: '16:9',
    seconds: 15,
    name: 'waves-at-dusk'
  })
  assert.equal(parseMediaJson('{"kind":"none","prompt":""}'), null)
  assert.equal(parseMediaJson('not json'), null)
  assert.equal(parseMediaJson('{"kind":"image","prompt":"a fox","aspect":"7:5"}')?.aspectRatio, undefined)
})

test('mediaSlug: a short, safe file name', () => {
  assert.equal(mediaSlug('A fox in the snow!'), 'fox-in-the-snow')
  assert.equal(mediaSlug('***'), 'generated')
  assert.ok(mediaSlug('x'.repeat(200)).length <= 48)
})

test('videos: the nearest length a model makes, and a rough price', () => {
  const veo = proVideoModels().find((m) => m.id === 'google/veo-3.1-fast')!
  assert.equal(videoSeconds(veo, 7), 6)
  assert.equal(videoSeconds(veo, 30), 8)
  assert.equal(videoCostUsd(veo, 8), 0.96)
  assert.equal(videoCostUsd({ id: 'x/y', label: 'y' }, 8), null)
})

test('added models: listed with the shipped ones, kept when switches change, removable', () => {
  freshHome()
  addProModel({ id: 'moonshotai/kimi-k3', label: 'Kimi K3', kind: 'text', inputPerM: 0.2, outputPerM: 16 })
  addProModel({ id: 'recraft/recraft-v4', label: 'Recraft V4', kind: 'image' })
  const access = readModelAccess()
  assert.ok(proTextModels(access).some((m) => m.id === 'moonshotai/kimi-k3' && m.added))
  assert.ok(proImageModels(access).some((m) => m.id === 'recraft/recraft-v4'))
  assert.ok(!proTextModels(access).some((m) => m.id === 'recraft/recraft-v4'))
  // A save that only changes switches (the drawer, caspian models off) keeps them.
  writeModelAccess({ disabledTools: [], disabledModels: { 'caspian-pro': ['moonshotai/kimi-k3'] } })
  assert.equal(readModelAccess().addedModels?.length, 2)
  assert.equal(modelEnabled('caspian-pro', 'moonshotai/kimi-k3'), false)
  // Adding it again turns it back on.
  addProModel({ id: 'moonshotai/kimi-k3', label: 'Kimi K3', kind: 'text' })
  assert.equal(modelEnabled('caspian-pro', 'moonshotai/kimi-k3'), true)
  removeProModel('moonshotai/kimi-k3')
  assert.deepEqual(readModelAccess().addedModels?.map((m) => m.id), ['recraft/recraft-v4'])
  // Junk in the file is dropped, not trusted.
  writeModelAccess({ disabledTools: [], disabledModels: {}, addedModels: [{ id: '../etc', label: 'x', kind: 'text' }] })
  assert.equal(readModelAccess().addedModels, undefined)
})

test('searchOpenRouter: every word must match; id and name rank above description', async () => {
  const home = freshHome()
  const models = [
    { id: 'acme/fast-coder', label: 'Acme Fast Coder', kind: 'text', description: 'A quick model.' },
    { id: 'acme/slow', label: 'Acme Slow', kind: 'text', description: 'Not a fast coder at all.' },
    { id: 'acme/paint', label: 'Acme Paint', kind: 'image', description: 'Pictures.' },
    { id: 'acme/reel', label: 'Acme Reel', kind: 'video', description: 'Clips.', durations: [5] }
  ]
  // A fresh copy on disk is used as-is (no network).
  writeFileSync(path.join(home, 'openrouter-models.json'), JSON.stringify({ at: Date.now(), models }))
  assert.deepEqual((await searchOpenRouter('fast coder')).map((m) => m.id), ['acme/fast-coder', 'acme/slow'])
  assert.deepEqual((await searchOpenRouter('acme', { kind: 'video' })).map((m) => m.id), ['acme/reel'])
  assert.deepEqual((await searchOpenRouter('image')).map((m) => m.id), ['acme/paint'])
  assert.deepEqual(await searchOpenRouter('   '), [])
  assert.ok(readFileSync(path.join(home, 'openrouter-models.json'), 'utf-8').includes('acme/reel'))
})

test('extractTextToolCalls: tool calls a small model writes as text are real calls', async () => {
  const { extractTextToolCalls } = await import('../src/ollama.js')
  const names = ['search', 'read']
  // plain JSON
  let r = extractTextToolCalls('{"name": "search", "arguments": {"pattern": "print"}}', names)
  assert.deepEqual(r.calls, [{ name: 'search', arguments: { pattern: 'print' } }])
  assert.equal(r.rest, '')
  // fenced, with "parameters"
  r = extractTextToolCalls('```json\n{"name":"read","parameters":{"path":"a.py"}}\n```', names)
  assert.deepEqual(r.calls, [{ name: 'read', arguments: { path: 'a.py' } }])
  // <tool_call> tags around prose
  r = extractTextToolCalls('Let me look.\n<tool_call>\n{"name":"read","arguments":{"path":"b.py"}}\n</tool_call>', names)
  assert.equal(r.calls.length, 1)
  assert.equal(r.rest, 'Let me look.')
  // arguments as a string
  r = extractTextToolCalls('{"name":"search","arguments":"{\\"pattern\\":\\"x\\"}"}', names)
  assert.deepEqual(r.calls[0].arguments, { pattern: 'x' })
  // not tools we have, prose, or JSON that is just an answer: untouched
  for (const text of ['{"name": "rm", "arguments": {}}', 'It prints hello.', '{"answer": 42}', '{broken json']) {
    r = extractTextToolCalls(text, names)
    assert.equal(r.calls.length, 0)
    assert.equal(r.rest, text.trim())
  }
})
