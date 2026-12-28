import { createHash } from 'crypto'

/**
 * Builds/parses `canvas://` URLs used to load a canvas's bundle and assets.
 *
 * The canvas id (and thus the folder name embedded in it, see `canvasId.ts`) is
 * user-controlled — it comes straight from the title typed into "Create canvas" /
 * "Rename canvas" — so it can contain spaces, parentheses (from the auto-dedup
 * suffix), etc. Those are illegal in a URL *hostname* (the WHATWG URL spec's
 * "forbidden host code point" set includes space, and Chromium's standard-URL host
 * parser additionally round-trips through domain/IDNA processing that rejects them
 * even percent-encoded), which is why the id itself is never used as the host. Putting
 * it in the path instead, percent-encoded as a single segment, survives round-trip
 * for any title.
 *
 * The host is still per canvas, though: a short hash of the id. That gives every canvas
 * its own origin, which matters once a canvas is allowed `allow-same-origin` (the camera
 * capability needs it — Chromium refuses getUserMedia from an opaque origin): with one
 * shared host, any other canvas — or a third-party page the webpage canvas caches and
 * serves over canvas:// — would be same-origin with it and could script its frame.
 */

export function canvasHost(canvasId: string): string {
  return `c-${createHash('sha256').update(canvasId).digest('hex').slice(0, 24)}`
}

export function buildCanvasUrl(canvasId: string, relPath: string): string {
  return `canvas://${canvasHost(canvasId)}/${encodeURIComponent(canvasId)}${relPath.startsWith('/') ? relPath : `/${relPath}`}`
}

export interface ParsedCanvasUrl {
  canvasId: string
  /** Always starts with '/'. */
  relPath: string
  /** False when the host isn't this canvas's own — a request for another canvas's files
   *  from a different origin. The protocol handler refuses those. */
  hostMatches: boolean
}

export function parseCanvasUrl(requestUrl: string): ParsedCanvasUrl {
  const url = new URL(requestUrl)
  const rawPath = url.pathname
  const firstSlashIdx = rawPath.indexOf('/', 1)
  const idSegment = firstSlashIdx === -1 ? rawPath.slice(1) : rawPath.slice(1, firstSlashIdx)
  const canvasId = decodeURIComponent(idSegment)
  const relPath = firstSlashIdx === -1 ? '/' : decodeURIComponent(rawPath.slice(firstSlashIdx))
  return { canvasId, relPath, hostMatches: url.host === canvasHost(canvasId) }
}
