import * as L from 'leaflet'
import leafletCss from 'leaflet/dist/leaflet.css'
import { callBridge, onBridgeEvent } from '../../_sdk/bridge'
import { theme } from '../../_sdk/theme'
import { pulse } from '../../_sdk/flash'
import { featureEnabled } from '../../_sdk/features'
import type { Capability, NoteRecord } from '../../../shared/types'

interface LatLng {
  lat: number
  lng: number
}

interface Pin extends LatLng {
  /** Missing on pins created before colors existed — falls back to DEFAULT_COLOR. */
  color?: string
}

interface RegionShape {
  points: LatLng[]
  /** A region isn't itself a note — it can hold several (opening one with more than one
   *  live note shows a picker). */
  noteIds: string[]
  color?: string
}

interface Sidecar {
  center: LatLng
  zoom: number
  pins: Record<string, Pin>
  regions: Record<string, RegionShape>
}

interface MenuItem {
  label: string
  danger?: boolean
  onClick: () => void
}

const DEFAULT_CENTER: LatLng = { lat: 20, lng: 0 }
const DEFAULT_ZOOM = 2

/** Fixed palette offered in the color picker — reuses the host's existing status tokens
 *  (cyan/red/green/yellow) plus one extra hue, rather than an open-ended color input, so
 *  every pin/region stays visually consistent with the rest of the app. */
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

function injectLeafletCss(): void {
  const style = document.createElement('style')
  style.textContent = leafletCss
  document.head.appendChild(style)
}

class MapApp {
  private notes: NoteRecord[] = []
  private pins: Record<string, Pin> = {}
  private regions: Record<string, RegionShape> = {}
  private capabilities: Capability[] = []
  private addMode = false
  private drawMode = false
  private drawPoints: LatLng[] = []
  /** Color applied to the next pin/region created — chosen from the palette on the left,
   *  independent of add/draw mode so it can be set before or during either. */
  private selectedColor: string = DEFAULT_COLOR
  private viewInitialized = false
  private dialogOpen = false
  private menuEl: HTMLDivElement | null = null
  private pointerDownPos: { x: number; y: number } | null = null

  private draggingId: string | null = null
  private dragMoved = false

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private palette = document.createElement('div')
  private mapEl = document.createElement('div')
  private overlayLayer = document.createElement('div')
  private pinEls = new Map<string, HTMLDivElement>()
  private regionBadgeEls = new Map<string, HTMLDivElement>()
  /** The badge sits at the region's corner, which for most shapes (a triangle, say) isn't
   *  actually inside the polygon's own fill — moving the cursor from the shape toward the
   *  badge crosses a gap with neither hovered. A short grace period before hiding (reset
   *  whenever either the polygon or the badge itself is entered) bridges that gap instead
   *  of the badge flickering away right as the cursor is en route to it. */
  private regionHideTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private regionLayers = new Map<string, L.Polygon>()
  private regionLabelEls = new Map<string, HTMLDivElement>()
  private drawPreviewLayer: L.Polyline | null = null
  private drawMarkerLayers: L.CircleMarker[] = []

  private map!: L.Map

  async start(): Promise<void> {
    injectLeafletCss()
    this.buildChrome()

    this.map = L.map(this.mapEl, { zoomControl: false, attributionControl: true }).setView(
      [DEFAULT_CENTER.lat, DEFAULT_CENTER.lng],
      DEFAULT_ZOOM
    )
    // On-screen +/- zoom buttons — a publisher-toggleable visitor control (see
    // canvas.json "features"). Scroll/pinch zoom stays regardless.
    if (featureEnabled('zoom-buttons')) {
      L.control.zoom({ position: 'bottomright' }).addTo(this.map)
    }
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(this.map)

    // Our own click-vs-drag distinction (via a plain pointerdown/pointerup + movement
    // check) rather than Leaflet's synthetic 'click' event — Leaflet gates its own click
    // behind a tight drag-tolerance check (just a few pixels of pointer movement between
    // mousedown/mouseup reclassifies the gesture as a pan and swallows the click entirely),
    // which made "click to place a pin" silently do nothing unless the click was
    // pixel-perfectly still. A more forgiving threshold here still correctly ignores a
    // genuine pan (which moves far more than a few pixels).
    this.mapEl.addEventListener('pointerdown', (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY }
    })
    this.mapEl.addEventListener('pointerup', (e) => {
      const start = this.pointerDownPos
      this.pointerDownPos = null
      if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) return
      this.onMapClick(e)
    })
    this.map.on('move zoom', () => {
      this.syncPinScreenPositions()
      this.syncRegionBadgePositions()
    })
    this.map.on('moveend zoomend', () => {
      if (this.viewInitialized) this.scheduleSave()
    })

    onBridgeEvent('capabilities', (payload) => {
      this.capabilities = payload.capabilities
      this.renderToolbar()
    })
    onBridgeEvent('note.changed', () => void this.load())
    onBridgeEvent('anchor.selected', ({ id }) => this.focusAnchor(id))
    await this.load()

    window.addEventListener('resize', () => this.map.invalidateSize())
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drawMode) this.cancelDraw()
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
    // A second load() (e.g. our own explicit call after creating a region, racing the
    // note.changed-triggered one above) can resolve out of order — if a newer load has
    // since started, its result is the one that should win, so drop this stale one rather
    // than let it clobber state with a read that predates the newer load's own flush.
    if (seq !== this.loadSeq) return
    this.notes = notes

    const sidecar = (sidecarResult.data as Sidecar | null) ?? null
    this.pins = sidecar?.pins ?? {}
    this.regions = sidecar?.regions ?? {}

    if (!this.viewInitialized) {
      const center = sidecar?.center ?? DEFAULT_CENTER
      const zoom = sidecar?.zoom ?? DEFAULT_ZOOM
      this.map.setView([center.lat, center.lng], zoom)
      this.viewInitialized = true
    }

    this.renderPins()
    this.renderRegions()
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Sidecar | null = null

  private scheduleSave(): void {
    const center = this.map.getCenter()
    this.pendingSave = {
      center: { lat: center.lat, lng: center.lng },
      zoom: this.map.getZoom(),
      pins: this.pins,
      regions: this.regions
    }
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
    this.root.style.overflow = 'hidden'

    // zIndex: '0' (rather than leaving it 'auto') makes this its own stacking context —
    // otherwise Leaflet's internal panes (markerPane/tooltipPane/popupPane go up to
    // z-index 700) would compare directly against our toolbar (500) and dialogs (20/600)
    // instead of being contained beneath them.
    Object.assign(this.mapEl.style, { position: 'absolute', inset: '0', zIndex: '0' })
    this.root.appendChild(this.mapEl)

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
      display: 'flex',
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

  /** The default Leaflet grab/grabbing cursor reads as "drag the map" — misleading while
   *  add/draw mode is waiting for a placement click instead. Inline style wins over
   *  Leaflet's own CSS-class-driven cursor regardless of its selector specificity. */
  private updateCursor(): void {
    this.mapEl.style.cursor = this.addMode || this.drawMode ? 'crosshair' : ''
  }

  private renderPalette(): void {
    this.palette.innerHTML = ''
    // Only shown while actively placing a pin/region — that's when the color choice
    // actually matters (pick it, then click the map to place). display:none (not just an
    // empty innerHTML) since the container's own padding/border would otherwise still
    // paint a small empty swatch-shaped box.
    if (!this.can('create-notes') || (!this.addMode && !this.drawMode)) {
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
    if (!this.can('create-notes')) return

    const addBtn = this.makeButton(this.addMode ? 'Click map to place…' : '+ Add pin', () => {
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

  private cancelDraw(): void {
    if (!this.drawMode && this.drawPoints.length === 0) return
    this.drawMode = false
    this.drawPoints = []
    this.renderToolbar()
    this.renderDrawPreview()
  }

  // -- pins ------------------------------------------------------------------

  private latLngFromClientPoint(clientX: number, clientY: number): L.LatLng {
    const rect = this.mapEl.getBoundingClientRect()
    return this.map.containerPointToLatLng(L.point(clientX - rect.left, clientY - rect.top))
  }

  private onMapClick(e: { clientX: number; clientY: number }): void {
    if (this.dialogOpen) return
    const latlng = this.latLngFromClientPoint(e.clientX, e.clientY)

    if (this.drawMode) {
      this.onDrawClick(latlng)
      return
    }
    if (!this.addMode) return
    this.addMode = false
    this.renderToolbar()
    this.promptCreatePin(latlng.lat, latlng.lng)
  }

  // -- regions -----------------------------------------------------------

  private onDrawClick(latlng: L.LatLng): void {
    const first = this.drawPoints[0]
    if (first) {
      const a = this.map.latLngToContainerPoint(latlng)
      const b = this.map.latLngToContainerPoint([first.lat, first.lng])
      if (this.drawPoints.length >= 3 && a.distanceTo(b) < 14) {
        const points = this.drawPoints
        this.drawMode = false
        this.drawPoints = []
        this.renderToolbar()
        this.renderDrawPreview()
        this.promptCreateRegion(points)
        return
      }
    }
    this.drawPoints.push({ lat: latlng.lat, lng: latlng.lng })
    this.renderToolbar()
    this.renderDrawPreview()
  }

  private renderDrawPreview(): void {
    if (this.drawPreviewLayer) {
      this.drawPreviewLayer.remove()
      this.drawPreviewLayer = null
    }
    for (const marker of this.drawMarkerLayers) marker.remove()
    this.drawMarkerLayers = []
    if (this.drawPoints.length === 0) return

    this.drawPreviewLayer = L.polyline(
      this.drawPoints.map((p) => [p.lat, p.lng]),
      { color: this.selectedColor, weight: 2 }
    ).addTo(this.map)

    this.drawMarkerLayers = this.drawPoints.map((p, i) =>
      L.circleMarker([p.lat, p.lng], {
        radius: i === 0 ? 6 : 4,
        color: theme.bgDeep,
        weight: 2,
        fillColor: this.selectedColor,
        fillOpacity: 1
      }).addTo(this.map)
    )
  }

  private regionCentroid(points: LatLng[]): LatLng {
    const n = points.length
    return {
      lat: points.reduce((s, p) => s + p.lat, 0) / n,
      lng: points.reduce((s, p) => s + p.lng, 0) / n
    }
  }

  /** Northwest (screen top-left) corner of the region's bounding box — used only for the
   *  delete badge, so it sits out of the way instead of in the middle of the shape where a
   *  click meant for the region itself could land on it by accident. */
  private regionTopLeft(points: LatLng[]): LatLng {
    return {
      lat: Math.max(...points.map((p) => p.lat)),
      lng: Math.min(...points.map((p) => p.lng))
    }
  }

  private promptCreateRegion(points: LatLng[]): void {
    this.promptTitle('New region — note title', 'e.g. Downtown', (title) => void this.createRegion(title, points))
  }

  private promptCreatePin(lat: number, lng: number): void {
    this.promptTitle('New pin — note title', 'e.g. Tokyo Office', (title) => void this.createPin(title, lat, lng))
  }

  /** Shared title-entry dialog for both pins and regions.
   *  A stuck full-screen overlay (never removed, for whatever reason) would silently eat
   *  every click on the map underneath it — the guard plus letting the backdrop itself
   *  dismiss the dialog means there's always a way back to an interactive map. */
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
      zIndex: '600'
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
      zIndex: '600'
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

  private async createPin(title: string, lat: number, lng: number): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = { lat, lng, color: this.selectedColor }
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
    this.pinEls.get(id)?.remove()
    this.pinEls.delete(id)
    this.renderPins()
  }

  private async createRegion(title: string, points: LatLng[]): Promise<void> {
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
    this.regionLayers.get(regionId)?.remove()
    this.regionLayers.delete(regionId)
    this.renderRegions()
  }

  private async openPin(id: string): Promise<void> {
    await callBridge('anchor.click', { id })
  }

  // -- drag ------------------------------------------------------------------

  /** Uses pointer capture (rather than a global window listener) so pointermove/pointerup
   *  keep routing to this pin even if the cursor leaves the map or the iframe entirely
   *  mid-drag — otherwise a drag that ends outside the iframe's own document never sees
   *  its pointerup, leaving map.dragging disabled for the rest of the session. */
  private beginDrag(id: string, pin: HTMLDivElement, e: PointerEvent): void {
    // Read-only (e.g. a published site): pins open their note on click but can't
    // be moved.
    if (!this.can('canvas-sidecar')) return
    pin.setPointerCapture(e.pointerId)
    this.draggingId = id
    this.dragMoved = false
    this.map.dragging.disable()

    const onMove = (ev: PointerEvent): void => {
      const rect = this.mapEl.getBoundingClientRect()
      const point = L.point(ev.clientX - rect.left, ev.clientY - rect.top)
      const latlng = this.map.containerPointToLatLng(point)
      this.pins[id] = { ...this.pins[id], lat: latlng.lat, lng: latlng.lng }
      this.dragMoved = true
      pin.style.left = `${point.x}px`
      pin.style.top = `${point.y}px`
    }
    const onUp = (): void => {
      pin.removeEventListener('pointermove', onMove)
      pin.removeEventListener('pointerup', onUp)
      pin.removeEventListener('pointercancel', onUp)
      if (this.dragMoved) this.scheduleSave()
      this.draggingId = null
      this.map.dragging.enable()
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
      const note = byId.get(id)!
      if (!this.pinEls.has(id)) {
        this.pinEls.set(id, this.buildPinEl(id))
      }
      const tooltip = this.pinEls.get(id)!.querySelector<HTMLDivElement>('[data-tooltip]')
      if (tooltip) tooltip.textContent = note.title
    }

    this.syncPinScreenPositions()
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

  private syncPinScreenPositions(): void {
    for (const [id, pos] of Object.entries(this.pins)) {
      const el = this.pinEls.get(id)
      if (!el) continue
      const point = this.map.latLngToContainerPoint([pos.lat, pos.lng])
      el.style.left = `${point.x}px`
      el.style.top = `${point.y}px`
    }
  }

  // -- region rendering ----------------------------------------------------

  private renderRegions(): void {
    const byId = this.notesById()
    const liveNoteIdsFor = new Map<string, string[]>()
    for (const [id, region] of Object.entries(this.regions)) {
      if (region.points.length < 3) continue
      const live = region.noteIds.filter((n) => byId.has(n))
      if (live.length > 0) liveNoteIdsFor.set(id, live)
    }

    for (const [id, layer] of this.regionLayers) {
      if (!liveNoteIdsFor.has(id)) {
        layer.remove()
        this.regionLayers.delete(id)
      }
    }
    for (const [id, el] of this.regionBadgeEls) {
      if (!liveNoteIdsFor.has(id)) {
        el.remove()
        this.regionBadgeEls.delete(id)
        const timer = this.regionHideTimers.get(id)
        if (timer) {
          clearTimeout(timer)
          this.regionHideTimers.delete(id)
        }
      }
    }
    for (const [id, el] of this.regionLabelEls) {
      if (!liveNoteIdsFor.has(id)) {
        el.remove()
        this.regionLabelEls.delete(id)
      }
    }

    for (const [id, liveNoteIds] of liveNoteIdsFor) {
      const region = this.regions[id]

      if (!this.regionLayers.has(id)) {
        const color = region.color ?? DEFAULT_COLOR
        const layer = L.polygon(
          region.points.map((p) => [p.lat, p.lng]),
          { color, weight: 2, fillColor: color, fillOpacity: 0.22 }
        ).addTo(this.map)
        // A visibly stronger highlight (more opaque fill + thicker outline, same hue) so
        // it's obvious the shape is clickable, not just decoration. Also reveals the
        // delete badge — it starts invisible (opacity 0) and, since it now sits at the
        // region's corner rather than its center, hovering the shape itself is the only
        // reliable way a user would ever discover it's there.
        layer.on('mouseover', () => {
          layer.setStyle({ fillOpacity: 0.45, weight: 3 })
          this.showRegionBadge(id)
        })
        layer.on('mouseout', () => {
          layer.setStyle({ fillOpacity: 0.22, weight: 2 })
          this.scheduleHideRegionBadge(id)
        })
        layer.on('click', () => this.openRegion(id, this.regions[id].noteIds.filter((n) => this.notesById().has(n))))
        layer.on('contextmenu', (e) => {
          L.DomEvent.preventDefault(e.originalEvent)
          L.DomEvent.stopPropagation(e.originalEvent)
          if (!this.can('canvas-sidecar')) return
          const live = this.regions[id].noteIds.filter((n) => this.notesById().has(n))
          const { clientX, clientY } = e.originalEvent
          this.showMenu(clientX, clientY, [
            {
              label: 'Change color',
              onClick: () =>
                this.showColorMenu(clientX, clientY, this.regions[id]?.color ?? DEFAULT_COLOR, (color) =>
                  this.setRegionColor(id, color)
                )
            },
            {
              label: live.length > 1 ? `Delete ${live.length} associated notes` : 'Delete associated note',
              danger: true,
              onClick: () => void this.deleteRegionNotes(id)
            }
          ])
        })
        this.regionLayers.set(id, layer)
      }

      if (!this.regionBadgeEls.has(id)) {
        this.regionBadgeEls.set(id, this.buildRegionBadgeEl(id))
      }
      const badge = this.regionBadgeEls.get(id)!
      badge.title = liveNoteIds.length > 1 ? `Delete ${liveNoteIds.length} notes` : 'Delete note'

      if (!this.regionLabelEls.has(id)) {
        this.regionLabelEls.set(id, this.buildRegionLabelEl())
      }
      const titles = liveNoteIds.map((n) => byId.get(n)?.title ?? 'Untitled')
      this.regionLabelEls.get(id)!.textContent = titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : titles[0]
    }

    this.syncRegionBadgePositions()
  }

  private buildRegionLabelEl(): HTMLDivElement {
    const label = document.createElement('div')
    Object.assign(label.style, {
      position: 'absolute',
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
    this.overlayLayer.appendChild(label)
    return label
  }

  private buildRegionBadgeEl(id: string): HTMLDivElement {
    const del = document.createElement('div')
    Object.assign(del.style, {
      position: 'absolute',
      width: '18px',
      height: '18px',
      marginLeft: '-9px',
      marginTop: '-9px',
      borderRadius: '50%',
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      color: theme.danger,
      fontSize: '13px',
      lineHeight: '16px',
      textAlign: 'center',
      opacity: '0',
      cursor: 'pointer',
      pointerEvents: this.can('delete-notes') ? 'auto' : 'none',
      transition: 'opacity 120ms'
    })
    del.textContent = this.can('delete-notes') ? '×' : ''
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.deleteRegionNotes(id)
    })
    del.addEventListener('pointerenter', () => this.showRegionBadge(id))
    del.addEventListener('pointerleave', () => this.scheduleHideRegionBadge(id))
    this.overlayLayer.appendChild(del)
    return del
  }

  private showRegionBadge(id: string): void {
    const timer = this.regionHideTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      this.regionHideTimers.delete(id)
    }
    const badge = this.regionBadgeEls.get(id)
    if (badge) badge.style.opacity = '1'
  }

  private scheduleHideRegionBadge(id: string): void {
    const existing = this.regionHideTimers.get(id)
    if (existing) clearTimeout(existing)
    this.regionHideTimers.set(
      id,
      setTimeout(() => {
        this.regionHideTimers.delete(id)
        const badge = this.regionBadgeEls.get(id)
        if (badge) badge.style.opacity = '0'
      }, 250)
    )
  }

  /** A region with one note opens it directly; with several, shows a small picker. */
  private openRegion(regionId: string, liveNoteIds: string[]): void {
    if (liveNoteIds.length === 1) {
      void this.openPin(liveNoteIds[0])
      return
    }
    const byId = this.notesById()
    const badge = this.regionBadgeEls.get(regionId)
    const rect = badge?.getBoundingClientRect()
    const rootRect = this.root.getBoundingClientRect()
    const x = rect ? rect.left : rootRect.left + rootRect.width / 2
    const y = rect ? rect.top : rootRect.top + rootRect.height / 2
    this.showMenu(
      x,
      y,
      liveNoteIds.map((id) => ({
        label: byId.get(id)?.title ?? 'Untitled',
        onClick: () => void this.openPin(id)
      }))
    )
  }

  private syncRegionBadgePositions(): void {
    for (const [id, region] of Object.entries(this.regions)) {
      const el = this.regionBadgeEls.get(id)
      if (el) {
        const topLeft = this.regionTopLeft(region.points)
        const point = this.map.latLngToContainerPoint([topLeft.lat, topLeft.lng])
        el.style.left = `${point.x}px`
        el.style.top = `${point.y}px`
      }
      const label = this.regionLabelEls.get(id)
      if (label) {
        const centroid = this.regionCentroid(region.points)
        const point = this.map.latLngToContainerPoint([centroid.lat, centroid.lng])
        label.style.left = `${point.x}px`
        label.style.top = `${point.y}px`
      }
    }
  }

  // -- go to file -----------------------------------------------------------

  /** Handles the host's `anchor.selected` event (fired after "Go to file" picks a note
   *  this canvas owns): flies the map to the pin/region, then flashes it a few times. */
  private focusAnchor(id: string): void {
    const pin = this.pins[id]
    if (pin) {
      this.map.flyTo([pin.lat, pin.lng], Math.max(this.map.getZoom(), 6))
      this.flashPin(id)
      return
    }
    const region = Object.entries(this.regions).find(([, r]) => r.noteIds.includes(id))
    if (!region) return
    const centroid = this.regionCentroid(region[1].points)
    this.map.flyTo([centroid.lat, centroid.lng], Math.max(this.map.getZoom(), 6))
    this.flashRegion(region[0])
  }

  private flashPin(id: string): void {
    const el = this.pinEls.get(id)
    if (!el) return
    const color = this.pins[id]?.color ?? DEFAULT_COLOR
    pulse(
      3,
      180,
      (on) => {
        el.style.boxShadow = on ? `0 0 0 8px ${hexToRgba(color, 0.45)}` : `0 0 0 4px ${hexToRgba(color, 0.25)}`
      },
      () => {
        el.style.boxShadow = `0 0 0 4px ${hexToRgba(color, 0.25)}`
      }
    )
  }

  private flashRegion(id: string): void {
    const layer = this.regionLayers.get(id)
    if (!layer) return
    pulse(
      3,
      180,
      (on) => {
        layer.setStyle(on ? { fillOpacity: 0.5, weight: 3 } : { fillOpacity: 0.22, weight: 2 })
      },
      () => {
        layer.setStyle({ fillOpacity: 0.22, weight: 2 })
      }
    )
  }
}

void new MapApp().start()
