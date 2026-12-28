import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readJsonFileSync } from '../src/jsonFile.js'

test('a damaged settings file is kept under another name, not overwritten', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'caspian-json-'))
  const file = path.join(dir, 'config.json')
  assert.equal(readJsonFileSync(file), null, 'missing')
  await writeFile(file, '\uFEFF{"a":1}')
  assert.deepEqual(readJsonFileSync(file), { a: 1 })
  await writeFile(file, '')
  assert.equal(readJsonFileSync(file), null)
  assert.deepEqual(await readdir(dir), ['config.json'])

  await writeFile(file, '{"a":1,')
  assert.equal(readJsonFileSync(file), null)
  const [kept, ...rest] = await readdir(dir)
  assert.match(kept, /^config\.json\.corrupt-\d{4}-/)
  assert.equal(rest.length, 0)
  assert.equal(await readFile(path.join(dir, kept), 'utf-8'), '{"a":1,')
})
