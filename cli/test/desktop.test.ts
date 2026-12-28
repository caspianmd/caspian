import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { appCandidates, appDataDir, desktopDraftsEnabled, writeDraft, type DesktopDraft } from '../src/desktop.js'

test('appCandidates: the installers\' folders, plus the app\'s settings file', () => {
  const win = appCandidates('win32', { LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R', ProgramFiles: 'C:\\P' }, 'C:\\H')
  assert.ok(win.includes(path.join('C:\\L', 'Programs', 'Caspian', 'Caspian.exe')))
  assert.ok(win.includes(path.join('C:\\P', 'Caspian', 'Caspian.exe')))
  assert.ok(win.includes(path.join('C:\\R', 'Caspian', 'caspian-app-settings.json')))
  assert.ok(appCandidates('darwin', {}, '/Users/a').includes('/Applications/Caspian.app'))
  assert.deepEqual(appCandidates('linux', {}, '/home/a'), [path.join('/home/a', '.config', 'Caspian', 'caspian-app-settings.json')])
  assert.equal(appDataDir('linux', { XDG_CONFIG_HOME: '/x' }, '/home/a'), path.join('/x', 'Caspian'))
})

test('desktopDraftsEnabled: on by default; config or CASPIAN_DESKTOP_DRAFTS=0 turn it off', () => {
  assert.equal(desktopDraftsEnabled({}, {}), true)
  assert.equal(desktopDraftsEnabled({ desktopDrafts: false }, {}), false)
  assert.equal(desktopDraftsEnabled({}, { CASPIAN_DESKTOP_DRAFTS: '0' }), false)
})

test('writeDraft: one file per session, replaced when the session goes on', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-inbox-'))
  const draft: DesktopDraft = {
    version: 1,
    id: '20261009-abc',
    createdAt: '2026-10-09T10:00:00.000Z',
    cwd: '/work/shop',
    name: 'shop',
    requests: 2,
    tools: ['Claude Code'],
    goals: ['add a cart'],
    decisions: [],
    files: ['src/cart.ts'],
    openTasks: []
  }
  const file = await writeDraft(draft, dir)
  await writeDraft({ ...draft, requests: 3 }, dir)
  assert.deepEqual(await fs.readdir(dir), ['20261009-abc.json'])
  assert.equal((JSON.parse(await fs.readFile(file, 'utf-8')) as DesktopDraft).requests, 3)
  await fs.rm(dir, { recursive: true, force: true })
})
