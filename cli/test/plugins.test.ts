import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { writeGoogle } from '../src/google.js'
import { missingPluginsFor, notConnectedNote } from '../src/pluginContext.js'

function freshHome(): void {
  process.env.CASPIAN_HOME = mkdtempSync(path.join(os.tmpdir(), 'caspian-plugins-'))
}

test('missingPluginsFor: only what the request is about, and only when it can’t be used', async () => {
  freshHome()
  const off = { chrome: false, googleCalendar: false, gmail: false }
  assert.deepEqual(await missingPluginsFor('what meetings do I have tomorrow?', off), ['googleCalendar'])
  assert.deepEqual(await missingPluginsFor('any unread email from Sam?', off), ['gmail'])
  assert.deepEqual(await missingPluginsFor('summarise this page', off), ['chrome'])
  assert.deepEqual(await missingPluginsFor('rename the button to Save', off), [])
})

test('missingPluginsFor: on and connected with its permission = not missing; expired = missing', async () => {
  freshHome()
  const on = { chrome: true, googleCalendar: true, gmail: true }
  // Switched on but never signed in: still missing.
  assert.deepEqual(await missingPluginsFor('my calendar this week', on), ['googleCalendar'])
  await writeGoogle({ email: 'a@example.com', scopes: ['https://www.googleapis.com/auth/calendar.readonly'], refresh: 'r', clientId: 'c' })
  assert.deepEqual(await missingPluginsFor('my calendar this week', on), [])
  // Calendar granted, Gmail not.
  assert.deepEqual(await missingPluginsFor('check my inbox', on), ['gmail'])
  await writeGoogle({ email: 'a@example.com', scopes: ['https://www.googleapis.com/auth/calendar.readonly'], refresh: 'r', clientId: 'c', needsReconnect: true })
  assert.deepEqual(await missingPluginsFor('my calendar this week', on), ['googleCalendar'])
})

test('notConnectedNote: says what to do, and nothing when nothing is missing', () => {
  assert.equal(notConnectedNote([], 'x'), '')
  const note = notConnectedNote(['gmail'], 'they can run caspian plugins connect gmail')
  assert.match(note, /Gmail/)
  assert.match(note, /Don't guess/)
  assert.match(note, /caspian plugins connect gmail/)
})

test('your own Google OAuth client: none, saved in the app, then the environment', async () => {
  const { googleClientFile, googleStatus, saveGoogleClient } = await import('../src/google.js')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-google-client-'))
  const before = { home: process.env.CASPIAN_HOME, id: process.env.CASPIAN_GOOGLE_CLIENT_ID }
  process.env.CASPIAN_HOME = home
  delete process.env.CASPIAN_GOOGLE_CLIENT_ID
  try {
    assert.deepEqual([(await googleStatus()).configured, (await googleStatus()).client], [false, null])
    saveGoogleClient(' my-id ', 'my-secret')
    assert.deepEqual(JSON.parse(await fs.readFile(googleClientFile(), 'utf8')), { id: 'my-id', secret: 'my-secret' })
    assert.equal((await googleStatus()).client, 'file')
    process.env.CASPIAN_GOOGLE_CLIENT_ID = 'env-id'
    assert.equal((await googleStatus()).client, 'env')
    delete process.env.CASPIAN_GOOGLE_CLIENT_ID
    saveGoogleClient('', '')
    assert.equal((await googleStatus()).configured, false)
  } finally {
    for (const [name, value] of [['CASPIAN_HOME', before.home], ['CASPIAN_GOOGLE_CLIENT_ID', before.id]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await fs.rm(home, { recursive: true, force: true })
  }
})
