/** Server-side helpers for the Webpage canvas — run in the main process (not the sandboxed
 *  canvas iframe) specifically so they can inspect raw HTTP response headers, which a
 *  browser context never exposes for cross-origin requests. */

export interface EmbedCheckResult {
  ok: boolean
  reason?: string
}

function blocksFraming(headers: Headers): string | null {
  const xfo = headers.get('x-frame-options')?.toLowerCase().trim()
  if (xfo === 'deny' || xfo === 'sameorigin') {
    return `This site sends "X-Frame-Options: ${xfo}", which blocks embedding in other apps.`
  }

  const csp = headers.get('content-security-policy')
  if (csp) {
    const match = csp.match(/frame-ancestors\s+([^;]+)/i)
    if (match) {
      const sources = match[1].trim()
      // 'none' always blocks; anything else that isn't a wildcard still blocks us since
      // we're never the site's own origin (canvas:// can't be in their allow-list).
      if (sources !== '*') {
        return `This site's Content-Security-Policy restricts frame-ancestors, which blocks embedding in other apps.`
      }
    }
  }

  return null
}

/** Fetches just the headers (a GET, since many sites don't implement HEAD reliably) to
 *  determine whether the site can actually be framed before we commit to creating a
 *  canvas around it. */
export async function checkEmbeddable(url: string): Promise<EmbedCheckResult> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'That doesn\'t look like a valid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only http:// and https:// URLs are supported.' }
  }

  try {
    const res = await fetch(parsed.toString(), { redirect: 'follow' })
    const blocked = blocksFraming(res.headers)
    if (blocked) return { ok: false, reason: `${blocked} 3rd-party tools like this one can't embed it.` }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? `Couldn't reach that URL: ${err.message}` : 'Couldn\'t reach that URL.' }
  }
}

/** Reports this cached page's own scroll position to the canvas hosting it, so pins/regions
 *  can stay attached to page content instead of just the viewport. Cached pages are served
 *  same-origin with the webpage canvas's own `canvas://` origin, but the canvas iframe
 *  itself is sandboxed to an opaque origin (see CanvasHost.tsx), so the canvas can never
 *  reach in and read this directly — postMessage is the only channel across that boundary,
 *  same as the bridge itself, just on a separate channel name so the two never collide. */
const SCROLL_REPORTER_SCRIPT = `<script>(function(){
  function report(){
    try {
      window.parent.postMessage({ channel: 'caspian-page-track', x: window.scrollX, y: window.scrollY }, '*');
    } catch (e) {}
  }
  window.addEventListener('scroll', report, { passive: true });
  window.addEventListener('resize', report);
  window.addEventListener('load', report);
  report();
})();</script>`

/** Fetches the page's HTML once and injects a <base> tag pointing back at the original
 *  URL, so relative CSS/JS/image references still resolve against the real site even
 *  though the document itself is now served locally — a full "save complete page"
 *  offline archive is out of scope, this only spares the top-level document fetch. */
export async function fetchCachedHtml(url: string): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' })
  const html = await res.text()
  const inject = `<base href="${url}">${SCROLL_REPORTER_SCRIPT}`
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}${inject}`)
  }
  return `${inject}\n${html}`
}
