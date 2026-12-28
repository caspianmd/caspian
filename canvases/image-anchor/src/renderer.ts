import { callBridge, onBridgeEvent } from '../../_sdk/bridge'
import { theme } from '../../_sdk/theme'
import { pulse } from '../../_sdk/flash'
import { featureEnabled } from '../../_sdk/features'
import type { Capability, NoteRecord } from '../../../shared/types'

interface PinPosition {
  xFrac: number
  yFrac: number
}

interface Pin extends PinPosition {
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
  assetId: string | null
  pins: Record<string, Pin>
  regions: Record<string, RegionShape>
}

interface MenuItem {
  label: string
  danger?: boolean
  onClick: () => void
}

const SVG_NS = 'http://www.w3.org/2000/svg'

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

class ImageAnchorApp {
  private notes: NoteRecord[] = []
  private assetId: string | null = null
  private assetUrl: string | null = null
  private pins: Record<string, Pin> = {}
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
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  private draggingId: string | null = null
  private dragMoved = false
  private panning = false
  private panStart = { x: 0, y: 0 }
  private viewport = { x: 0, y: 0, scale: 1 }

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private palette = document.createElement('div')
  private viewportEl = document.createElement('div')
  private contentEl = document.createElement('div')
  private figureEl = document.createElement('div')
  private imgEl = document.createElement('img')
  private regionsLayer = document.createElementNS(SVG_NS, 'svg')
  private drawLayer = document.createElement('div')
  /** Sits OUTSIDE contentEl's pan/zoom transform, unlike regionsLayer/drawLayer — pins and
   *  region badges/labels are positioned here in screen pixels (see toScreen) so they stay
   *  a constant on-screen size at any zoom level, matching how the map/model-viewer
   *  canvases render their own pin/label overlays. */
  private overlayLayer = document.createElement('div')
  private regionBadgesLayer = document.createElement('div')
  private pinsLayer = document.createElement('div')
  private emptyState = document.createElement('div')

  async start(): Promise<void> {
    this.buildChrome()
    onBridgeEvent('capabilities', (payload) => {
      this.capabilities = payload.capabilities
      this.renderToolbar()
    })
    onBridgeEvent('note.changed', () => void this.load())
    onBridgeEvent('anchor.selected', ({ id }) => this.focusAnchor(id))
    await this.load()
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
    // A second load() (e.g. our own explicit call after creating a pin/region, racing the
    // note.changed-triggered one above) can resolve out of order — if a newer load has
    // since started, its result is the one that should win, so drop this stale one rather
    // than let it clobber state with a read that predates the newer load's own flush.
    if (seq !== this.loadSeq) return
    this.notes = notes

    const sidecar = (sidecarResult.data as Sidecar | null) ?? null
    this.assetId = sidecar?.assetId ?? null
    this.pins = sidecar?.pins ?? {}
    this.regions = sidecar?.regions ?? {}

    if (this.assetId) {
      const { url } = await callBridge('asset.url', { assetId: this.assetId })
      this.assetUrl = url
    } else {
      this.assetUrl = null
    }

    this.render()
  }

  private pendingSave: Sidecar | null = null

  private scheduleSave(): void {
    this.pendingSave = { assetId: this.assetId, pins: this.pins, regions: this.regions }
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

    Object.assign(this.viewportEl.style, {
      position: 'absolute',
      inset: '0',
      overflow: 'hidden',
      cursor: 'grab'
    })
    Object.assign(this.contentEl.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      transformOrigin: '0 0'
    })
    Object.assign(this.figureEl.style, {
      position: 'relative',
      display: 'inline-block',
      lineHeight: '0'
    })
    Object.assign(this.imgEl.style, {
      display: 'block',
      maxWidth: 'none',
      userSelect: 'none',
      pointerEvents: 'none'
    })
    // Without pointer-events:none here, the topmost layer would catch every click/hover
    // across the whole image, including the empty space over a region underneath, and
    // regions would never see a pointerenter/click at all. Individual pins/badges/points
    // opt back in with their own pointer-events:auto, same as every other canvas type's
    // overlay layer already does.
    Object.assign(this.pinsLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    this.regionsLayer.setAttribute('viewBox', '0 0 1 1')
    this.regionsLayer.setAttribute('preserveAspectRatio', 'none')
    Object.assign(this.regionsLayer.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      overflow: 'visible'
    })
    Object.assign(this.regionBadgesLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    Object.assign(this.drawLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    Object.assign(this.overlayLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })

    this.figureEl.append(this.imgEl, this.regionsLayer, this.drawLayer)
    this.contentEl.appendChild(this.figureEl)
    this.viewportEl.appendChild(this.contentEl)
    this.overlayLayer.append(this.regionBadgesLayer, this.pinsLayer)
    this.viewportEl.appendChild(this.overlayLayer)
    this.root.appendChild(this.viewportEl)
    this.imgEl.addEventListener('load', () => {
      this.renderPins()
      this.renderRegions()
    })

    this.viewportEl.addEventListener('pointerdown', (e) => this.onViewportPointerDown(e))
    window.addEventListener('pointermove', (e) => this.onPointerMove(e))
    window.addEventListener('pointerup', () => this.onPointerUp())
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drawMode) this.cancelDraw()
    })
    this.viewportEl.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
    this.figureEl.addEventListener('click', (e) => this.onFigureClick(e))

    Object.assign(this.toolbar.style, {
      position: 'absolute',
      top: '14px',
      left: '14px',
      display: 'flex',
      gap: '8px',
      zIndex: '5'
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
      zIndex: '5'
    })
    this.root.appendChild(this.palette)

    Object.assign(this.emptyState.style, {
      position: 'absolute',
      inset: '0',
      display: 'none',
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'column',
      gap: '14px',
      color: theme.textMuted,
      fontSize: '13px',
      zIndex: '2'
    })
    this.root.appendChild(this.emptyState)

    this.renderToolbar()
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
      cursor: 'pointer'
    })
    btn.addEventListener('click', onClick)
    return btn
  }

  /** The viewport's default grab/grabbing cursor reads as "drag to pan" — misleading
   *  while add/draw mode is waiting for a placement click instead. Doesn't touch the
   *  cursor mid-drag (see onViewportPointerDown/onPointerUp), only the idle state. */
  private updateCursor(): void {
    this.viewportEl.style.cursor = this.addMode || this.drawMode ? 'crosshair' : 'grab'
  }

  private renderPalette(): void {
    this.palette.innerHTML = ''
    // Only shown while actively placing a pin/region — that's when the color choice
    // actually matters (pick it, then click the image to place). display:none (not just
    // an empty innerHTML) since the container's own padding/border would otherwise still
    // paint a small empty swatch-shaped box.
    if (!(this.assetId && this.can('create-notes')) || (!this.addMode && !this.drawMode)) {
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
    this.updateCursor()
    this.renderPalette()

    if (this.assetId && this.can('create-notes')) {
      const addBtn = this.makeButton(this.addMode ? 'Click image to place…' : '+ Add pin', () => {
        this.addMode = !this.addMode
        if (this.addMode) this.cancelDraw()
        this.renderToolbar()
      }, true)
      if (this.addMode) {
        addBtn.style.background = theme.cyanBright
      }
      this.toolbar.appendChild(addBtn)

      const drawBtn = this.makeButton(
        this.drawMode ? `Click to add point, click first to close (${this.drawPoints.length})` : '+ Draw region',
        () => {
          this.drawMode = !this.drawMode
          this.drawPoints = []
          if (this.drawMode) this.addMode = false
          this.renderToolbar()
          this.renderDrawPreview()
        },
        true
      )
      if (this.drawMode) drawBtn.style.background = theme.cyanBright
      this.toolbar.appendChild(drawBtn)
    }

    // A view control everyone gets (published copies included), so it's not gated on
    // create-notes. Publisher-toggleable — see canvas.json "features".
    if (this.assetId && featureEnabled('reset-zoom')) {
      this.toolbar.appendChild(
        this.makeButton('Reset zoom', () => {
          this.viewport = { x: 0, y: 0, scale: 1 }
          this.applyTransform()
        })
      )
    }
  }

  private cancelDraw(): void {
    if (!this.drawMode && this.drawPoints.length === 0) return
    this.drawMode = false
    this.drawPoints = []
    this.renderToolbar()
    this.renderDrawPreview()
  }

  // -- pins ------------------------------------------------------------------

  private onFigureClick(e: MouseEvent): void {
    if (this.dragMoved) {
      this.dragMoved = false
      return
    }
    if ((e.target as Element).closest('[data-pin]')) return
    if (this.dialogOpen) return

    const rect = this.figureEl.getBoundingClientRect()
    const xFrac = (e.clientX - rect.left) / rect.width
    const yFrac = (e.clientY - rect.top) / rect.height

    if (this.drawMode) {
      this.onDrawClick(xFrac, yFrac, rect)
      return
    }
    if (!this.addMode) return
    this.addMode = false
    this.renderToolbar()
    this.promptCreatePin(xFrac, yFrac)
  }

  // -- regions -----------------------------------------------------------

  private onDrawClick(xFrac: number, yFrac: number, rect: DOMRect): void {
    const first = this.drawPoints[0]
    if (first) {
      const distPx = Math.hypot((xFrac - first.xFrac) * rect.width, (yFrac - first.yFrac) * rect.height)
      if (this.drawPoints.length >= 3 && distPx < 14) {
        const points = this.drawPoints
        this.drawMode = false
        this.drawPoints = []
        this.renderToolbar()
        this.renderDrawPreview()
        this.promptCreateRegion(points)
        return
      }
    }
    this.drawPoints.push({ xFrac, yFrac })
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

  private regionCentroid(points: PinPosition[]): PinPosition {
    const n = points.length
    return {
      xFrac: points.reduce((s, p) => s + p.xFrac, 0) / n,
      yFrac: points.reduce((s, p) => s + p.yFrac, 0) / n
    }
  }

  /** Top-left corner of the region's bounding box — used only for the delete badge, so it
   *  sits out of the way instead of in the middle of the shape where a click meant for the
   *  region itself could land on it by accident. */
  private regionTopLeft(points: PinPosition[]): PinPosition {
    return {
      xFrac: Math.min(...points.map((p) => p.xFrac)),
      yFrac: Math.min(...points.map((p) => p.yFrac))
    }
  }

  private promptCreateRegion(points: PinPosition[]): void {
    this.promptTitle('New region — note title', 'e.g. Kitchen', (title) => void this.createRegion(title, points))
  }

  private promptCreatePin(xFrac: number, yFrac: number): void {
    this.promptTitle('New pin — note title', 'e.g. Left Shoulder', (title) => void this.createPin(title, xFrac, yFrac))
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

  private closeMenu(): void {
    this.menuEl?.remove()
    this.menuEl = null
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

  private async createPin(title: string, xFrac: number, yFrac: number): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = { xFrac, yFrac, color: this.selectedColor }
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

  private setPinColor(id: string, color: string): void {
    const pin = this.pins[id]
    if (!pin) return
    this.pins[id] = { ...pin, color }
    this.scheduleSave()
    this.renderPins()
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

  private setRegionColor(regionId: string, color: string): void {
    const region = this.regions[regionId]
    if (!region) return
    region.color = color
    this.scheduleSave()
    this.renderRegions()
  }

  // -- pan / zoom / drag ------------------------------------------------------

  private onViewportPointerDown(e: PointerEvent): void {
    if ((e.target as Element).closest('[data-pin]')) return
    this.panning = true
    this.panStart = { x: e.clientX - this.viewport.x, y: e.clientY - this.viewport.y }
    this.viewportEl.style.cursor = 'grabbing'
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.draggingId) {
      const rect = this.figureEl.getBoundingClientRect()
      const xFrac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
      const yFrac = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
      this.pins[this.draggingId] = { ...this.pins[this.draggingId], xFrac, yFrac }
      this.dragMoved = true
      this.renderPins()
      return
    }
    if (this.panning) {
      this.viewport.x = e.clientX - this.panStart.x
      this.viewport.y = e.clientY - this.panStart.y
      this.applyTransform()
    }
  }

  private onPointerUp(): void {
    if (this.draggingId && this.dragMoved) this.scheduleSave()
    this.draggingId = null
    this.panning = false
    this.updateCursor()
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault()
    const rect = this.viewportEl.getBoundingClientRect()
    const cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    const before = {
      x: (cursor.x - this.viewport.x) / this.viewport.scale,
      y: (cursor.y - this.viewport.y) / this.viewport.scale
    }
    const delta = e.deltaY > 0 ? 0.9 : 1.1
    this.viewport.scale = Math.min(4, Math.max(0.2, this.viewport.scale * delta))
    this.viewport.x = cursor.x - before.x * this.viewport.scale
    this.viewport.y = cursor.y - before.y * this.viewport.scale
    this.applyTransform()
  }

  private applyTransform(): void {
    this.contentEl.style.transform = `translate(${this.viewport.x}px, ${this.viewport.y}px) scale(${this.viewport.scale})`
    // Pins/region badges/labels live outside this transform (see overlayLayer) so their
    // own size stays constant regardless of zoom — but that means their on-screen
    // position has to be recomputed by hand on every pan/zoom instead of inheriting it.
    this.renderPins()
    this.renderRegions()
  }

  /** Converts a pin/region-point's image-relative fraction to actual viewport pixels,
   *  given the current pan/zoom. Used for anything that must stay a constant on-screen
   *  size (pins, region badges/labels) — see the overlayLayer doc comment. */
  private toScreen(xFrac: number, yFrac: number): { x: number; y: number } {
    const w = this.imgEl.naturalWidth
    const h = this.imgEl.naturalHeight
    return {
      x: this.viewport.x + xFrac * w * this.viewport.scale,
      y: this.viewport.y + yFrac * h * this.viewport.scale
    }
  }

  // -- render ----------------------------------------------------------------

  private render(): void {
    // The toolbar's "+ Add pin"/"+ Draw region" buttons only show once an asset is loaded
    // (see renderToolbar) — if the 'capabilities' bridge event arrived before this load()
    // finished, that earlier renderToolbar() call saw assetId still null and drew nothing.
    // Re-checking here (assetId is now settled) is what actually reveals them.
    this.renderToolbar()

    const hasImage = !!this.assetUrl
    this.viewportEl.style.display = hasImage ? 'block' : 'none'
    this.emptyState.style.display = hasImage ? 'none' : 'flex'

    if (!hasImage) {
      this.emptyState.innerHTML = ''
      const text = document.createElement('div')
      text.textContent = 'No image yet — load one to start pinning notes to it.'
      this.emptyState.appendChild(text)
      return
    }

    if (this.imgEl.src !== this.assetUrl) {
      this.imgEl.src = this.assetUrl!
    }
    this.renderPins()
    this.renderRegions()
  }

  private renderRegions(): void {
    this.regionsLayer.innerHTML = ''
    this.regionBadgesLayer.innerHTML = ''
    const byId = this.notesById()

    for (const [id, region] of Object.entries(this.regions)) {
      const liveNoteIds = region.noteIds.filter((n) => byId.has(n))
      if (liveNoteIds.length === 0 || region.points.length < 3) continue

      const color = region.color ?? DEFAULT_COLOR
      const poly = document.createElementNS(SVG_NS, 'polygon')
      poly.setAttribute('data-region', id)
      poly.setAttribute('points', region.points.map((p) => `${p.xFrac},${p.yFrac}`).join(' '))
      poly.setAttribute('fill', hexToRgba(color, 0.25))
      poly.setAttribute('stroke', color)
      poly.setAttribute('stroke-width', '2')
      poly.setAttribute('vector-effect', 'non-scaling-stroke')
      poly.style.cursor = 'pointer'
      poly.style.pointerEvents = 'auto'
      // A visibly stronger highlight (more opaque fill + thicker outline, same hue) so
      // it's obvious the shape is clickable, not just decoration.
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
        // Read-only (e.g. a published site): no colour / delete menu.
        if (!this.can('canvas-sidecar')) return
        const { clientX, clientY } = e
        this.showMenu(clientX, clientY, [
          {
            label: 'Change color',
            onClick: () =>
              this.showColorMenu(clientX, clientY, this.regions[id]?.color ?? DEFAULT_COLOR, (color) =>
                this.setRegionColor(id, color)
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
      const topLeftFrac = this.regionTopLeft(region.points)
      const topLeft = this.toScreen(topLeftFrac.xFrac, topLeftFrac.yFrac)
      Object.assign(del.style, {
        position: 'absolute',
        left: `${topLeft.x}px`,
        top: `${topLeft.y}px`,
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
      const centroidFrac = this.regionCentroid(region.points)
      const centroid = this.toScreen(centroidFrac.xFrac, centroidFrac.yFrac)
      const titles = liveNoteIds.map((n) => byId.get(n)?.title ?? 'Untitled')
      label.textContent = titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : titles[0]
      Object.assign(label.style, {
        position: 'absolute',
        left: `${centroid.x}px`,
        top: `${centroid.y}px`,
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

  private renderPins(): void {
    this.pinsLayer.innerHTML = ''
    const byId = this.notesById()

    for (const [id, pos] of Object.entries(this.pins)) {
      const note = byId.get(id)
      if (!note) continue

      const color = pos.color ?? DEFAULT_COLOR
      const screen = this.toScreen(pos.xFrac, pos.yFrac)
      const pin = document.createElement('div')
      pin.setAttribute('data-pin', id)
      Object.assign(pin.style, {
        position: 'absolute',
        left: `${screen.x}px`,
        top: `${screen.y}px`,
        transform: 'translate(-50%, -50%)',
        width: '18px',
        height: '18px',
        borderRadius: '50%',
        background: color,
        border: `2px solid ${theme.bgDeep}`,
        boxShadow: `0 0 0 4px ${hexToRgba(color, 0.25)}`,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        pointerEvents: 'auto'
      })

      const tooltip = document.createElement('div')
      tooltip.textContent = note.title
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
        // Read-only (e.g. a published site): a pin can be clicked to open its
        // note, but not dragged to a new spot.
        if (!this.can('canvas-sidecar')) return
        this.dragMoved = false
        this.draggingId = id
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
              this.showColorMenu(clientX, clientY, this.pins[id]?.color ?? DEFAULT_COLOR, (c) => this.setPinColor(id, c))
          }
        ]
        if (this.can('delete-notes')) {
          items.push({ label: 'Delete pin', danger: true, onClick: () => this.deletePin(id) })
        }
        this.showMenu(clientX, clientY, items)
      })

      this.pinsLayer.appendChild(pin)
    }
  }

  // -- go to file -----------------------------------------------------------

  /** Handles the host's `anchor.selected` event (fired after "Go to file" picks a note
   *  this canvas owns): pans/zooms the viewport to center the pin/region, then flashes
   *  it a few times. */
  private focusAnchor(id: string): void {
    const pin = this.pins[id]
    if (pin) {
      this.panTo(pin.xFrac, pin.yFrac)
      this.flashPin(id)
      return
    }
    const region = Object.entries(this.regions).find(([, r]) => r.noteIds.includes(id))
    if (!region) return
    const centroid = this.regionCentroid(region[1].points)
    this.panTo(centroid.xFrac, centroid.yFrac)
    this.flashRegion(region[0])
  }

  private panTo(xFrac: number, yFrac: number): void {
    if (!this.assetUrl || !this.imgEl.naturalWidth) return
    const rect = this.viewportEl.getBoundingClientRect()
    const scale = Math.max(this.viewport.scale, 1.4)
    const figureX = xFrac * this.imgEl.naturalWidth
    const figureY = yFrac * this.imgEl.naturalHeight
    this.viewport.scale = scale
    this.viewport.x = rect.width / 2 - figureX * scale
    this.viewport.y = rect.height / 2 - figureY * scale
    this.applyTransform()
  }

  private flashPin(id: string): void {
    const color = this.pins[id]?.color ?? DEFAULT_COLOR
    pulse(
      3,
      180,
      (on) => {
        const el = this.pinsLayer.querySelector<HTMLDivElement>(`[data-pin="${id}"]`)
        if (el) el.style.boxShadow = on ? `0 0 0 8px ${hexToRgba(color, 0.45)}` : `0 0 0 4px ${hexToRgba(color, 0.25)}`
      },
      () => {
        const el = this.pinsLayer.querySelector<HTMLDivElement>(`[data-pin="${id}"]`)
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

void new ImageAnchorApp().start()
