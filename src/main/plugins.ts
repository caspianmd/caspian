import type { ChromePageContext } from '../../shared/ipc'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function localEndpoint(raw: string): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('Enter a valid Chrome DevTools address.') }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('For safety, Chrome DevTools must be on this computer (localhost or 127.0.0.1).')
  }
  url.pathname = url.pathname.replace(/\/$/, '')
  return url
}

interface DevtoolsTarget {
  type?: string
  title?: string
  url?: string
  webSocketDebuggerUrl?: string
}

async function pageText(wsUrl: string, endpointHost: string): Promise<string> {
  const ws = new URL(wsUrl)
  if (ws.protocol !== 'ws:' || !LOOPBACK_HOSTS.has(ws.hostname) || (ws.hostname !== endpointHost && endpointHost !== 'localhost')) {
    throw new Error('Chrome returned an unexpected DevTools address.')
  }
  if (typeof WebSocket === 'undefined') return ''
  return await new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(ws.href)
    const timeout = setTimeout(() => { socket.close(); resolve('') }, 2500)
    const done = (value: string): void => { clearTimeout(timeout); socket.close(); resolve(value) }
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.body ? document.body.innerText : ""', returnByValue: true, awaitPromise: true } }))
    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } }; error?: { message?: string } }
        if (msg.id !== 1) return
        if (msg.error) return done('')
        const value = msg.result?.result?.value
    done(typeof value === 'string' ? value.slice(0, 8000) : '')
      } catch { done('') }
    }
    socket.onerror = () => { clearTimeout(timeout); reject(new Error('Could not read the active Chrome page.')) }
  })
}

export async function chromePageContext(rawEndpoint: string): Promise<ChromePageContext | null> {
  const endpoint = localEndpoint(rawEndpoint)
  let response: Response
  try { response = await fetch(new URL('/json/list', endpoint), { signal: AbortSignal.timeout(3000) }) }
  catch { throw new Error('Could not connect to Chrome. Turn on remote debugging and check the address.') }
  if (!response.ok) throw new Error(`Chrome DevTools returned ${response.status}.`)
  const targets = await response.json() as DevtoolsTarget[]
  const pages = Array.isArray(targets) ? targets.filter((t) => t.type === 'page' && t.url && !t.url.startsWith('devtools://')) : []
  const target = pages.find((t) => t.webSocketDebuggerUrl) ?? pages[0]
  if (!target?.url) return null
  let text = ''
  if (target.webSocketDebuggerUrl) text = await pageText(target.webSocketDebuggerUrl, endpoint.hostname).catch(() => '')
  return { title: (target.title ?? '').slice(0, 300), url: target.url.slice(0, 2000), text }
}
