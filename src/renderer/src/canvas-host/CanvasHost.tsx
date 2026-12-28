import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { PromptDialog } from '../components/PromptDialog'
import {
  BRIDGE_CHANNEL,
  type BridgeEventMessage,
  type BridgeRequestMessage,
  type BridgeResponseMessage,
  type Capability,
  type HostPromptParams
} from '@shared/types'

interface CanvasHostProps {
  canvasId: string
  /** Shown on the `host.prompt` dialog's attribution line — see HostPromptParams. */
  canvasName: string
  entryUrl: string
  approvedCapabilities: Capability[]
  /** Copilot's "mark something on the canvas" pencil — true while the user is picking.
   *  Forwarded into the iframe as the `pick.mode` event; see that event's doc comment. */
  pickMode?: boolean
  /** Fired when the canvas calls `pick.report` — handled entirely here, no IPC round trip
   *  (same reasoning as `host.prompt`: no vault access, nothing to enforce). */
  onPicked?: (label: string) => void
  /** Fired once a fresh screenshot of this canvas has been cached (on unmount) — lets the
   *  shell update the matching card's thumbnail without waiting for a full re-list. */
  onThumbnailCaptured?: (canvasId: string, url: string) => void
  /** The dock's page picker asked for another page (a dist/ file); `token` just changes
   *  per request. The canvas:// handler still applies the sign-in rule. */
  pageRequest?: { file: string; token: number } | null
  /** Fired after every load with the page that's now showing (see api.canvasCurrentPage),
   *  whether the picker, a link or the canvas's own page.open got it there. */
  onPageChange?: (pageId: string | null) => void
}

/**
 * Hosts one sandboxed canvas iframe and is the only thing standing between it and
 * the real bridge. Almost every request the iframe posts is forwarded to the main
 * process via IPC (where capabilities + ownership are actually enforced) — this
 * component does no enforcement itself, it's just plumbing. `host.prompt` is the one
 * exception: it's answered right here with a dialog this trusted component renders
 * itself, since it needs no vault access and (unlike everything else a canvas can ask
 * for) has to come from the host's own UI, not the sandboxed iframe — see
 * HostPromptParams' own comment for why.
 */
export function CanvasHost({
  canvasId,
  canvasName,
  entryUrl,
  approvedCapabilities,
  onThumbnailCaptured,
  pickMode,
  onPicked,
  pageRequest,
  onPageChange
}: CanvasHostProps): JSX.Element {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  // Bumped on every load of the iframe — a multi-page canvas reloads it on each page
  // change, and every fresh page needs its capabilities / pick mode sent again.
  const [loadCount, setLoadCount] = useState(0)
  const [pendingPrompt, setPendingPrompt] = useState<{ id: string; params: HostPromptParams } | null>(null)
  const loadedRef = useRef(false)
  const onThumbRef = useRef(onThumbnailCaptured)
  onThumbRef.current = onThumbnailCaptured
  const onPickedRef = useRef(onPicked)
  onPickedRef.current = onPicked
  const onPageChangeRef = useRef(onPageChange)
  onPageChangeRef.current = onPageChange

  // A page picked in the dock: same folder as the entry page, so the page's own file.
  useEffect(() => {
    const frame = iframeRef.current
    if (!frame || !pageRequest) return
    frame.src = entryUrl.slice(0, entryUrl.lastIndexOf('/') + 1) + encodeURIComponent(pageRequest.file)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRequest])

  useEffect(() => {
    function handleMessage(e: MessageEvent): void {
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      const data = e.data as Partial<BridgeRequestMessage>
      if (!data || data.channel !== BRIDGE_CHANNEL || data.type !== 'request') return

      const { id, method, params } = data as BridgeRequestMessage

      if (method === 'host.prompt') {
        setPendingPrompt({ id, params: params as HostPromptParams })
        return
      }

      if (method === 'pick.report') {
        const { label } = params as { label: string }
        onPickedRef.current?.(label)
        const response: BridgeResponseMessage<'pick.report'> = {
          channel: BRIDGE_CHANNEL,
          type: 'response',
          id,
          ok: true,
          result: { ok: true }
        }
        frame.contentWindow?.postMessage(response, '*')
        return
      }

      api
        .canvasBridgeCall(canvasId, method, params)
        .then((result) => {
          if (method === 'page.open') {
            // Main resolved the page to a canvas:// URL; navigating there is the host's job
            // (the canvas:// handler applies the sign-in rule as it serves the page).
            const url = (result as { url?: string } | undefined)?.url
            frame.contentWindow?.postMessage({ channel: BRIDGE_CHANNEL, type: 'response', id, ok: true, result: { ok: true } }, '*')
            if (url) frame.src = url
            return
          }
          const response: BridgeResponseMessage = { channel: BRIDGE_CHANNEL, type: 'response', id, ok: true, result }
          frame.contentWindow?.postMessage(response, '*')
        })
        .catch((err: Error) => {
          const response: BridgeResponseMessage = {
            channel: BRIDGE_CHANNEL,
            type: 'response',
            id,
            ok: false,
            error: err.message
          }
          frame.contentWindow?.postMessage(response, '*')
        })
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [canvasId])

  function resolvePrompt(value: string | null): void {
    if (!pendingPrompt) return
    const response: BridgeResponseMessage<'host.prompt'> = {
      channel: BRIDGE_CHANNEL,
      type: 'response',
      id: pendingPrompt.id,
      ok: true,
      result: { value }
    }
    iframeRef.current?.contentWindow?.postMessage(response, '*')
    setPendingPrompt(null)
  }

  // Sign-in changes for this project. The page hears `auth.changed`; if the change came
  // from outside it (the Database panel signed the user out or removed them), reload the
  // entry page so nobody is left looking at a page that now requires sign-in.
  useEffect(() => {
    return api.onCanvasAuthChanged(({ canvasId: changedId, user, source }) => {
      if (changedId !== canvasId) return
      const frame = iframeRef.current
      const event: BridgeEventMessage<'auth.changed'> = { channel: BRIDGE_CHANNEL, type: 'event', event: 'auth.changed', payload: { user } }
      frame?.contentWindow?.postMessage(event, '*')
      if (frame && source === 'host' && !user) frame.src = `${entryUrl}${entryUrl.includes('?') ? '&' : '?'}signedOut=${Date.now()}`
    })
  }, [canvasId, entryUrl])

  // A canvas approved for the first time right before it's opened (e.g. via the
  // create-canvas flow) can have its iframe load-and-fire onLoad before the freshly
  // granted capabilities have made their way back into this prop — that one-time onLoad
  // send would then ship a stale, empty capabilities list the canvas is stuck with for
  // its whole session. Re-sending whenever the prop actually changes (once loaded) closes
  // that gap without needing to get the initial race exactly right.
  useEffect(() => {
    if (!loaded) return
    const event: BridgeEventMessage = {
      channel: BRIDGE_CHANNEL,
      type: 'event',
      event: 'capabilities',
      payload: { capabilities: approvedCapabilities }
    }
    iframeRef.current?.contentWindow?.postMessage(event, '*')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, loadCount, approvedCapabilities])

  // Same shape again for Copilot's pencil — forwards on/off as `pickMode` flips. A fresh
  // iframe mount (canvas switch) implicitly starts with picking off, matching the host's
  // own reset of pickMode on canvas switch (see AppShell), so no explicit off-send is
  // needed there.
  useEffect(() => {
    if (!loaded) return
    const event: BridgeEventMessage<'pick.mode'> = {
      channel: BRIDGE_CHANNEL,
      type: 'event',
      event: 'pick.mode',
      payload: { active: !!pickMode }
    }
    iframeRef.current?.contentWindow?.postMessage(event, '*')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, loadCount, pickMode])

  function handleLoad(): void {
    // The effect above (keyed on `loaded`) fires right after this and sends the actual
    // capabilities event — this just flips the flag that arms it.
    setLoaded(true)
    setLoadCount((n) => n + 1)
    loadedRef.current = true
    // The iframe is cross-origin to us; main knows which page it just served.
    if (onPageChangeRef.current) void api.canvasCurrentPage(canvasId).then((id) => onPageChangeRef.current?.(id)).catch(() => undefined)
  }

  // Cache a screenshot of this canvas, used for its card in the picker. Captured both
  // a few seconds after load (the delay gives a 3D model or large image time to
  // paint) and on unmount, when switching away
  // remounts CanvasHost via its `key` and the outgoing iframe is still on screen.
  // Best-effort: main silently ignores a bad rect / failure.
  function captureThumbnail(): void {
    if (!loadedRef.current) return
    const frame = iframeRef.current
    if (!frame) return
    const r = frame.getBoundingClientRect()
    if (r.width < 8 || r.height < 8) return
    void api
      .canvasCaptureThumbnail(canvasId, { x: r.left, y: r.top, width: r.width, height: r.height })
      .then((url) => {
        if (url) onThumbRef.current?.(canvasId, url)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    if (!loaded) return
    const t = window.setTimeout(captureThumbnail, 3500)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, canvasId])

  useEffect(() => {
    return () => captureThumbnail()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId])

  // Chromium refuses getUserMedia from an opaque origin, so a canvas approved for the
  // camera keeps its own canvas:// origin (unique per canvas, never ours — see
  // canvasUrl.ts). Main still asks the user before any stream opens. Keyed so a change
  // in approval remounts the frame: a sandbox change only applies on the next load.
  const camera = approvedCapabilities.includes('camera')

  return (
    <>
      <iframe
        key={camera ? 'camera' : 'sandboxed'}
        ref={iframeRef}
        src={entryUrl}
        onLoad={handleLoad}
        sandbox={camera ? 'allow-scripts allow-same-origin' : 'allow-scripts'}
        allow={camera ? 'camera' : undefined}
        style={{
          width: '100%',
          height: '100%',
          border: 'none',
          background: 'transparent',
          opacity: loaded ? 1 : 0,
          transition: 'opacity 200ms var(--ease)'
        }}
        title={canvasId}
      />
      {pendingPrompt && (
        <PromptDialog
          title={pendingPrompt.params.title}
          body={pendingPrompt.params.body}
          attribution={`Requested by "${canvasName}"`}
          placeholder={pendingPrompt.params.placeholder}
          secret={pendingPrompt.params.secret}
          confirmLabel={pendingPrompt.params.confirmLabel}
          onConfirm={(value) => resolvePrompt(value)}
          onCancel={() => resolvePrompt(null)}
        />
      )}
    </>
  )
}
