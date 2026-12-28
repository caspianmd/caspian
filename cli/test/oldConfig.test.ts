import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('a ~/.caspian from an older version loads, maps onto what exists now, and keeps everything', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'caspian-old-home-'))
  // config.ts reads CASPIAN_HOME when it loads, so it is imported after this.
  process.env.CASPIAN_HOME = home
  const leftovers: Record<string, string> = {
    'auth.json': '{"token":"old","email":"someone@example.com","plan":"pro"}',
    'autopilot.json': '{"mode":"advanced","deviceId":"00000000-0000-0000-0000-000000000000"}',
    'telemetry.json': '{"counts":{}}',
    'workspace-sync.json': '{"version":3}',
    'publish.json': 'not even json'
  }
  try {
    for (const [name, text] of Object.entries(leftovers)) await writeFile(path.join(home, name), text)
    const old = { autopilot: 'advanced', telemetry: { enabled: true }, autopilotDeviceId: 'device', engine: { kind: 'caspian-pro', model: 'anthropic/claude-sonnet-5' } }
    await writeFile(path.join(home, 'config.json'), JSON.stringify(old))
    const { readConfig, writeConfig, autopilotMode } = await import('../src/config.js')
    const config = await readConfig()
    assert.equal(autopilotMode(config.autopilot), 'on')
    assert.equal(config.engine?.kind, 'caspian-pro')
    await writeConfig(config)
    assert.deepEqual(JSON.parse(await readFile(path.join(home, 'config.json'), 'utf8')), old)
    for (const [name, text] of Object.entries(leftovers)) assert.equal(await readFile(path.join(home, name), 'utf8'), text, name)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
