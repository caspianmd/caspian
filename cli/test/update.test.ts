import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareVersions, isBundled, isStale, updateNotice } from '../src/update.js'

test('compareVersions: numbers, not strings; a pre-release is older', () => {
  assert.equal(compareVersions('0.3.10', '0.3.9'), 1)
  assert.equal(compareVersions('0.3.2', '0.3.2'), 0)
  assert.equal(compareVersions('v0.4.0', '0.3.9'), 1)
  assert.equal(compareVersions('0.3.1', '0.3.2'), -1)
  assert.equal(compareVersions('0.4.0-beta.1', '0.4.0'), -1)
  assert.equal(compareVersions('0.4.0', '0.4.0-beta.1'), 1)
})

test('updateNotice: only when newer; npm users get the command, app users the app', () => {
  assert.equal(updateNotice('0.3.2', '0.3.2', false), null)
  assert.equal(updateNotice('0.3.2', '0.3.1', false), null)
  assert.equal(updateNotice('0.3.2', null, false), null)
  assert.equal(updateNotice('0.3.2', '0.3.3', false), 'caspian 0.3.3 available — npm update -g @caspianmd/caspian')
  assert.equal(updateNotice('0.3.2', '0.3.3', true), 'caspian 0.3.3 is out — update the Caspian app to get it')
})

test('isBundled: the app keeps the CLI in resources/cli', () => {
  assert.equal(isBundled(String.raw`C:\Program Files\Caspian\resources\cli\dist\src\update.js`), true)
  assert.equal(isBundled('/Applications/Caspian.app/Contents/Resources/cli/dist/src/update.js'), true)
  assert.equal(isBundled('/usr/lib/node_modules/@caspianmd/caspian/dist/src/update.js'), process.versions.electron !== undefined)
})

test('isStale: asks again after a day', () => {
  const now = Date.parse('2026-10-07T12:00:00Z')
  assert.equal(isStale(null, now), true)
  assert.equal(isStale({ checkedAt: now - 3600_000, latest: '0.3.2' }, now), false)
  assert.equal(isStale({ checkedAt: now - 25 * 3600_000, latest: '0.3.2' }, now), true)
})
