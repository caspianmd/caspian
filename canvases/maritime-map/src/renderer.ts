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

/** A pin here is attached to a vessel by MMSI, not to a fixed point — its on-screen
 *  position always comes from that vessel's latest known snapshot (live if the vessel is
 *  currently streaming, otherwise the last one we saved), so it visibly follows the ship
 *  as it moves instead of staying where it was first placed. */
interface VesselPin {
  mmsi: string
  /** Missing on nothing today, but kept optional for the same forward-compat reason the
   *  other map canvas does — a color-less pin should still render, just with the default. */
  color?: string
}

/** A vessel's last known position/heading — for a pinned vessel this is persisted to the
 *  sidecar (so the pin has somewhere to sit the moment the canvas reopens, before any
 *  fresh AIS message arrives); for every other vessel currently on screen it only ever
 *  lives in memory, since persisting the whole world's live traffic to a plain-text vault
 *  file would grow without bound for no benefit. */
interface VesselSnapshot {
  lat: number
  lng: number
  /** Course over ground, degrees. */
  cog?: number
  /** Speed over ground, knots. */
  sog?: number
  /** True heading, degrees — AIS reports 511 for "not available", already filtered out. */
  heading?: number
  name?: string
  /** epoch ms of the last message that updated this snapshot. */
  updatedAt: number
}

interface Sidecar {
  apiKey?: string
  center: LatLng
  zoom: number
  pins: Record<string, VesselPin>
  /** Last known snapshot per pinned vessel's MMSI — see VesselSnapshot's own comment for
   *  why unpinned vessels never end up in here. */
  vessels: Record<string, VesselSnapshot>
}

interface MenuItem {
  label: string
  danger?: boolean
  onClick: () => void
}

type WsStatus = 'idle' | 'connecting' | 'live' | 'error'

const DEFAULT_CENTER: LatLng = { lat: 20, lng: 0 }
const DEFAULT_ZOOM = 3
const AIS_STREAM_URL = 'wss://stream.aisstream.io/v0/stream'
/** A vessel we haven't heard from in this long is dropped from memory and its dot
 *  removed — otherwise ships that sailed out of range or went quiet would accumulate in
 *  `liveVessels` forever over a long-running session. Pinned vessels are exempt: their
 *  last snapshot is exactly what we want to keep showing until they're heard from again. */
const VESSEL_STALE_MS = 20 * 60 * 1000
const PRUNE_INTERVAL_MS = 60 * 1000
/** How often a pinned vessel's snapshot gets flushed to the sidecar while live updates
 *  are streaming in — not on every single message, or a busy shipping lane would mean a
 *  disk write several times a second. */
const PIN_SNAPSHOT_SAVE_MS = 15 * 1000

/** Same fixed palette as the other map canvas, for the same reason: every pin stays
 *  visually consistent with the rest of the app instead of an open-ended color picker. */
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

function injectLeafletCss(): void {
  const style = document.createElement('style')
  style.textContent = leafletCss
  document.head.appendChild(style)
}

/** First finite number among the candidates, or undefined — AIS Stream isn't consistent
 *  about which of a few keys/casings carries a given field. */
function numberOr(...candidates: unknown[]): number | undefined {
  for (const c of candidates) if (typeof c === 'number' && Number.isFinite(c)) return c
  return undefined
}

/** Parses the one AIS Stream message shape this canvas subscribes to. Returns null for
 *  anything malformed rather than throwing — a single bad frame from the stream shouldn't
 *  take the whole connection down. */
function parsePositionReport(raw: unknown): { mmsi: string; snapshot: VesselSnapshot } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const msg = raw as Record<string, unknown>
  const meta = msg.MetaData as Record<string, unknown> | undefined
  const message = msg.Message as Record<string, unknown> | undefined
  const report = message?.PositionReport as Record<string, unknown> | undefined
  if (!meta || !report) return null

  const mmsiRaw = meta.MMSI ?? meta.MMSI_String ?? report.UserID
  // Position comes off the decoded PositionReport itself — that's where AIS's canonical
  // `Latitude`/`Longitude` always live. MetaData carries a copy too, but AIS Stream spells
  // those keys lowercase (`latitude`/`longitude`), so reading only `meta.Latitude` misses
  // every message. Fall back through both spellings for resilience to either shape.
  const lat = numberOr(report.Latitude, meta.Latitude, meta.latitude)
  const lng = numberOr(report.Longitude, meta.Longitude, meta.longitude)
  if (lat === undefined || lng === undefined) return null
  if (typeof mmsiRaw !== 'number' && typeof mmsiRaw !== 'string') return null
  const mmsi = String(mmsiRaw)

  const cog = typeof report.Cog === 'number' ? report.Cog : undefined
  const sog = typeof report.Sog === 'number' ? report.Sog : undefined
  // 511 is AIS's own "heading not available" sentinel, not a real bearing.
  const heading = typeof report.TrueHeading === 'number' && report.TrueHeading < 360 ? report.TrueHeading : undefined
  const name = typeof meta.ShipName === 'string' ? meta.ShipName.trim() || undefined : undefined

  return { mmsi, snapshot: { lat, lng, cog, sog, heading, name, updatedAt: Date.now() } }
}

class MaritimeMapApp {
  private notes: NoteRecord[] = []
  private pins: Record<string, VesselPin> = {}
  /** Kept in sync with `pins` by refreshPinnedMmsi() — see its own comment. */
  private pinnedMmsi = new Set<string>()
  private capabilities: Capability[] = []
  private apiKey = ''
  private addMode = false
  private selectedColor: string = DEFAULT_COLOR
  private viewInitialized = false
  private dialogOpen = false
  private menuEl: HTMLDivElement | null = null
  private pointerDownPos: { x: number; y: number } | null = null

  /** Every vessel this session has seen a position for, keyed by MMSI. Pinned vessels'
   *  entries are also what gets persisted (see VesselSnapshot). */
  private liveVessels = new Map<string, VesselSnapshot>()

  private ws: WebSocket | null = null
  private wsStatus: WsStatus = 'idle'
  private wsGotConfirmation = false
  private intentionalClose = false
  private reconnectAttempts = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private statusEl = document.createElement('div')
  private palette = document.createElement('div')
  private mapEl = document.createElement('div')
  private overlayLayer = document.createElement('div')
  private pinEls = new Map<string, HTMLDivElement>()
  private vesselDotEls = new Map<string, HTMLDivElement>()

  private map!: L.Map

  async start(): Promise<void> {
    injectLeafletCss()
    this.buildChrome()

    this.map = L.map(this.mapEl, { zoomControl: false, attributionControl: true }).setView(
      [DEFAULT_CENTER.lat, DEFAULT_CENTER.lng],
      DEFAULT_ZOOM
    )
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(this.map)

    // Same click-vs-drag distinction as the other map canvas — see its own comment for
    // why this doesn't just use Leaflet's built-in click event.
    this.mapEl.addEventListener('pointerdown', (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY }
    })
    this.mapEl.addEventListener('pointerup', (e) => {
      const start = this.pointerDownPos
      this.pointerDownPos = null
      if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) return
      this.onMapClick()
    })
    this.map.on('move zoom', () => this.syncPinScreenPositions())
    this.map.on('moveend zoomend', () => {
      this.renderVesselDots()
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
    window.addEventListener('beforeunload', () => {
      this.intentionalClose = true
      this.ws?.close()
    })
    setInterval(() => this.pruneStaleVessels(), PRUNE_INTERVAL_MS)
    setInterval(() => this.savePinnedSnapshotsIfDue(), PIN_SNAPSHOT_SAVE_MS)

    if (this.apiKey) {
      this.connect()
    } else {
      this.renderStatus()
      void this.promptApiKey(true)
    }
  }

  private can(cap: Capability): boolean {
    return this.capabilities.includes(cap)
  }

  // -- data --------------------------------------------------------------

  private loadSeq = 0

  private async load(): Promise<void> {
    const seq = ++this.loadSeq
    await this.flushSave()
    const [{ notes }, sidecarResult] = await Promise.all([
      callBridge('note.list', {}),
      callBridge('sidecar.read', {})
    ])
    if (seq !== this.loadSeq) return
    this.notes = notes

    const sidecar = (sidecarResult.data as Sidecar | null) ?? null
    this.pins = sidecar?.pins ?? {}
    this.refreshPinnedMmsi()
    this.apiKey = sidecar?.apiKey ?? ''

    // Seed liveVessels from the persisted cache so a pinned vessel has somewhere to render
    // immediately, before (or between) live updates.
    for (const [mmsi, snapshot] of Object.entries(sidecar?.vessels ?? {})) {
      if (!this.liveVessels.has(mmsi)) this.liveVessels.set(mmsi, snapshot)
    }

    if (!this.viewInitialized) {
      const center = sidecar?.center ?? DEFAULT_CENTER
      const zoom = sidecar?.zoom ?? DEFAULT_ZOOM
      this.map.setView([center.lat, center.lng], zoom)
      this.viewInitialized = true
    }

    this.renderPins()
    this.renderVesselDots()
  }

  /** Recomputed only when `this.pins` actually changes (load/create/delete), rather than
   *  on every incoming AIS message — with a world-wide bounding box the stream can carry
   *  many messages per second, and rebuilding this set on each one would be wasted work
   *  for what's usually a handful of pins. */
  private refreshPinnedMmsi(): void {
    this.pinnedMmsi = new Set(Object.values(this.pins).map((p) => p.mmsi))
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Sidecar | null = null

  private scheduleSave(): void {
    const center = this.map.getCenter()
    const vessels: Record<string, VesselSnapshot> = {}
    for (const mmsi of this.pinnedMmsi) {
      const snapshot = this.liveVessels.get(mmsi)
      if (snapshot) vessels[mmsi] = snapshot
    }
    this.pendingSave = {
      apiKey: this.apiKey,
      center: { lat: center.lat, lng: center.lng },
      zoom: this.map.getZoom(),
      pins: this.pins,
      vessels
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

  private lastPinnedSnapshotSave = 0

  /** Called on a timer rather than on every incoming position report — a pinned vessel in
   *  a busy strait can update several times a second, and this canvas only needs its
   *  *last known* position to survive a reopen, not a full history. */
  private savePinnedSnapshotsIfDue(): void {
    if (this.pinnedMmsi.size === 0) return
    if (Date.now() - this.lastPinnedSnapshotSave < PIN_SNAPSHOT_SAVE_MS) return
    this.lastPinnedSnapshotSave = Date.now()
    this.scheduleSave()
  }

  private notesById(): Map<string, NoteRecord> {
    return new Map(this.notes.map((n) => [n.id, n]))
  }

  // -- AIS Stream connection -----------------------------------------------

  private connect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (!this.apiKey) return
    this.intentionalClose = false
    this.wsGotConfirmation = false
    this.wsStatus = 'connecting'
    this.renderStatus()

    let ws: WebSocket
    try {
      ws = new WebSocket(AIS_STREAM_URL)
    } catch {
      this.wsStatus = 'error'
      this.renderStatus()
      return
    }
    this.ws = ws
    // AIS Stream delivers each frame as a binary blob, not a text frame — take it as an
    // ArrayBuffer so the message handler can decode it synchronously (a Blob would force
    // an async read and reorder frames).
    ws.binaryType = 'arraybuffer'

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          APIKey: this.apiKey,
          BoundingBoxes: [
            [
              [-90, -180],
              [90, 180]
            ]
          ],
          FilterMessageTypes: ['PositionReport']
        })
      )
    })

    ws.addEventListener('message', (ev) => {
      let msg: unknown
      try {
        const text =
          typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
        msg = JSON.parse(text)
      } catch {
        return
      }
      const messageType = (msg as Record<string, unknown>)?.MessageType
      if (messageType === 'SubscriptionConfirmation') {
        this.wsGotConfirmation = true
        this.reconnectAttempts = 0
        this.wsStatus = 'live'
        this.renderStatus()
        return
      }
      if (messageType === 'PositionReport') {
        const parsed = parsePositionReport(msg)
        if (parsed) this.handlePositionReport(parsed.mmsi, parsed.snapshot)
      }
    })

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.intentionalClose) return
      if (!this.wsGotConfirmation) {
        this.wsStatus = 'error'
        this.renderStatus()
        this.showBanner('Could not connect to AIS Stream — check your API key.', true)
        return
      }
      this.wsStatus = 'error'
      this.renderStatus()
      this.scheduleReconnect()
    })
  }

  private disconnect(): void {
    this.intentionalClose = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.ws?.close()
    this.ws = null
    this.wsStatus = 'idle'
    this.renderStatus()
  }

  /** Exponential backoff with jitter, as AIS Stream's own docs recommend for a dropped
   *  connection — capped so a long outage still retries every ~30s rather than less and
   *  less often forever. */
  private scheduleReconnect(): void {
    this.reconnectAttempts++
    const base = Math.min(30000, 1000 * 2 ** this.reconnectAttempts)
    const jitter = Math.random() * 1000
    this.reconnectTimer = setTimeout(() => this.connect(), base + jitter)
  }

  private handlePositionReport(mmsi: string, snapshot: VesselSnapshot): void {
    this.liveVessels.set(mmsi, snapshot)

    if (this.pinnedMmsi.has(mmsi)) {
      this.syncPinScreenPositions()
    } else {
      this.updateVesselDot(mmsi, snapshot)
    }
  }

  private pruneStaleVessels(): void {
    const pinned = this.pinnedMmsi
    const now = Date.now()
    for (const [mmsi, snapshot] of this.liveVessels) {
      if (pinned.has(mmsi)) continue
      if (now - snapshot.updatedAt > VESSEL_STALE_MS) {
        this.liveVessels.delete(mmsi)
        this.vesselDotEls.get(mmsi)?.remove()
        this.vesselDotEls.delete(mmsi)
      }
    }
  }

  // -- chrome --------------------------------------------------------------

  private buildChrome(): void {
    this.root.style.position = 'relative'
    this.root.style.width = '100%'
    this.root.style.height = '100%'
    this.root.style.fontFamily = theme.fontSans
    this.root.style.overflow = 'hidden'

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
      alignItems: 'center',
      gap: '8px',
      zIndex: '500'
    })
    this.root.appendChild(this.toolbar)

    Object.assign(this.statusEl.style, {
      font: '500 11px ' + theme.fontSans,
      padding: '5px 10px',
      borderRadius: '999px',
      border: `1px solid ${theme.border}`,
      background: theme.bgElevated,
      color: theme.textMuted,
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      whiteSpace: 'nowrap'
    })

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
    this.renderStatus()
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

  private updateCursor(): void {
    this.mapEl.style.cursor = this.addMode ? 'crosshair' : ''
  }

  private renderPalette(): void {
    this.palette.innerHTML = ''
    if (!this.can('create-notes') || !this.addMode) {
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

  private renderStatus(): void {
    this.statusEl.innerHTML = ''
    const dot = document.createElement('span')
    const colorFor: Record<WsStatus, string> = {
      idle: theme.textFaint,
      connecting: theme.warning,
      live: theme.success,
      error: theme.danger
    }
    Object.assign(dot.style, {
      width: '7px',
      height: '7px',
      borderRadius: '50%',
      background: colorFor[this.wsStatus],
      flex: '0 0 auto'
    })
    const label: Record<WsStatus, string> = {
      idle: 'No API key',
      connecting: 'Connecting…',
      live: 'Live',
      error: 'Disconnected — click to retry'
    }
    const text = document.createElement('span')
    text.textContent = label[this.wsStatus]
    this.statusEl.style.cursor = this.wsStatus === 'error' || this.wsStatus === 'idle' ? 'pointer' : 'default'
    this.statusEl.onclick =
      this.wsStatus === 'error' ? () => this.connect() : this.wsStatus === 'idle' ? () => void this.promptApiKey(false) : null
    this.statusEl.append(dot, text)
  }

  private renderToolbar(): void {
    this.toolbar.innerHTML = ''
    this.updateCursor()
    this.renderPalette()
    // The live-connection status pill is a publisher-toggleable feature (canvas.json).
    if (featureEnabled('status-indicator')) this.toolbar.appendChild(this.statusEl)

    const keyBtn = this.makeButton('API key', () => void this.promptApiKey(false))
    this.toolbar.appendChild(keyBtn)

    if (!this.can('create-notes')) return

    const addBtn = this.makeButton(
      this.addMode ? 'Click a vessel to pin…' : '+ Pin vessel',
      () => {
        this.addMode = !this.addMode
        this.renderToolbar()
      },
      true
    )
    if (this.addMode) addBtn.style.background = theme.cyanBright
    this.toolbar.appendChild(addBtn)
  }

  // -- dialogs -------------------------------------------------------------

  /** Same "backdrop-dismiss, Escape-to-cancel" shell used for every modal in this canvas. */
  private openDialog(width: number, build: (panel: HTMLDivElement, close: () => void) => void): void {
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
      width: `${width}px`,
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)'
    })

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    const close = (): void => {
      overlay.remove()
      this.dialogOpen = false
      window.removeEventListener('keydown', onKey)
    }
    window.addEventListener('keydown', onKey)
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close()
    })

    build(panel, close)
    overlay.appendChild(panel)
    this.root.appendChild(overlay)
  }

  private promptTitle(label: string, placeholder: string, onConfirm: (title: string) => void): void {
    this.openDialog(280, (panel, close) => {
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
      row.append(cancel, confirm)
      panel.append(labelEl, input, row)
      input.focus()
    })
  }

  private promptConfirm(title: string, body: string, confirmLabel: string, onConfirm: () => void): void {
    this.openDialog(300, (panel, close) => {
      const titleEl = document.createElement('div')
      titleEl.textContent = title
      titleEl.style.cssText = `font-size:14px;font-weight:600;color:${theme.text};margin-bottom:8px;`
      const bodyEl = document.createElement('div')
      bodyEl.textContent = body
      bodyEl.style.cssText = `font-size:12px;color:${theme.textMuted};margin-bottom:16px;line-height:1.5;`
      const row = document.createElement('div')
      row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;'
      const cancel = this.makeButton('Cancel', close)
      const confirmBtn = this.makeButton(confirmLabel, () => {
        close()
        onConfirm()
      })
      Object.assign(confirmBtn.style, { background: theme.danger, borderColor: theme.danger, color: '#2b0a0a' })
      row.append(cancel, confirmBtn)
      panel.append(titleEl, bodyEl, row)
      confirmBtn.focus()
    })
  }

  /** Shown automatically the first time this canvas is opened with no key yet
   *  (`isFirstRun`), and any time afterward from the toolbar's "API key" button. Uses the
   *  host's own `host.prompt` bridge call rather than this canvas's own dialog shell
   *  (`openDialog`, used everywhere else in this file) — a value like an API key deserves
   *  a dialog the user can trust wasn't drawn by this canvas's own code, and the host
   *  labels it with this canvas's name so that's never ambiguous. See HostPromptParams. */
  private async promptApiKey(isFirstRun: boolean): Promise<void> {
    const { value } = await callBridge('host.prompt', {
      title: isFirstRun ? 'Connect to AIS Stream' : 'AIS Stream API key',
      body: this.apiKey
        ? 'Paste a new key to replace the one currently in use.'
        : 'Get a free API key at aisstream.io, then paste it below to start tracking live vessels.',
      placeholder: this.apiKey ? '•••••••••• (key set)' : 'API key',
      secret: true,
      confirmLabel: 'Connect'
    })
    if (!value) return
    this.apiKey = value
    this.scheduleSave()
    this.connect()
  }

  private closeMenu(): void {
    this.menuEl?.remove()
    this.menuEl = null
  }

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
    setTimeout(() => {
      const onPointerDown = (e: PointerEvent): void => {
        if (!menu.contains(e.target as Node)) this.closeMenu()
      }
      window.addEventListener('pointerdown', onPointerDown, { once: true })
    }, 0)
  }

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

  private showBanner(message: string, isError = false): void {
    const banner = document.createElement('div')
    banner.textContent = message
    Object.assign(banner.style, {
      position: 'absolute',
      bottom: '14px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: theme.bgSurface,
      border: `1px solid ${isError ? theme.danger : theme.border}`,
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

  // -- map interaction -------------------------------------------------------

  private onMapClick(): void {
    if (this.dialogOpen || !this.addMode) return
    // Clicking a vessel dot is handled by the dot's own listener (which stops
    // propagation), so a click that reaches here was on open water.
    this.showBanner('Click a vessel to pin a note to it.')
  }

  private promptCreatePin(mmsi: string): void {
    const name = this.liveVessels.get(mmsi)?.name
    this.promptTitle(
      'New pin — note title',
      name ? `e.g. ${name}` : 'e.g. Watching this vessel',
      (title) => void this.createPin(title, mmsi)
    )
  }

  private async createPin(title: string, mmsi: string): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = { mmsi, color: this.selectedColor }
      this.vesselDotEls.get(mmsi)?.remove()
      this.vesselDotEls.delete(mmsi)
      this.scheduleSave()
      await this.load()
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : 'Could not create the pin.', true)
    }
  }

  private deletePin(id: string): void {
    if (!this.can('delete-notes')) return
    this.promptConfirm(
      'Delete this pin?',
      'This will permanently delete the note pinned to this vessel. This action cannot be undone.',
      'Delete',
      () => void this.doDeletePin(id)
    )
  }

  private async doDeletePin(id: string): Promise<void> {
    const mmsi = this.pins[id]?.mmsi
    try {
      await callBridge('anchor.delete', { id })
      delete this.pins[id]
      this.refreshPinnedMmsi()
      this.scheduleSave()
      this.renderPins()
      if (mmsi) this.renderVesselDots()
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : 'Could not delete the pin.', true)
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

  private async openPin(id: string): Promise<void> {
    await callBridge('anchor.click', { id })
  }

  // -- pin rendering (position always derived from the live/cached vessel) ---

  private snapshotFor(mmsi: string): VesselSnapshot | undefined {
    return this.liveVessels.get(mmsi)
  }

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
      if (tooltip) {
        const vesselName = this.snapshotFor(this.pins[id].mmsi)?.name
        tooltip.textContent = vesselName ? `${note.title} — ${vesselName}` : note.title
      }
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
        this.deletePin(id)
      })
      pin.appendChild(del)
      pin.addEventListener('pointerenter', () => (del.style.opacity = '1'))
      pin.addEventListener('pointerleave', () => (del.style.opacity = '0'))
    }

    // No drag handle — this pin's position is dictated by the vessel it's attached to,
    // never by the user, so there's nothing to drag it to.
    pin.addEventListener('pointerdown', (e) => e.stopPropagation())
    pin.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.openPin(id)
    })
    pin.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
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
    for (const [id, pin] of Object.entries(this.pins)) {
      const el = this.pinEls.get(id)
      if (!el) continue
      const snapshot = this.snapshotFor(pin.mmsi)
      if (!snapshot) continue
      const point = this.map.latLngToContainerPoint([snapshot.lat, snapshot.lng])
      el.style.left = `${point.x}px`
      el.style.top = `${point.y}px`
    }
  }

  // -- unpinned vessel dots (live traffic, viewport-bounded) ------------------

  /** Only vessels currently inside the visible map area get a dot — the stream itself can
   *  carry thousands of position reports worldwide, and rendering a DOM node for every one
   *  ever seen would make the canvas unusably heavy. Pinned vessels always render via
   *  buildPinEl instead, regardless of whether they're on screen right now. */
  private renderVesselDots(): void {
    const bounds = this.map.getBounds()
    const pinned = this.pinnedMmsi

    for (const [mmsi, el] of this.vesselDotEls) {
      const snapshot = this.liveVessels.get(mmsi)
      if (!snapshot || pinned.has(mmsi) || !bounds.contains([snapshot.lat, snapshot.lng])) {
        el.remove()
        this.vesselDotEls.delete(mmsi)
      }
    }
    for (const [mmsi, snapshot] of this.liveVessels) {
      if (pinned.has(mmsi)) continue
      if (!bounds.contains([snapshot.lat, snapshot.lng])) continue
      this.updateVesselDot(mmsi, snapshot)
    }
  }

  private updateVesselDot(mmsi: string, snapshot: VesselSnapshot): void {
    if (this.pinnedMmsi.has(mmsi)) return
    if (!this.map.getBounds().contains([snapshot.lat, snapshot.lng])) {
      this.vesselDotEls.get(mmsi)?.remove()
      this.vesselDotEls.delete(mmsi)
      return
    }
    if (!this.vesselDotEls.has(mmsi)) {
      this.vesselDotEls.set(mmsi, this.buildVesselDotEl(mmsi))
    }
    const el = this.vesselDotEls.get(mmsi)!
    const point = this.map.latLngToContainerPoint([snapshot.lat, snapshot.lng])
    el.style.left = `${point.x}px`
    el.style.top = `${point.y}px`
    const heading = snapshot.heading ?? snapshot.cog
    const arrow = el.querySelector<HTMLDivElement>('[data-arrow]')
    if (arrow) arrow.style.transform = `translate(-50%, -50%) rotate(${heading ?? 0}deg)`
    const tooltip = el.querySelector<HTMLDivElement>('[data-tooltip]')
    if (tooltip) {
      const parts = [snapshot.name ?? 'Unknown vessel', `MMSI ${mmsi}`]
      if (typeof snapshot.sog === 'number') parts.push(`${snapshot.sog.toFixed(1)} kn`)
      tooltip.textContent = parts.join(' · ')
    }
  }

  /** A small triangle (so heading is visible at a glance) rather than a plain dot — kept
   *  visually muted so pinned vessels (full-size colored pins) still stand out. */
  private buildVesselDotEl(mmsi: string): HTMLDivElement {
    const wrap = document.createElement('div')
    Object.assign(wrap.style, {
      position: 'absolute',
      width: '0',
      height: '0',
      pointerEvents: 'auto',
      cursor: 'pointer'
    })

    const arrow = document.createElement('div')
    arrow.setAttribute('data-arrow', '')
    Object.assign(arrow.style, {
      position: 'absolute',
      width: '0',
      height: '0',
      borderLeft: '4px solid transparent',
      borderRight: '4px solid transparent',
      borderBottom: `9px solid ${theme.textMuted}`,
      transformOrigin: '50% 65%',
      transform: 'translate(-50%, -50%)'
    })
    wrap.appendChild(arrow)

    const tooltip = document.createElement('div')
    tooltip.setAttribute('data-tooltip', '')
    Object.assign(tooltip.style, {
      position: 'absolute',
      bottom: '14px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: theme.bgSurface,
      border: `1px solid ${theme.border}`,
      color: theme.text,
      padding: '3px 8px',
      borderRadius: '6px',
      fontSize: '11px',
      whiteSpace: 'nowrap',
      pointerEvents: 'none',
      opacity: '0',
      transition: 'opacity 120ms'
    })
    wrap.appendChild(tooltip)

    wrap.addEventListener('pointerenter', () => (tooltip.style.opacity = '1'))
    wrap.addEventListener('pointerleave', () => (tooltip.style.opacity = '0'))
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation())
    wrap.addEventListener('click', (e) => {
      e.stopPropagation()
      if (!this.can('create-notes')) return
      if (this.addMode) {
        this.addMode = false
        this.renderToolbar()
      }
      this.promptCreatePin(mmsi)
    })
    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!this.can('create-notes')) return
      this.showMenu(e.clientX, e.clientY, [
        { label: 'Pin a note to this vessel', onClick: () => this.promptCreatePin(mmsi) }
      ])
    })

    this.overlayLayer.appendChild(wrap)
    return wrap
  }

  // -- go to file -----------------------------------------------------------

  private focusAnchor(id: string): void {
    const pin = this.pins[id]
    if (!pin) return
    const snapshot = this.snapshotFor(pin.mmsi)
    if (!snapshot) return
    this.map.flyTo([snapshot.lat, snapshot.lng], Math.max(this.map.getZoom(), 8))
    this.flashPin(id)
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
}

void new MaritimeMapApp().start()
