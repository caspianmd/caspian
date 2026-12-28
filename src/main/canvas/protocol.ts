import { protocol } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import type { CanvasManager } from './canvasManager'
import { assetsRootFor } from './assets'
import { buildCanvasUrl, parseCanvasUrl } from './canvasUrl'
import type { AppState } from '../state'
import {
  BUILT_IN_SIGN_IN,
  HOST_PAGE_PREFIX,
  PAGE_UNAVAILABLE,
  builtInSignInHtml,
  entryPage,
  pageForPath,
  pageUnavailableHtml,
  pagesOf,
  setCurrentPage,
  signInPage
} from './pages'
import { usersAccess } from './registrationAccess'
import { readDatabase, sessionUser } from './userDatabase'

export const CANVAS_SCHEME = 'canvas'

/** Must run before `app.whenReady()`. */
export function registerCanvasSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: CANVAS_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        stream: true
      }
    }
  ])
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm'
}

/** Reads the file directly and builds the Response from a plain Buffer — no streaming
 *  Response passthrough from another fetch. canvas:// URLs are stable per canvas id (no
 *  build hash) and this scheme sends no ETag/Last-Modified for the cache to revalidate
 *  against, so Cache-Control: no-store keeps Chromium's disk cache from serving bytes
 *  left over from a previous app run. */
async function serveFile(absPath: string): Promise<Response> {
  let data: Buffer
  try {
    data = await fs.readFile(absPath)
  } catch {
    return new Response('not found', { status: 404 })
  }
  const contentType = MIME_TYPES[path.extname(absPath).toLowerCase()] ?? 'application/octet-stream'
  return new Response(data, {
    status: 200,
    headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' }
  })
}

function redirect(canvasId: string, relPathAndQuery: string): Response {
  return new Response(null, { status: 302, headers: { Location: buildCanvasUrl(canvasId, relPathAndQuery), 'Cache-Control': 'no-store' } })
}

function html(body: string): Response {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

async function serveHostPage(state: AppState, canvasId: string, relPath: string, requestUrl: string): Promise<Response> {
  const manifest = state.canvasManager.getManifest(canvasId)
  if (!manifest) return new Response('canvas not found', { status: 404 })
  const query = new URL(requestUrl).searchParams
  if (relPath === BUILT_IN_SIGN_IN) {
    const access = await usersAccess(state, canvasId)
    if (!access.ok) return html(pageUnavailableHtml(access.reason))
    const requested = query.get('next') ?? ''
    const next = pagesOf(manifest).some((p) => p.id === requested && !p.signIn) ? requested : entryPage(manifest).id
    const db = await readDatabase(access.dir).catch(() => null)
    setCurrentPage(canvasId, 'sign-in')
    return html(builtInSignInHtml({ projectName: manifest.name, next, fields: db?.users.fields ?? [] }))
  }
  if (relPath === PAGE_UNAVAILABLE) {
    return html(pageUnavailableHtml(query.get('reason') ?? 'Sign-in isn’t available for this project.'))
  }
  return new Response('not found', { status: 404 })
}

/** Must run after `app.whenReady()`. Serves each canvas's built /dist directory, sandboxed to it. */
export function registerCanvasProtocolHandler(canvasManager: CanvasManager, state: AppState): void {
  protocol.handle(CANVAS_SCHEME, async (request) => {
    const { canvasId, relPath: parsedRelPath, hostMatches } = parseCanvasUrl(request.url)
    if (!hostMatches) return new Response('forbidden', { status: 403 })
    const manifest = canvasManager.getManifest(canvasId)
    if (!manifest) {
      return new Response('canvas not found', { status: 404 })
    }

    let relPath = parsedRelPath

    if (relPath.startsWith('/__assets__/')) {
      const assetsRoot = assetsRootFor(state.vault, canvasId)
      if (!assetsRoot) return new Response('no folder open', { status: 404 })
      const root = path.resolve(assetsRoot)
      const abs = path.resolve(path.join(root, relPath.slice('/__assets__/'.length)))
      if (!abs.startsWith(root + path.sep) && abs !== root) {
        return new Response('forbidden', { status: 403 })
      }
      return serveFile(abs)
    }

    // Caspian's own pages for a canvas (built-in sign-in, "page unavailable").
    if (relPath.startsWith(HOST_PAGE_PREFIX)) {
      return serveHostPage(state, canvasId, relPath, request.url)
    }

    const root = path.resolve(canvasManager.entryDirFor(canvasId))
    if (relPath === '' || relPath === '/') relPath = `/${manifest.renderer}`

    // Sign-in check for pages that require it: enforced here, where the page's bytes are
    // served, so neither a plain link nor the page's own script can get around it.
    const page = pageForPath(manifest, relPath)
    if (page?.requiresAuth) {
      const access = await usersAccess(state, canvasId)
      if (!access.ok) return redirect(canvasId, `${PAGE_UNAVAILABLE}?reason=${encodeURIComponent(access.reason)}`)
      if (!(await sessionUser(canvasId, access.dir))) {
        const own = signInPage(manifest)
        return redirect(canvasId, `${own ? `/${own.file}` : BUILT_IN_SIGN_IN}?next=${encodeURIComponent(page.id)}`)
      }
    }
    if (page) setCurrentPage(canvasId, page.id)

    const abs = path.resolve(path.join(root, relPath))
    // Hard containment check: never serve a path that escapes this canvas's own dist dir.
    if (!abs.startsWith(root + path.sep) && abs !== root) {
      return new Response('forbidden', { status: 403 })
    }

    return serveFile(abs)
  })
}
