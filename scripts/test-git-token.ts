import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitAuthEnv, openToken, redactedUrl, scrubCredentials, sealToken, tokenToSave, type SafeStore } from '../src/main/canvas/gitToken'

// A stand-in for Electron's safeStorage: reversible, and visibly not the plain text.
const store: SafeStore = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString()
}
const none: SafeStore = { ...store, isEncryptionAvailable: () => false }
const otherMachine: SafeStore = { ...store, decryptString: () => { throw new Error('bad key') } }
const TOKEN = 'test-token-123'

const sealed = sealToken(TOKEN, store)
assert.ok(sealed.startsWith('enc:v1:') && !sealed.includes(TOKEN), 'saved encrypted')
assert.equal(openToken(sealed, store), TOKEN)
assert.equal(sealToken(sealed, store), sealed, 'never encrypted twice')
assert.equal(openToken(TOKEN, store), TOKEN, 'a plain value from an older version still reads')
assert.equal(sealToken(TOKEN, none), TOKEN, 'plain only where there is no safeStorage')
assert.equal(sealToken(TOKEN, undefined), TOKEN)
assert.equal(openToken(sealed, otherMachine), '', 'undecryptable reads as no token, without throwing')
assert.equal(tokenToSave('', sealed, otherMachine), sealed, 'and is not wiped by saving the form')
assert.equal(tokenToSave('', sealed, store), '', 'clearing a readable token does clear it')
assert.equal(tokenToSave(TOKEN, '', store), sealed)
assert.equal(redactedUrl('https://me:secret@host.example/a.git'), 'https://host.example/a.git')
assert.doesNotMatch(scrubCredentials(`fatal: 'https://x-access-token:${TOKEN}@host.example/a.git'`), new RegExp(TOKEN))

// Real git: the token applies to the command, and nothing on disk holds it.
const dir = mkdtempSync(path.join(os.tmpdir(), 'caspian-git-token-'))
try {
  const url = 'https://host.example/me/backups.git'
  const git = (args: string[]): string =>
    execFileSync('git', args, { cwd: dir, env: { ...process.env, ...gitAuthEnv(url, TOKEN) }, encoding: 'utf-8' }).trim()
  git(['init', '-q'])
  git(['remote', 'add', 'origin', redactedUrl(url)])
  assert.match(git(['ls-remote', '--get-url', 'origin']), new RegExp(TOKEN), 'git sends the token')
  assert.doesNotMatch(readFileSync(path.join(dir, '.git', 'config'), 'utf-8'), new RegExp(TOKEN))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log('Git token checks passed: encryption, legacy plain value, no-safeStorage fallback, nothing on disk.')
