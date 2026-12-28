// Module tests for version history of a project's dist/ assets (src/main/canvas/canvasVersions.ts).
// Run: npm run test:versions
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ASSET_MAX_BYTES,
  ensureVersioned,
  getVersionsInfo,
  initVersions,
  resolveCandidate,
  setCurrentVersion,
  stageCandidate
} from '../src/main/canvas/canvasVersions'
import type { CanvasManifest } from '../shared/types'

let passed = 0
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`PASS  ${name}`)
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.stack : String(err)}`)
    process.exitCode = 1
  }
}

const manifest = { id: 'p', name: 'P', version: '1.0.0', author: '', apiVersion: 1, renderer: 'renderer.html', capabilities: [], schema: {} } as unknown as CanvasManifest
const HTML = '<!doctype html><script src="./app.js"></script>'
const dist = (dir: string, f: string): string => path.join(dir, 'dist', f)
const read = (dir: string, f: string): string => readFileSync(dist(dir, f), 'utf-8')

/** A project versioned before asset snapshots existed: v1 without 1.assets.json. */
async function legacyProject(): Promise<string> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'caspian-versions-'))
  mkdirSync(path.join(dir, 'dist'))
  writeFileSync(dist(dir, 'app.js'), 'v1')
  writeFileSync(dist(dir, 'lib.big.js'), 'x'.repeat(ASSET_MAX_BYTES + 1))
  await initVersions(dir, manifest, HTML)
  rmSync(path.join(dir, 'versions', '1.assets.json'))
  return dir
}

async function main(): Promise<void> {
  await test('an older project gets its assets snapshotted, so rejecting an asset change restores them', async () => {
    const dir = await legacyProject()
    await ensureVersioned(dir, manifest, HTML)
    assert.ok(existsSync(path.join(dir, 'versions', '1.assets.json')))
    await stageCandidate(dir, 1, 'change app.js', manifest, HTML, {}, { 'app.js': 'v2', 'extra.css': 'body{}' })
    assert.equal(read(dir, 'app.js'), 'v2')
    assert.equal(read(dir, 'extra.css'), 'body{}')
    await resolveCandidate(dir, false)
    assert.equal(read(dir, 'app.js'), 'v1')
    assert.ok(!existsSync(dist(dir, 'extra.css')), 'a file the rejected change added is removed')
    assert.ok(existsSync(dist(dir, 'lib.big.js')), 'an oversized, untracked file is never touched')
  })

  await test('accepting keeps the new assets; switching versions switches them; a change that ignores assets inherits them', async () => {
    const dir = await legacyProject()
    await ensureVersioned(dir, manifest, HTML)
    await stageCandidate(dir, 1, 'change app.js', manifest, HTML, {}, { 'app.js': 'v2' })
    await resolveCandidate(dir, true)
    assert.equal((await getVersionsInfo(dir)).current, 2)
    assert.equal(read(dir, 'app.js'), 'v2')
    await setCurrentVersion(dir, 1)
    assert.equal(read(dir, 'app.js'), 'v1')
    await setCurrentVersion(dir, 2)
    assert.equal(read(dir, 'app.js'), 'v2')
    // A whole-file change (no assets passed) keeps v2's assets instead of reverting them.
    await stageCandidate(dir, 2, 'change the page', manifest, '<!doctype html><p>new</p><script src="./app.js"></script>')
    assert.equal(read(dir, 'app.js'), 'v2')
    await resolveCandidate(dir, true)
    await setCurrentVersion(dir, 3)
    assert.equal(read(dir, 'app.js'), 'v2')
    assert.equal(read(dir, 'lib.big.js').length, ASSET_MAX_BYTES + 1)
  })

  console.log(`\n${passed} passed`)
}

void main()
