// Smoke test for the agent's runtime check (src/main/canvas/runtimeCheck.ts) — needs Electron.
// Run: npm run test:runtime
import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { app } from 'electron'
import { runtimeCheck } from '../src/main/canvas/runtimeCheck'

const bridge = `
function callBridge(method, params) {
  const id = String(Math.random());
  return new Promise((resolve, reject) => {
    window.addEventListener('message', function on(e) {
      const m = e.data;
      if (!m || m.channel !== 'caspian-bridge' || m.id !== id) return;
      window.removeEventListener('message', on);
      m.ok ? resolve(m.result) : reject(new Error(m.error));
    });
    window.parent.postMessage({ channel: 'caspian-bridge', type: 'request', id, method, params }, '*');
  });
}`

const page = (body: string, head = ''): string =>
  `<!doctype html><html><head>${head}</head><body><div id="root"></div><script>${bridge}\n${body}</script></body></html>`

const manifest = JSON.stringify({
  capabilities: [],
  pages: [
    { id: 'home', title: 'Home', file: 'renderer.html' },
    { id: 'broken', title: 'Broken', file: 'broken.html' },
    { id: 'split', title: 'Split', file: 'split.html' }
  ]
})

// Electron on Windows doesn't hand the main process's console to the shell; the npm script prints this file.
const LOG = 'out/test-runtime-check.log'
writeFileSync(LOG, '')
const log = (line: string): void => {

  appendFileSync(LOG, `${line}\n`)
}

let passed = 0
async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
    passed++
    log(`PASS  ${name}`)
  } catch (err) {
    log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}

// Without a listener Electron quits when the check's hidden window closes (the app has its main window).
app.on('window-all-closed', () => undefined)

void app.whenReady().then(async () => {
  await test('a healthy page with bridge calls and a failing backend call it doesn\'t catch reports nothing', async () => {
    const files = new Map([
      ['canvas.json', JSON.stringify({ capabilities: [] })],
      [
        'dist/renderer.html',
        page(`
          callBridge('sidecar.read', {}).then(({ data }) => { document.getElementById('root').textContent = String(data ?? 'empty') });
          callBridge('auth.currentUser', {}).then(({ user }) => { if (user) throw new Error('should be nobody') });
          callBridge('backend.call', { fn: 'load', args: {} });
          console.error('handled: a page logging its own error is fine');
        `)
      ]
    ])
    assert.deepEqual(await runtimeCheck(files, { allowNetwork: false }), [])
  })

  await test('uncaught errors — at startup, in a promise, and in a separate script file — are reported per page', async () => {
    const files = new Map([
      ['canvas.json', manifest],
      ['dist/renderer.html', page(`callBridge('sidecar.read', {}).then(({ data }) => data.rows.map((r) => r))`)],
      ['dist/broken.html', page(`document.getElementById('nope').textContent = 'x'`)],
      ['dist/split.html', '<!doctype html><html><body><script src="./split.js"></script></body></html>'],
      ['dist/split.js', 'window.onload = () => { undefinedFunction() }']
    ])
    const problems = await runtimeCheck(files, { allowNetwork: false })
    assert.ok(problems.some((p) => p.startsWith('dist/renderer.html: Uncaught (in promise) TypeError')), problems.join('\n'))
    assert.ok(problems.some((p) => p.startsWith('dist/broken.html: Uncaught TypeError') && p.includes('broken.html:')), problems.join('\n'))
    assert.ok(problems.some((p) => p.startsWith('dist/split.html: Uncaught ReferenceError: undefinedFunction') && p.includes('split.js:1')), problems.join('\n'))
  })

  await test('network requests are blocked unless the project asks for "network"', async () => {
    const files = new Map([
      ['canvas.json', JSON.stringify({ capabilities: [] })],
      ['dist/renderer.html', page(`fetch('https://example.com/').then(() => console.log('net:ok'), () => console.log('net:blocked'))`, '<link rel="stylesheet" href="https://cdn.example.com/x.css">')]
    ])
    // Blocked fetches reject; the page handles it, so nothing is reported — nor is the blocked stylesheet.
    assert.deepEqual(await runtimeCheck(files, { allowNetwork: false }), [])
  })

  await test("one of the project's own files missing is reported", async () => {
    const files = new Map([
      ['canvas.json', JSON.stringify({ capabilities: [] })],
      ['dist/renderer.html', '<!doctype html><html><body><script src="./app.js"></script></body></html>']
    ])
    const problems = await runtimeCheck(files, { allowNetwork: false })
    assert.ok(problems.some((p) => p.startsWith('dist/renderer.html: dist/app.js failed to load') && p.includes('404')), problems.join('\n'))
  })

  log(`\n${passed} passed`)
  app.exit(Number(process.exitCode ?? 0))
})
