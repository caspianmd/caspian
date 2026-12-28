// Settings written by versions that had accounts, plans, backups and telemetry must load without
// errors, map onto what exists now, and lose nothing.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readAppPrefs, readAppSettings, writeAppPrefs } from '../src/main/appSettings'

const userData = mkdtempSync(path.join(os.tmpdir(), 'caspian-old-config-'))
process.env.CASPIAN_TEST_USER_DATA = userData
process.env.CASPIAN_HOME = userData
const file = path.join(userData, 'caspian-app-settings.json')

const old = {
  lastVaultPath: '/somewhere',
  anthropicApiKey: 'old-anthropic-key',
  caspianAuthTokenEnc: 'sealed',
  caspianAuthEmail: 'someone@example.com',
  caspianAuthEmailVerified: true,
  caspianAuthPlan: 'pro',
  caspianAutopilotDeviceId: 'device',
  backupsEnabled: true,
  lastAutoBackupAt: '2026-01-01T00:00:00Z',
  telemetry: { enabled: true },
  ai: { activeProvider: 'anthropic', providers: { anthropic: { model: 'claude', apiKey: 'old-provider-key' } } },
  gitBackup: { repoUrl: 'https://example.com/r.git', branch: 'main', token: 'plain-token', enabled: true, hour: 3 }
}

async function main(): Promise<void> {
  writeFileSync(file, JSON.stringify(old))
  const prefs = await readAppPrefs()
  assert.equal(prefs.ai.activeProvider, 'caspian')
  assert.equal(prefs.gitBackup.token, 'plain-token', 'the old plain token still reads')
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(old), 'reading rewrites nothing')

  await writeAppPrefs({ onboardingCompleted: true })
  const saved = (await readAppSettings()) as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(old)) assert.deepEqual(saved[key], value, `${key} was changed by a save`)
  assert.equal(saved.onboardingCompleted, true)

  await writeAppPrefs({ ai: { activeProvider: 'caspian', providers: { caspian: { model: 'anthropic/claude-sonnet-5' } } } })
  const ai = ((await readAppSettings()) as unknown as { ai: { activeProvider: string; providers: Record<string, unknown> } }).ai
  assert.equal(ai.activeProvider, 'caspian')
  assert.deepEqual(ai.providers.anthropic, old.ai.providers.anthropic)

  // A current-era 'caspian-pro' / 'caspian' save maps onto the OpenRouter option as it is.
  writeFileSync(file, JSON.stringify({ ai: { activeProvider: 'caspian', providers: { caspian: { model: 'anthropic/claude-sonnet-5' } } } }))
  assert.equal((await readAppPrefs()).ai.providers.caspian.model, 'anthropic/claude-sonnet-5')
  // A damaged settings file is kept aside, and saving afterwards starts from defaults.
  writeFileSync(file, '{"lastVaultPath": "/somewhere",')
  assert.deepEqual(await readAppSettings(), {})
  await writeAppPrefs({ onboardingCompleted: true })
  const aside = readdirSync(userData).filter((f) => f.startsWith('caspian-app-settings.json.corrupt-'))
  assert.equal(aside.length, 1)
  assert.equal(readFileSync(path.join(userData, aside[0]), 'utf-8'), '{"lastVaultPath": "/somewhere",')
  assert.ok(!readdirSync(userData).some((f) => f.endsWith('.tmp')))
  console.log('old config: ok')
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => rmSync(userData, { recursive: true, force: true }))
