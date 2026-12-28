import { callBridge, onBridgeEvent } from '../../_sdk/bridge'
import { theme } from '../../_sdk/theme'
import { pulse } from '../../_sdk/flash'
import { featureEnabled } from '../../_sdk/features'
import type { Capability, NoteRecord } from '../../../shared/types'

const SVG_NS = 'http://www.w3.org/2000/svg'
/** Channel used only by the scroll-position reporter we inject into cached pages (see
 *  `fetchCachedHtml` in the main process) — separate from BRIDGE_CHANNEL so this never
 *  collides with (or gets treated as) a real bridge request/event. */
const PAGE_TRACK_CHANNEL = 'caspian-page-track'

interface PagePos {
  /** Page-content pixel offset from the document's own top-left — stable across scroll,
   *  unlike xFrac/yFrac. Only ever set for cached pages, since it depends on the injected
   *  scroll reporter (see the class doc comment below for why live pages can't have this). */
  x: number
  y: number
}

interface PinPosition {
  /** Viewport-relative fallback (and the only thing live, uncached pages ever get) — where
   *  the pin sits in the canvas's own visible area, not tied to page content. */
  xFrac: number
  yFrac: number
  pagePos?: PagePos
  /** Missing on pins created before colors existed — falls back to DEFAULT_COLOR. */
  color?: string
}

interface RegionShape {
  points: PinPosition[]
  /** A region isn't itself a note — it can hold several (opening one with more than one
   *  live note shows a picker). */
  noteIds: string[]
  color?: string
}

interface Sidecar {
  url: string
  cached: boolean
  pins: Record<string, PinPosition>
  regions: Record<string, RegionShape>
}

interface MenuItem {
  label: string
  danger?: boolean
  onClick: () => void
}

/** Fixed palette offered in the color picker — same values across every canvas type. */
const COLORS = [
  { id: 'cyan', value: theme.cyan },
  { id: 'red', value: theme.danger },
  { id: 'green', value: theme.success },
  { id: 'yellow', value: theme.warning },
  { id: 'purple', value: '#A78BFA' }
] as const

const DEFAULT_COLOR: string = COLORS[0].value

function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function genLocalId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** Pins/regions on a *cached* page track the actual page content (via `pagePos`, fed by a
 *  small scroll-reporter script injected into the cached HTML) and stay put as the user
 *  scrolls. On a *live* page there's no such tracking: a live embed is cross-origin, and a
 *  browser simply never exposes a cross-origin frame's scroll position or DOM to the parent
 *  — that's a security boundary, not a gap in this code. Live pins fall back to
 *  viewport-relative placement (`xFrac`/`yFrac`), same as before. */
class WebpageApp {
  private notes: NoteRecord[] = []
  private siteUrl = ''
  private cached = false
  private pins: Record<string, PinPosition> = {}
  private regions: Record<string, RegionShape> = {}
  private capabilities: Capability[] = []
  private addMode = false
  private drawMode = false
  private drawPoints: PinPosition[] = []
  /** Color applied to the next pin/region created — chosen from the palette on the left,
   *  independent of add/draw mode so it can be set before or during either. */
  private selectedColor: string = DEFAULT_COLOR
  private dialogOpen = false
  private menuEl: HTMLDivElement | null = null

  private draggingId: string | null = null
  private dragMoved = false

  /** Set right before we ourselves assign `frameEl.src`; cleared on the load it causes.
   *  A `load` event that fires while this is false means the frame navigated on its own
   *  (the user clicked a link, a form submitted, a script redirected) — that's the signal
   *  we revert on, since in-canvas "browsing" to another page isn't supported. */
  private expectingFrameLoad = false
  /** Cached-page-only scroll state, fed by the injected reporter script. Null until the
   *  first report arrives (or forever, for a live page). */
  private pageScroll: { x: number; y: number } | null = null

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private palette = document.createElement('div')
  private urlLabel = document.createElement('span')
  private frameEl = document.createElement('iframe')
  private catcherEl = document.createElement('div')
  private regionsLayer = document.createElementNS(SVG_NS, 'svg')
  private regionBadgesLayer = document.createElement('div')
  private drawLayer = document.createElement('div')
  private overlayLayer = document.createElement('div')
  private emptyState = document.createElement('div')
  private pinEls = new Map<string, HTMLDivElement>()

  async start(): Promise<void> {
    this.buildChrome()
    onBridgeEvent('capabilities', (payload) => {
      this.capabilities = payload.capabilities
      this.renderToolbar()
    })
    onBridgeEvent('note.changed', () => void this.load())
    onBridgeEvent('anchor.selected', ({ id }) => this.focusAnchor(id))
    await this.load()

    window.addEventListener('resize', () => {
      this.renderPins()
      this.renderRegions()
    })
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drawMode) this.cancelDraw()
    })
    window.addEventListener('message', (e) => {
      if (e.source !== this.frameEl.contentWindow) return
      const data = e.data as { channel?: string; x?: number; y?: number } | null
      if (!data || data.channel !== PAGE_TRACK_CHANNEL) return
      if (typeof data.x !== 'number' || typeof data.y !== 'number') return
      this.pageScroll = { x: data.x, y: data.y }
      this.renderPins()
      this.renderRegions()
    })
  }

  private can(cap: Capability): boolean {
    return this.capabilities.includes(cap)
  }

  // -- data --------------------------------------------------------------

  private loadSeq = 0

  private async load(): Promise<void> {
    // A pin/region we just created/moved/deleted fires its own note.changed (anchor.create
    // etc. broadcast unconditionally) — that reload would otherwise race ahead of the
    // debounced sidecar write below and clobber it with stale data. Flushing first makes
    // every read read-after-write consistent with our own most recent local edit.
    const seq = ++this.loadSeq
    await this.flushSave()
    const [{ notes }, sidecarResult] = await Promise.all([
      callBridge('note.list', {}),
      callBridge('sidecar.read', {})
    ])
    // A second load() (e.g. our own explicit call after creating a pin, racing the
    // note.changed-triggered one above) can resolve out of order — if a newer load has
    // since started, its result is the one that should win, so drop this stale one rather
    // than let it clobber state with a read that predates the newer load's own flush.
    if (seq !== this.loadSeq) return
    this.notes = notes

    const sidecar = (sidecarResult.data as Sidecar | null) ?? null
    const nextUrl = sidecar?.url ?? ''
    this.cached = sidecar?.cached ?? false
    this.pins = sidecar?.pins ?? {}
    this.regions = sidecar?.regions ?? {}

    if (nextUrl !== this.siteUrl) {
      this.siteUrl = nextUrl
      this.pageScroll = null
      await this.loadFrame()
    }

    this.renderToolbar()
    this.renderPins()
    this.renderRegions()
    this.updateEmptyState()
  }

  private async loadFrame(): Promise<void> {
    this.expectingFrameLoad = true
    if (!this.siteUrl) {
      this.expectingFrameLoad = false
      this.frameEl.removeAttribute('src')
      return
    }
    if (this.cached) {
      const { url } = await callBridge('asset.url', { assetId: 'page.html' })
      this.frameEl.src = url ?? this.siteUrl
    } else {
      this.frameEl.src = this.siteUrl
    }
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Sidecar | null = null

  private scheduleSave(): void {
    this.pendingSave = { url: this.siteUrl, cached: this.cached, pins: this.pins, regions: this.regions }
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.flushSave(), 250)
  }

  private async flushSave(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    if (!this.pendingSave) return
    const data = this.pendingSave
    this.pendingSave = null
    await callBridge('sidecar.write', { data })
  }

  private notesById(): Map<string, NoteRecord> {
    return new Map(this.notes.map((n) => [n.id, n]))
  }

  // -- chrome --------------------------------------------------------------

  private buildChrome(): void {
    this.root.style.position = 'relative'
    this.root.style.width = '100%'
    this.root.style.height = '100%'
    this.root.style.fontFamily = theme.fontSans
    this.root.style.background = theme.bgDeep
    this.root.style.overflow = 'hidden'

    Object.assign(this.frameEl.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      border: 'none',
      background: '#fff'
    })
    this.frameEl.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox'
    )
    this.frameEl.addEventListener('load', () => {
      if (this.expectingFrameLoad) {
        this.expectingFrameLoad = false
        return
      }
      // The frame navigated on its own (a link, a form submit, a script redirect) —
      // "browsing" away from the pinned page isn't supported, so snap it back.
      void this.loadFrame()
    })
    this.root.appendChild(this.frameEl)

    // Only shown during "+ Add pin"/"+ Draw region" mode — a plain click lands directly on
    // the embedded (often cross-origin) page and we'd never see it, so this transparent
    // layer catches the next click for us instead, then gets out of the way again.
    Object.assign(this.catcherEl.style, {
      position: 'absolute',
      inset: '0',
      display: 'none',
      cursor: 'crosshair',
      zIndex: '15'
    })
    this.catcherEl.addEventListener('click', (e) => this.onCatcherClick(e))
    this.root.appendChild(this.catcherEl)

    this.regionsLayer.setAttribute('viewBox', '0 0 1 1')
    this.regionsLayer.setAttribute('preserveAspectRatio', 'none')
    Object.assign(this.regionsLayer.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      overflow: 'visible'
    })
    this.root.appendChild(this.regionsLayer)

    Object.assign(this.regionBadgesLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    this.root.appendChild(this.regionBadgesLayer)

    Object.assign(this.drawLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    this.root.appendChild(this.drawLayer)

    Object.assign(this.overlayLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    this.root.appendChild(this.overlayLayer)

    Object.assign(this.toolbar.style, {
      position: 'absolute',
      top: '14px',
      left: '14px',
      right: '150px',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      zIndex: '500'
    })
    this.root.appendChild(this.toolbar)

    Object.assign(this.palette.style, {
      position: 'absolute',
      top: '58px',
      left: '14px',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      padding: '8px',
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '10px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
      zIndex: '500'
    })
    this.root.appendChild(this.palette)

    Object.assign(this.urlLabel.style, {
      font: '500 11px ' + theme.fontSans,
      color: theme.textFaint,
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '6px',
      padding: '6px 10px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      minWidth: 0
    })

    Object.assign(this.emptyState.style, {
      position: 'absolute',
      inset: '0',
      display: 'none',
      alignItems: 'center',
      justifyContent: 'center',
      color: theme.textMuted,
      fontSize: '13px',
      zIndex: '2',
      pointerEvents: 'none'
    })
    this.emptyState.textContent = 'No site loaded.'
    this.root.appendChild(this.emptyState)

    this.renderToolbar()
  }

  private updateEmptyState(): void {
    this.emptyState.style.display = this.siteUrl ? 'none' : 'flex'
    this.frameEl.style.visibility = this.siteUrl ? 'visible' : 'hidden'
  }

  private makeButton(label: string, onClick: () => void, primary = false): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.textContent = label
    Object.assign(btn.style, {
      font: '500 12px ' + theme.fontSans,
      padding: '7px 12px',
      borderRadius: '8px',
      border: `1px solid ${primary ? theme.cyan : theme.border}`,
      background: primary ? theme.cyan : theme.bgElevated,
      color: primary ? '#04222B' : theme.text,
      cursor: 'pointer',
      flexShrink: 0
    })
    btn.addEventListener('click', onClick)
    return btn
  }

  private renderPalette(): void {
    this.palette.innerHTML = ''
    // Only shown while actively placing a pin/region — that's when the color choice
    // actually matters (pick it, then click the page to place). display:none (not just an
    // empty innerHTML) since the container's own padding/border would otherwise still
    // paint a small empty swatch-shaped box.
    if (!(this.siteUrl && this.can('create-notes')) || (!this.addMode && !this.drawMode)) {
      this.palette.style.display = 'none'
      return
    }
    this.palette.style.display = 'flex'
    for (const c of COLORS) {
      const swatch = document.createElement('button')
      swatch.title = c.id
      swatch.setAttribute('aria-label', `${c.id} color`)
      const selected = this.selectedColor === c.value
      Object.assign(swatch.style, {
        width: '22px',
        height: '22px',
        borderRadius: '50%',
        border: `2px solid ${selected ? theme.text : theme.bgDeep}`,
        boxShadow: selected ? `0 0 0 3px ${hexToRgba(c.value, 0.35)}` : 'none',
        background: c.value,
        padding: '0',
        cursor: 'pointer'
      })
      swatch.addEventListener('click', () => {
        this.selectedColor = c.value
        this.renderPalette()
      })
      this.palette.appendChild(swatch)
    }
  }

  private renderToolbar(): void {
    this.toolbar.innerHTML = ''
    this.renderPalette()
    // The address label is a publisher-toggleable feature — a published canvas can
    // hide which URL it embeds (see canvas.json "features").
    if (featureEnabled('page-url')) {
      this.urlLabel.textContent = this.siteUrl || 'No site loaded'
      this.urlLabel.title = this.siteUrl
        ? this.cached
          ? 'Cached copy — pins and regions stay attached to page content while scrolling.'
          : "Live page — pins and regions are positioned on the canvas view, not the page's content, since a live embed's scroll position can't be read across origins."
        : ''
      this.toolbar.appendChild(this.urlLabel)
    }

    if (this.siteUrl && this.can('create-notes')) {
      const addBtn = this.makeButton(
        this.addMode ? 'Click page to place…' : '+ Add pin',
        () => {
          this.addMode = !this.addMode
          if (this.addMode) this.cancelDraw()
          this.renderToolbar()
          this.updateCatcherVisibility()
        },
        true
      )
      if (this.addMode) addBtn.style.background = theme.cyanBright
      this.toolbar.appendChild(addBtn)

      const drawBtn = this.makeButton(
        this.drawMode ? `Click to add point, click first to close (${this.drawPoints.length})` : '+ Draw region',
        () => {
          this.drawMode = !this.drawMode
          this.drawPoints = []
          if (this.drawMode) this.addMode = false
          this.renderToolbar()
          this.renderDrawPreview()
          this.updateCatcherVisibility()
        },
        true
      )
      if (this.drawMode) drawBtn.style.background = theme.cyanBright
      this.toolbar.appendChild(drawBtn)
    }
  }

  private updateCatcherVisibility(): void {
    this.catcherEl.style.display = this.addMode || this.drawMode ? 'block' : 'none'
  }

  private cancelDraw(): void {
    if (!this.drawMode && this.drawPoints.length === 0) return
    this.drawMode = false
    this.drawPoints = []
    this.renderToolbar()
    this.renderDrawPreview()
    this.updateCatcherVisibility()
  }

  // -- effective position (page-tracked when possible, viewport-relative otherwise) ------

  private effectiveFrac(pos: PinPosition): { xFrac: number; yFrac: number } {
    if (pos.pagePos && this.pageScroll) {
      const rect = this.frameEl.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        return {
          xFrac: (pos.pagePos.x - this.pageScroll.x) / rect.width,
          yFrac: (pos.pagePos.y - this.pageScroll.y) / rect.height
        }
      }
    }
    return { xFrac: pos.xFrac, yFrac: pos.yFrac }
  }

  // -- pins / regions: creation ------------------------------------------

  private onCatcherClick(e: MouseEvent): void {
    if (this.dialogOpen) return
    const rect = this.catcherEl.getBoundingClientRect()
    const xFrac = (e.clientX - rect.left) / rect.width
    const yFrac = (e.clientY - rect.top) / rect.height
    const pagePos: PagePos | undefined =
      this.cached && this.pageScroll
        ? { x: this.pageScroll.x + (e.clientX - rect.left), y: this.pageScroll.y + (e.clientY - rect.top) }
        : undefined
    const pos: PinPosition = { xFrac, yFrac, pagePos, color: this.selectedColor }

    if (this.drawMode) {
      this.onDrawClick(pos, rect)
      return
    }
    if (!this.addMode) return
    this.addMode = false
    this.renderToolbar()
    this.updateCatcherVisibility()
    this.promptCreatePin(pos)
  }

  private onDrawClick(pos: PinPosition, rect: DOMRect): void {
    const first = this.drawPoints[0]
    if (first) {
      const distPx = Math.hypot((pos.xFrac - first.xFrac) * rect.width, (pos.yFrac - first.yFrac) * rect.height)
      if (this.drawPoints.length >= 3 && distPx < 14) {
        const points = this.drawPoints
        this.drawMode = false
        this.drawPoints = []
        this.renderToolbar()
        this.renderDrawPreview()
        this.updateCatcherVisibility()
        this.promptCreateRegion(points)
        return
      }
    }
    this.drawPoints.push(pos)
    this.renderToolbar()
    this.renderDrawPreview()
  }

  private renderDrawPreview(): void {
    this.drawLayer.innerHTML = ''
    if (this.drawPoints.length === 0) return

    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('viewBox', '0 0 1 1')
    svg.setAttribute('preserveAspectRatio', 'none')
    Object.assign(svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', overflow: 'visible' })
    const poly = document.createElementNS(SVG_NS, 'polyline')
    poly.setAttribute('points', this.drawPoints.map((p) => `${p.xFrac},${p.yFrac}`).join(' '))
    poly.setAttribute('fill', 'none')
    poly.setAttribute('stroke', this.selectedColor)
    poly.setAttribute('stroke-width', '2')
    poly.setAttribute('vector-effect', 'non-scaling-stroke')
    svg.appendChild(poly)
    this.drawLayer.appendChild(svg)

    for (const [i, p] of this.drawPoints.entries()) {
      const dot = document.createElement('div')
      Object.assign(dot.style, {
        position: 'absolute',
        left: `${p.xFrac * 100}%`,
        top: `${p.yFrac * 100}%`,
        transform: 'translate(-50%, -50%)',
        width: i === 0 ? '12px' : '8px',
        height: i === 0 ? '12px' : '8px',
        borderRadius: '50%',
        background: this.selectedColor,
        border: `2px solid ${theme.bgDeep}`
      })
      this.drawLayer.appendChild(dot)
    }
  }

  private regionCentroid(points: PinPosition[]): { xFrac: number; yFrac: number } {
    const fracs = points.map((p) => this.effectiveFrac(p))
    const n = fracs.length
    return {
      xFrac: fracs.reduce((s, p) => s + p.xFrac, 0) / n,
      yFrac: fracs.reduce((s, p) => s + p.yFrac, 0) / n
    }
  }

  /** Top-left corner of the region's bounding box — used only for the delete badge, so it
   *  sits out of the way instead of in the middle of the shape where a click meant for the
   *  region itself could land on it by accident. */
  private regionTopLeft(points: PinPosition[]): { xFrac: number; yFrac: number } {
    const fracs = points.map((p) => this.effectiveFrac(p))
    return {
      xFrac: Math.min(...fracs.map((p) => p.xFrac)),
      yFrac: Math.min(...fracs.map((p) => p.yFrac))
    }
  }

  private promptCreateRegion(points: PinPosition[]): void {
    this.promptTitle('New region — note title', 'e.g. Pricing table', (title) => void this.createRegion(title, points))
  }

  private promptCreatePin(pos: PinPosition): void {
    this.promptTitle('New pin — note title', 'e.g. Pricing section', (title) => void this.createPin(title, pos))
  }

  /** Shared title-entry dialog for both pins and regions.
   *  A stuck full-screen overlay (never removed, for whatever reason) would silently eat
   *  every click underneath it — the guard plus letting the backdrop itself dismiss the
   *  dialog means there's always a way back to an interactive canvas. */
  private promptTitle(label: string, placeholder: string, onConfirm: (title: string) => void): void {
    if (this.dialogOpen) return
    this.dialogOpen = true

    const overlay = document.createElement('div')
    Object.assign(overlay.style, {
      position: 'absolute',
      inset: '0',
      background: 'rgba(6,10,13,0.55)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: '20'
    })
    const panel = document.createElement('div')
    Object.assign(panel.style, {
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '12px',
      padding: '16px',
      width: '280px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
    })
    const labelEl = document.createElement('div')
    labelEl.textContent = label
    labelEl.style.cssText = `font-size:12px;color:${theme.textMuted};margin-bottom:8px;`
    const input = document.createElement('input')
    input.placeholder = placeholder
    Object.assign(input.style, {
      width: '100%',
      boxSizing: 'border-box',
      background: theme.bgElevated,
      border: `1px solid ${theme.border}`,
      borderRadius: '8px',
      padding: '8px 10px',
      color: theme.text,
      fontSize: '13px',
      marginBottom: '12px'
    })
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'

    const close = (): void => {
      overlay.remove()
      this.dialogOpen = false
    }

    const cancel = this.makeButton('Cancel', close)
    const confirm = this.makeButton(
      'Create',
      () => {
        const title = input.value.trim()
        close()
        if (title) onConfirm(title)
      },
      true
    )
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirm.click()
      if (e.key === 'Escape') cancel.click()
    })
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close()
    })
    row.append(cancel, confirm)
    panel.append(labelEl, input, row)
    overlay.appendChild(panel)
    this.root.appendChild(overlay)
    input.focus()
  }

  private closeMenu(): void {
    this.menuEl?.remove()
    this.menuEl = null
  }

  /** Shared yes/no dialog for delete confirmations — same overlay/backdrop-dismiss shape
   *  as promptTitle, but with a message instead of an input and a danger-styled confirm
   *  button, matching the host app's own ConfirmDialog. */
  private promptConfirm(title: string, body: string, confirmLabel: string, onConfirm: () => void): void {
    if (this.dialogOpen) return
    this.dialogOpen = true

    const overlay = document.createElement('div')
    Object.assign(overlay.style, {
      position: 'absolute',
      inset: '0',
      background: 'rgba(6,10,13,0.55)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: '20'
    })
    const panel = document.createElement('div')
    Object.assign(panel.style, {
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '12px',
      padding: '16px',
      width: '300px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
    })
    const titleEl = document.createElement('div')
    titleEl.textContent = title
    titleEl.style.cssText = `font-size:14px;font-weight:600;color:${theme.text};margin-bottom:8px;`
    const bodyEl = document.createElement('div')
    bodyEl.textContent = body
    bodyEl.style.cssText = `font-size:12px;color:${theme.textMuted};margin-bottom:16px;line-height:1.5;`
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    const close = (): void => {
      overlay.remove()
      this.dialogOpen = false
      window.removeEventListener('keydown', onKey)
    }

    const cancel = this.makeButton('Cancel', close)
    const confirmBtn = this.makeButton(confirmLabel, () => {
      close()
      onConfirm()
    })
    Object.assign(confirmBtn.style, { background: theme.danger, borderColor: theme.danger, color: '#2b0a0a' })
    window.addEventListener('keydown', onKey)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close()
    })
    row.append(cancel, confirmBtn)
    panel.append(titleEl, bodyEl, row)
    overlay.appendChild(panel)
    this.root.appendChild(overlay)
    confirmBtn.focus()
  }

  /** Small popup used both for the region right-click menu and, when a region holds more
   *  than one note, the "which one?" list shown on a plain click. */
  private showMenu(clientX: number, clientY: number, items: MenuItem[]): void {
    this.closeMenu()
    const rect = this.root.getBoundingClientRect()
    const menu = document.createElement('div')
    Object.assign(menu.style, {
      position: 'absolute',
      left: `${clientX - rect.left}px`,
      top: `${clientY - rect.top}px`,
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '8px',
      padding: '4px',
      minWidth: '170px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      zIndex: '40'
    })
    for (const item of items) {
      const btn = document.createElement('button')
      btn.textContent = item.label
      Object.assign(btn.style, {
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '7px 10px',
        borderRadius: '6px',
        fontSize: '13px',
        color: item.danger ? theme.danger : theme.text,
        background: 'transparent',
        cursor: 'pointer'
      })
      btn.addEventListener('pointerenter', () => (btn.style.background = theme.bgElevated))
      btn.addEventListener('pointerleave', () => (btn.style.background = 'transparent'))
      btn.addEventListener('click', () => {
        this.closeMenu()
        item.onClick()
      })
      menu.appendChild(btn)
    }
    this.root.appendChild(menu)
    this.menuEl = menu
    // Deferred so this doesn't immediately see the very pointerdown that opened the menu
    // (contextmenu fires after that pointerdown has already been dispatched, but a
    // pointerdown INSIDE the menu — i.e. the user clicking an item — must NOT close it
    // here, or the button's own click event never gets to fire on an element we just
    // removed out from under it).
    setTimeout(() => {
      const onPointerDown = (e: PointerEvent): void => {
        if (!menu.contains(e.target as Node)) this.closeMenu()
      }
      window.addEventListener('pointerdown', onPointerDown, { once: true })
    }, 0)
  }

  /** Small floating swatch picker for the pin/region right-click "Change color" entry —
   *  positioned at the same point the context menu was, dismissed the same way. */
  private showColorMenu(clientX: number, clientY: number, current: string, onPick: (color: string) => void): void {
    this.closeMenu()
    const rect = this.root.getBoundingClientRect()
    const menu = document.createElement('div')
    Object.assign(menu.style, {
      position: 'absolute',
      left: `${clientX - rect.left}px`,
      top: `${clientY - rect.top}px`,
      display: 'flex',
      gap: '8px',
      padding: '8px',
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      borderRadius: '10px',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      zIndex: '40'
    })
    for (const c of COLORS) {
      const swatch = document.createElement('button')
      swatch.title = c.id
      swatch.setAttribute('aria-label', `${c.id} color`)
      const selected = current === c.value
      Object.assign(swatch.style, {
        width: '22px',
        height: '22px',
        borderRadius: '50%',
        border: `2px solid ${selected ? theme.text : theme.bgDeep}`,
        boxShadow: selected ? `0 0 0 3px ${hexToRgba(c.value, 0.35)}` : 'none',
        background: c.value,
        padding: '0',
        cursor: 'pointer'
      })
      swatch.addEventListener('click', () => {
        this.closeMenu()
        onPick(c.value)
      })
      menu.appendChild(swatch)
    }
    this.root.appendChild(menu)
    this.menuEl = menu
    setTimeout(() => {
      const onPointerDown = (e: PointerEvent): void => {
        if (!menu.contains(e.target as Node)) this.closeMenu()
      }
      window.addEventListener('pointerdown', onPointerDown, { once: true })
    }, 0)
  }

  private setPinColor(id: string, color: string): void {
    const pin = this.pins[id]
    if (!pin) return
    this.pins[id] = { ...pin, color }
    this.scheduleSave()
    this.pinEls.get(id)?.remove()
    this.pinEls.delete(id)
    this.renderPins()
  }

  private setRegionColor(regionId: string, color: string): void {
    const region = this.regions[regionId]
    if (!region) return
    region.color = color
    this.scheduleSave()
    this.renderRegions()
  }

  private showError(message: string): void {
    const banner = document.createElement('div')
    banner.textContent = message
    Object.assign(banner.style, {
      position: 'absolute',
      bottom: '14px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: theme.bgSurface,
      border: `1px solid ${theme.danger}`,
      color: theme.text,
      padding: '8px 14px',
      borderRadius: '8px',
      fontSize: '12px',
      zIndex: '30',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
    })
    this.root.appendChild(banner)
    setTimeout(() => banner.remove(), 4000)
  }

  private async createPin(title: string, pos: PinPosition): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = pos
      this.scheduleSave()
      await this.load()
    } catch (err) {
      this.showError(err instanceof Error ? err.message : 'Could not create the pin.')
    }
  }

  private deletePin(id: string): void {
    if (!this.can('delete-notes')) return
    this.promptConfirm(
      'Delete this pin?',
      'This will permanently delete the note pinned here. This action cannot be undone.',
      'Delete',
      () => void this.doDeletePin(id)
    )
  }

  private async doDeletePin(id: string): Promise<void> {
    try {
      await callBridge('anchor.delete', { id })
      delete this.pins[id]
      this.scheduleSave()
      this.renderPins()
    } catch (err) {
      this.showError(err instanceof Error ? err.message : 'Could not delete the pin.')
    }
  }

  private async openPin(id: string): Promise<void> {
    await callBridge('anchor.click', { id })
  }

  private async createRegion(title: string, points: PinPosition[]): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.regions[genLocalId()] = { points, noteIds: [note.id], color: this.selectedColor }
      this.scheduleSave()
      await this.load()
    } catch (err) {
      this.showError(err instanceof Error ? err.message : 'Could not create the region.')
    }
  }

  private deleteRegionNotes(regionId: string): void {
    if (!this.can('delete-notes')) return
    const region = this.regions[regionId]
    if (!region) return
    const count = region.noteIds.length
    this.promptConfirm(
      'Delete this region?',
      count > 1
        ? `This will permanently delete ${count} notes associated with this region. This action cannot be undone.`
        : 'This will permanently delete the note associated with this region. This action cannot be undone.',
      'Delete',
      () => void this.doDeleteRegionNotes(regionId)
    )
  }

  private async doDeleteRegionNotes(regionId: string): Promise<void> {
    const region = this.regions[regionId]
    if (!region) return
    try {
      for (const id of region.noteIds) {
        await callBridge('anchor.delete', { id })
      }
      delete this.regions[regionId]
      this.scheduleSave()
      await this.load()
    } catch (err) {
      this.showError(err instanceof Error ? err.message : 'Could not delete the region.')
    }
  }

  /** A region with one note opens it directly; with several, shows a small picker. */
  private openRegion(regionId: string, liveNoteIds: string[]): void {
    if (liveNoteIds.length === 1) {
      void this.openPin(liveNoteIds[0])
      return
    }
    const byId = this.notesById()
    const rect = this.regionsLayer.getBoundingClientRect()
    this.showMenu(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      liveNoteIds.map((id) => ({
        label: byId.get(id)?.title ?? 'Untitled',
        onClick: () => void this.openPin(id)
      }))
    )
  }

  // -- drag ------------------------------------------------------------------

  /** Pointer capture (rather than a global window listener) so pointermove/pointerup keep
   *  routing to this pin even while the cursor is over the embedded (possibly
   *  cross-origin) iframe, which would otherwise swallow them. */
  private beginDrag(id: string, pin: HTMLDivElement, e: PointerEvent): void {
    // Read-only (e.g. a published site): pins open their note on click but can't
    // be moved.
    if (!this.can('canvas-sidecar')) return
    pin.setPointerCapture(e.pointerId)
    this.draggingId = id
    this.dragMoved = false

    const onMove = (ev: PointerEvent): void => {
      const rect = this.root.getBoundingClientRect()
      const xFrac = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width))
      const yFrac = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height))
      const pagePos: PagePos | undefined =
        this.cached && this.pageScroll
          ? { x: this.pageScroll.x + (ev.clientX - rect.left), y: this.pageScroll.y + (ev.clientY - rect.top) }
          : undefined
      this.pins[id] = { ...this.pins[id], xFrac, yFrac, pagePos }
      this.dragMoved = true
      pin.style.left = `${xFrac * 100}%`
      pin.style.top = `${yFrac * 100}%`
    }
    const onUp = (): void => {
      pin.removeEventListener('pointermove', onMove)
      pin.removeEventListener('pointerup', onUp)
      pin.removeEventListener('pointercancel', onUp)
      if (this.dragMoved) this.scheduleSave()
      this.draggingId = null
    }
    pin.addEventListener('pointermove', onMove)
    pin.addEventListener('pointerup', onUp)
    pin.addEventListener('pointercancel', onUp)
  }

  // -- pin rendering -----------------------------------------------------

  private renderPins(): void {
    const byId = this.notesById()
    const liveIds = new Set(Object.keys(this.pins).filter((id) => byId.has(id)))

    for (const [id, el] of this.pinEls) {
      if (!liveIds.has(id)) {
        el.remove()
        this.pinEls.delete(id)
      }
    }

    for (const id of liveIds) {
      const pos = this.pins[id]
      const note = byId.get(id)!
      if (!this.pinEls.has(id)) {
        this.pinEls.set(id, this.buildPinEl(id))
      }
      const el = this.pinEls.get(id)!
      const frac = this.effectiveFrac(pos)
      el.style.left = `${frac.xFrac * 100}%`
      el.style.top = `${frac.yFrac * 100}%`
      // A page-tracked pin that's been scrolled out of view should disappear rather than
      // pile up at the edge of the frame.
      const offscreen = pos.pagePos != null && (frac.xFrac < -0.05 || frac.xFrac > 1.05 || frac.yFrac < -0.05 || frac.yFrac > 1.05)
      el.style.display = offscreen ? 'none' : ''
      const tooltip = el.querySelector<HTMLDivElement>('[data-tooltip]')
      if (tooltip) tooltip.textContent = note.title
    }
  }

  private buildPinEl(id: string): HTMLDivElement {
    const color = this.pins[id]?.color ?? DEFAULT_COLOR
    const pin = document.createElement('div')
    Object.assign(pin.style, {
      position: 'absolute',
      width: '18px',
      height: '18px',
      marginLeft: '-9px',
      marginTop: '-9px',
      borderRadius: '50%',
      background: color,
      border: `2px solid ${theme.bgDeep}`,
      boxShadow: `0 0 0 4px ${hexToRgba(color, 0.25)}`,
      cursor: 'pointer',
      pointerEvents: 'auto'
    })

    const tooltip = document.createElement('div')
    tooltip.setAttribute('data-tooltip', '')
    Object.assign(tooltip.style, {
      position: 'absolute',
      bottom: '24px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      color: theme.text,
      padding: '3px 8px',
      borderRadius: '6px',
      fontSize: '11px',
      whiteSpace: 'nowrap',
      pointerEvents: 'none'
    })
    pin.appendChild(tooltip)

    if (this.can('delete-notes')) {
      const del = document.createElement('div')
      del.textContent = '×'
      Object.assign(del.style, {
        position: 'absolute',
        top: '-16px',
        right: '-16px',
        width: '14px',
        height: '14px',
        borderRadius: '50%',
        background: theme.bgSurface,
        border: `1px solid ${theme.border}`,
        color: theme.danger,
        fontSize: '11px',
        lineHeight: '13px',
        textAlign: 'center',
        opacity: '0',
        cursor: 'pointer'
      })
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.deletePin(id)
      })
      pin.appendChild(del)
      pin.addEventListener('pointerenter', () => (del.style.opacity = '1'))
      pin.addEventListener('pointerleave', () => (del.style.opacity = '0'))
    }

    pin.addEventListener('pointerdown', (e) => {
      e.stopPropagation()
      this.beginDrag(id, pin, e)
    })
    pin.addEventListener('click', (e) => {
      e.stopPropagation()
      if (this.dragMoved) {
        this.dragMoved = false
        return
      }
      void this.openPin(id)
    })
    pin.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!this.can('canvas-sidecar')) return
      const { clientX, clientY } = e
      const items: MenuItem[] = [
        {
          label: 'Change color',
          onClick: () =>
            this.showColorMenu(clientX, clientY, this.pins[id]?.color ?? DEFAULT_COLOR, (color) =>
              this.setPinColor(id, color)
            )
        }
      ]
      if (this.can('delete-notes')) {
        items.push({ label: 'Delete pin', danger: true, onClick: () => this.deletePin(id) })
      }
      this.showMenu(clientX, clientY, items)
    })

    this.overlayLayer.appendChild(pin)
    return pin
  }

  // -- region rendering ----------------------------------------------------

  private renderRegions(): void {
    this.regionsLayer.innerHTML = ''
    this.regionBadgesLayer.innerHTML = ''
    const byId = this.notesById()

    for (const [id, region] of Object.entries(this.regions)) {
      const liveNoteIds = region.noteIds.filter((n) => byId.has(n))
      if (liveNoteIds.length === 0 || region.points.length < 3) continue

      const fracs = region.points.map((p) => this.effectiveFrac(p))
      const color = region.color ?? DEFAULT_COLOR

      const poly = document.createElementNS(SVG_NS, 'polygon')
      poly.setAttribute('data-region', id)
      poly.setAttribute('points', fracs.map((p) => `${p.xFrac},${p.yFrac}`).join(' '))
      poly.setAttribute('fill', hexToRgba(color, 0.25))
      poly.setAttribute('stroke', color)
      poly.setAttribute('stroke-width', '2')
      poly.setAttribute('vector-effect', 'non-scaling-stroke')
      poly.style.cursor = 'pointer'
      poly.style.pointerEvents = 'auto'
      // A visibly stronger highlight (brighter fill + thicker outline, same hue) so it's
      // obvious the shape is clickable, not just decoration.
      poly.addEventListener('pointerenter', () => {
        poly.setAttribute('fill', hexToRgba(color, 0.45))
        poly.setAttribute('stroke-width', '3')
        del.style.opacity = '1'
      })
      poly.addEventListener('pointerleave', () => {
        poly.setAttribute('fill', hexToRgba(color, 0.25))
        poly.setAttribute('stroke-width', '2')
        del.style.opacity = '0'
      })
      poly.addEventListener('click', () => this.openRegion(id, liveNoteIds))
      poly.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!this.can('canvas-sidecar')) return
        const { clientX, clientY } = e
        this.showMenu(clientX, clientY, [
          {
            label: 'Change color',
            onClick: () =>
              this.showColorMenu(clientX, clientY, this.regions[id]?.color ?? DEFAULT_COLOR, (c) =>
                this.setRegionColor(id, c)
              )
          },
          {
            label: liveNoteIds.length > 1 ? `Delete ${liveNoteIds.length} associated notes` : 'Delete associated note',
            danger: true,
            onClick: () => void this.deleteRegionNotes(id)
          }
        ])
      })
      this.regionsLayer.appendChild(poly)

      const del = document.createElement('div')
      const topLeft = this.regionTopLeft(region.points)
      Object.assign(del.style, {
        position: 'absolute',
        left: `${topLeft.xFrac * 100}%`,
        top: `${topLeft.yFrac * 100}%`,
        transform: 'translate(-50%, -50%)',
        width: '18px',
        height: '18px',
        borderRadius: '50%',
        background: theme.bgSurface,
        border: `1px solid ${theme.border}`,
        color: theme.danger,
        fontSize: '13px',
        lineHeight: '16px',
        textAlign: 'center',
        opacity: '0',
        cursor: 'pointer',
        pointerEvents: this.can('delete-notes') ? 'auto' : 'none'
      })
      del.textContent = this.can('delete-notes') ? '×' : ''
      del.title = liveNoteIds.length > 1 ? `Delete ${liveNoteIds.length} notes` : 'Delete note'
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.deleteRegionNotes(id)
      })
      del.addEventListener('pointerenter', () => (del.style.opacity = '1'))
      del.addEventListener('pointerleave', () => (del.style.opacity = '0'))
      this.regionBadgesLayer.appendChild(del)

      const label = document.createElement('div')
      const centroid = this.regionCentroid(region.points)
      const titles = liveNoteIds.map((n) => byId.get(n)?.title ?? 'Untitled')
      label.textContent = titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : titles[0]
      Object.assign(label.style, {
        position: 'absolute',
        left: `${centroid.xFrac * 100}%`,
        top: `${centroid.yFrac * 100}%`,
        transform: 'translate(-50%, -50%)',
        background: theme.bgSurface,
        border: `1px solid ${theme.border}`,
        color: theme.text,
        padding: '3px 8px',
        borderRadius: '6px',
        fontSize: '11px',
        whiteSpace: 'nowrap',
        pointerEvents: 'none'
      })
      this.regionBadgesLayer.appendChild(label)
    }
  }

  // -- go to file -----------------------------------------------------------

  /** Handles the host's `anchor.selected` event (fired after "Go to file" picks a note
   *  this canvas owns). Pins/regions here don't pan/zoom (there's no camera to move) —
   *  just flash whichever one matches. */
  private focusAnchor(id: string): void {
    const pin = this.pins[id]
    if (pin) {
      this.flashPin(id)
      return
    }
    const region = Object.entries(this.regions).find(([, r]) => r.noteIds.includes(id))
    if (!region) return
    this.flashRegion(region[0])
  }

  private flashPin(id: string): void {
    const color = this.pins[id]?.color ?? DEFAULT_COLOR
    pulse(
      3,
      180,
      (on) => {
        const el = this.pinEls.get(id)
        if (el) el.style.boxShadow = on ? `0 0 0 8px ${hexToRgba(color, 0.45)}` : `0 0 0 4px ${hexToRgba(color, 0.25)}`
      },
      () => {
        const el = this.pinEls.get(id)
        if (el) el.style.boxShadow = `0 0 0 4px ${hexToRgba(color, 0.25)}`
      }
    )
  }

  private flashRegion(id: string): void {
    const color = this.regions[id]?.color ?? DEFAULT_COLOR
    pulse(
      3,
      180,
      (on) => {
        const poly = this.regionsLayer.querySelector<SVGPolygonElement>(`[data-region="${id}"]`)
        if (!poly) return
        poly.setAttribute('fill', hexToRgba(color, on ? 0.45 : 0.25))
      },
      () => {
        const poly = this.regionsLayer.querySelector<SVGPolygonElement>(`[data-region="${id}"]`)
        if (!poly) return
        poly.setAttribute('fill', hexToRgba(color, 0.25))
      }
    )
  }
}

void new WebpageApp().start()
