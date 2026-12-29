import { BrowserWindow, net, session } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import type { ProjectFiles } from './projectAgent'

/**
 * Runs a project's pages for a few seconds in a hidden window and reports what broke: uncaught
 * errors and unhandled promise rejections, pages that fail to load, and crashes. It's the
 * "verify" step of the project agent (check_project), after the static checks pass.
 *
 * Each page loads, sandboxed like in the app, inside a stub host page that answers the bridge
 * with empty data (no records, nobody signed in, no backend), so a page's startup code runs the
 * way it would on a fresh project. The files are served from memory at a private https origin
 * (CHECK_ORIGIN) in the check's own session — a sandboxed iframe can't load file:// scripts —
 * and every other request is refused unless the project has the "network" capability. A page's own console.error calls
 * aren't reported — handling an error by logging it is fine — only errors nothing caught.
 */

const SETTLE_MS = 2500
const PAGE_TIMEOUT_MS = 12_000
const MAX_PROBLEMS = 12
const PARTITION = 'caspian-runtime-check'
const CHECK_HOST = 'project.caspian-check.invalid'
const CHECK_ORIGIN = `https://${CHECK_HOST}`

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
}
/** Bridge failures the stub makes on purpose; errors about them aren't the page's fault. */
const STUB_MARK = '(not available during the check)'

function hostPage(pageListJson: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}</style></head>
<body><iframe id="f" sandbox="allow-scripts"></iframe>
<script>
const PAGES = ${pageListJson};
const page = new URLSearchParams(location.search).get('page');
const ok = {
  'sidecar.read': { data: null }, 'sidecar.write': { ok: true },
  'asset.url': { url: null }, 'asset.import': null, 'host.prompt': { value: null },
  'page.list': { pages: PAGES, current: (PAGES.find((p) => p.file === page) || {}).id || null },
  'page.open': { ok: true }, 'auth.currentUser': { user: null }, 'auth.signOut': { ok: true },
  'space.list': { spaces: [] }, 'pick.report': { ok: true }
};
window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.channel !== 'caspian-bridge' || m.type !== 'request') return;
  const reply = m.method in ok
    ? { ok: true, result: ok[m.method] }
    : { ok: false, error: m.method + ' ${STUB_MARK}' };
  e.source.postMessage({ channel: 'caspian-bridge', type: 'response', id: m.id, ...reply }, '*');
});
const f = document.getElementById('f');
f.onload = () => console.log('caspian-check:loaded');
f.src = 'dist/' + page;
</script></body></html>`
}

interface ConsoleHit {
  level: string
  message: string
  line: number
  sourceId: string
}

/** `distDir`: the project's dist/ on disk, for files the agent doesn't hold (a bundled
 *  canvas's large library, a built app's assets/ folder). The in-memory files win. */
export async function runtimeCheck(files: ProjectFiles, opts: { allowNetwork: boolean; distDir?: string }): Promise<string[]> {
  const problems: string[] = []
  let win: BrowserWindow | null = null
  let manifest: { pages?: { id?: string; title?: string; file?: string }[] } = {}
  try {
    manifest = JSON.parse(files.get('canvas.json') ?? '{}')
  } catch {
    /* check_project reports it */
  }
  const pageList = (manifest.pages ?? []).map((p) => ({ id: p.id, title: p.title, file: p.file }))
  const served = new Map<string, string>([['/host.html', hostPage(JSON.stringify(pageList))]])
  for (const [p, text] of files) if (p.startsWith('dist/') && !p.slice(5).includes('/')) served.set(`/${p}`, text)

  // Chromium doesn't log a protocol handler's 404, so missing files are recorded here.
  const missing: string[] = []
  const ses = session.fromPartition(PARTITION)
  if (ses.protocol.isProtocolHandled('https')) ses.protocol.unhandle('https')
  const fromDisk = async (pathname: string): Promise<Buffer | undefined> => {
    if (!opts.distDir || !pathname.startsWith('/dist/')) return undefined
    const root = path.resolve(opts.distDir)
    const abs = path.resolve(root, pathname.slice('/dist/'.length))
    if (!abs.startsWith(root + path.sep)) return undefined
    return fs.readFile(abs).catch(() => undefined)
  }
  ses.protocol.handle('https', async (request) => {
    const url = new URL(request.url)
    if (url.host === CHECK_HOST) {
      const pathname = decodeURIComponent(url.pathname)
      const body = served.get(pathname) ?? (await fromDisk(pathname))
      if (body === undefined) {
        if (url.pathname !== '/favicon.ico') missing.push(url.pathname.slice(1))
        return new Response('Not found', { status: 404 })
      }
      return new Response(body, { headers: { 'content-type': TYPES[path.extname(url.pathname).toLowerCase()] ?? 'text/plain' } })
    }
    if (!opts.allowNetwork) return Response.error()
    return net.fetch(request, { bypassCustomProtocolHandlers: true })
  })
  try {
    win = new BrowserWindow({
      show: false,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    })
    const hits: ConsoleHit[] = []
    win.webContents.on('console-message', ({ level, message, lineNumber, sourceId }) => hits.push({ level, message, line: lineNumber, sourceId }))
    let crashed = ''
    win.webContents.on('render-process-gone', (_e, d) => {
      crashed = d.reason
    })
    const failed: string[] = []
    win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (code !== -3 && !isMainFrame) failed.push(`${url.split('/').pop()} failed to load (${desc})`)
    })

    const pages = [...files.keys()].filter((p) => /^dist\/[^/]+\.html$/.test(p)).map((p) => p.slice(5))
    for (const page of pages) {
      hits.length = 0
      failed.length = 0
      missing.length = 0
      crashed = ''
      const loaded = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, PAGE_TIMEOUT_MS)
        const onMsg = ({ message }: { message: string }): void => {
          if (message !== 'caspian-check:loaded') return
          clearTimeout(timer)
          win?.webContents.off('console-message', onMsg)
          resolve()
        }
        win?.webContents.on('console-message', onMsg)
      })
      await win.loadURL(`${CHECK_ORIGIN}/host.html?page=${encodeURIComponent(page)}`).catch(() => undefined)
      await loaded
      await new Promise((r) => setTimeout(r, SETTLE_MS))

      if (crashed) problems.push(`dist/${page}: the page crashed (${crashed}).`)
      for (const f of failed) problems.push(`dist/${page}: ${f}`)
      for (const m of new Set(missing)) problems.push(`dist/${page}: ${m} failed to load (404 — there's no such file).`)
      for (const h of hits) {
        if (!/^Uncaught/.test(h.message) || h.message.includes(STUB_MARK)) continue
        const where = h.sourceId ? ` (${h.sourceId.split('/').pop()}:${h.line})` : ''
        problems.push(`dist/${page}: ${h.message}${where}`)
      }
      if (problems.length >= MAX_PROBLEMS) break
    }
  } finally {
    if (win && !win.isDestroyed()) win.destroy()
    ses.protocol.unhandle('https')
  }
  return [...new Set(problems)].slice(0, MAX_PROBLEMS)
}
