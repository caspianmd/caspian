import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { callBridge, onBridgeEvent } from '../../_sdk/bridge'
import { theme } from '../../_sdk/theme'
import { pulse } from '../../_sdk/flash'
import { featureEnabled } from '../../_sdk/features'
import type { Capability, NoteRecord } from '../../../shared/types'

interface PinPosition {
  x: number
  y: number
  z: number
}

interface Pin extends PinPosition {
  /** Missing on pins created before colors existed — falls back to DEFAULT_COLOR. */
  color?: number
}

interface RegionShape {
  points: PinPosition[]
  /** A region isn't itself a note — it can hold several (opening one with more than one
   *  live note shows a picker). */
  noteIds: string[]
  color?: number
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

/** Same fixed palette as the map/image-anchor canvases (Three.js wants numeric hex
 *  rather than CSS color strings, hence a separate numeric copy of the same values). */
const COLORS = [
  { id: 'cyan', value: 0x22d3ee },
  { id: 'red', value: 0xf87171 },
  { id: 'green', value: 0x34d399 },
  { id: 'yellow', value: 0xfbbf24 },
  { id: 'purple', value: 0xa78bfa }
] as const

const DEFAULT_COLOR: number = COLORS[0].value

function colorToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`
}

function colorToRgba(hex: number, alpha: number): string {
  const r = (hex >> 16) & 255
  const g = (hex >> 8) & 255
  const b = hex & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function genLocalId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** Every loaded model is centered on the origin and scaled so its largest bounding-box
 *  dimension equals this — pin coordinates (stored in that normalized world space) then
 *  stay meaningful across reloads regardless of the source .glb's original units. */
const TARGET_SIZE = 2.4

class ModelViewerApp {
  private notes: NoteRecord[] = []
  private assetId: string | null = null
  private pins: Record<string, Pin> = {}
  private regions: Record<string, RegionShape> = {}
  private capabilities: Capability[] = []
  private addMode = false
  private drawMode = false
  private drawPoints: PinPosition[] = []
  /** Color applied to the next pin/region created — chosen from the palette on the left,
   *  independent of add/draw mode so it can be set before or during either. */
  private selectedColor: number = DEFAULT_COLOR
  private dialogOpen = false
  private menuEl: HTMLDivElement | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  private draggingId: string | null = null
  private dragMoved = false
  private hoverPointer: THREE.Vector2 | null = null
  private hoveredRegionId: string | null = null

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private palette = document.createElement('div')
  private overlayLayer = document.createElement('div')
  private emptyState = document.createElement('div')
  private pinEls = new Map<string, HTMLDivElement>()
  private regionBadgeEls = new Map<string, HTMLDivElement>()
  private regionLabelEls = new Map<string, HTMLDivElement>()

  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  private renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  private controls: OrbitControls
  private raycaster = new THREE.Raycaster()

  private modelGroup: THREE.Group | null = null
  private surfaceMeshes: THREE.Mesh[] = []
  private pinMeshes = new Map<string, THREE.Mesh>()
  private regionMeshes = new Map<string, THREE.Mesh>()
  private regionOutlines = new Map<string, THREE.Line>()
  private drawLine: THREE.Line | null = null
  private drawMarkerMeshes: THREE.Mesh[] = []
  private loadToken = 0
  /** "Auto-rotate" view toggle — a `features`-gated visitor control (see canvas.json). */
  private autoRotate = false

  constructor() {
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
  }

  async start(): Promise<void> {
    this.buildChrome()
    this.buildScene()
    onBridgeEvent('capabilities', (payload) => {
      this.capabilities = payload.capabilities
      this.renderToolbar()
    })
    onBridgeEvent('note.changed', () => void this.load())
    onBridgeEvent('anchor.selected', ({ id }) => this.focusAnchor(id))
    await this.load()
    this.animate()

    window.addEventListener('resize', () => this.handleResize())
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drawMode) this.cancelDraw()
    })
    this.handleResize()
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
    const nextAssetId = sidecar?.assetId ?? null
    this.pins = sidecar?.pins ?? {}
    this.regions = sidecar?.regions ?? {}

    if (nextAssetId !== this.assetId) {
      this.assetId = nextAssetId
      await this.loadModel()
    }

    this.renderPins()
    this.renderRegions()
    this.updateEmptyState()
    // The toolbar's "+ Add pin"/"+ Draw region" buttons only show once an asset is
    // loaded (see renderToolbar) — if the 'capabilities' bridge event arrived before this
    // load() finished, that earlier renderToolbar() call saw assetId still null and drew
    // nothing. Re-checking here (assetId is now settled) is what actually reveals them.
    this.renderToolbar()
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

    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.cursor = 'grab'
    this.root.appendChild(this.renderer.domElement)

    Object.assign(this.overlayLayer.style, {
      position: 'absolute',
      inset: '0',
      pointerEvents: 'none'
    })
    this.root.appendChild(this.overlayLayer)

    this.renderer.domElement.addEventListener('click', (e) => this.onCanvasClick(e))
    this.renderer.domElement.addEventListener('contextmenu', (e) => this.onCanvasContextMenu(e))
    this.renderer.domElement.addEventListener('pointermove', (e) => {
      this.hoverPointer = this.ndcFromEvent(e)
    })
    this.renderer.domElement.addEventListener('pointerleave', () => {
      this.hoverPointer = null
    })
    window.addEventListener('pointermove', (e) => this.onWindowPointerMove(e))
    window.addEventListener('pointerup', () => this.onWindowPointerUp())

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
      zIndex: '2',
      pointerEvents: 'none'
    })
    this.emptyState.textContent = 'No model yet — load one to start pinning notes to it.'
    this.root.appendChild(this.emptyState)

    this.renderToolbar()
  }

  private buildScene(): void {
    this.scene.background = null
    this.camera.position.set(0, 0.7, 4.4)

    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.08
    this.controls.minDistance = 1.2
    this.controls.maxDistance = 10
    this.controls.target.set(0, 0, 0)

    const ambient = new THREE.AmbientLight(0xffffff, 0.6)
    const key = new THREE.DirectionalLight(0xbfe9f5, 1.1)
    key.position.set(3, 4, 4)
    const rim = new THREE.DirectionalLight(0x22d3ee, 0.4)
    rim.position.set(-4, 1, -3)
    this.scene.add(ambient, key, rim)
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

  private renderPalette(): void {
    this.palette.innerHTML = ''
    // Only shown while actively placing a pin/region — that's when the color choice
    // actually matters (pick it, then click the model to place). display:none (not just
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
        boxShadow: selected ? `0 0 0 3px ${colorToRgba(c.value, 0.35)}` : 'none',
        background: colorToCss(c.value),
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

    if (this.assetId && this.can('create-notes')) {
      const addBtn = this.makeButton(this.addMode ? 'Click model to place…' : '+ Add pin', () => {
        this.addMode = !this.addMode
        if (this.addMode) this.cancelDraw()
        this.renderToolbar()
      }, true)
      if (this.addMode) {
        addBtn.style.background = theme.cyanBright
      }
      this.toolbar.appendChild(addBtn)

      const drawBtn = this.makeButton(
        this.drawMode ? `Click surface, click first point to close (${this.drawPoints.length})` : '+ Draw region',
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

    // View controls — useful to any viewer, including on a published copy, so they
    // don't depend on create-notes. Each is a publisher-toggleable feature.
    if (this.assetId && featureEnabled('reset-view')) {
      this.toolbar.appendChild(this.makeButton('Reset view', () => this.resetView()))
    }
    if (this.assetId && featureEnabled('auto-rotate')) {
      const rotateBtn = this.makeButton(this.autoRotate ? 'Auto-rotate: on' : 'Auto-rotate: off', () => {
        this.autoRotate = !this.autoRotate
        this.controls.autoRotate = this.autoRotate
        this.renderToolbar()
      })
      if (this.autoRotate) rotateBtn.style.background = theme.cyanBright
      this.toolbar.appendChild(rotateBtn)
    }
  }

  /** Return the camera to the default framing (and stop auto-rotating). */
  private resetView(): void {
    this.autoRotate = false
    this.controls.autoRotate = false
    this.camera.position.set(0, 0.7, 4.4)
    this.controls.target.set(0, 0, 0)
    this.controls.update()
    this.renderToolbar()
  }

  private cancelDraw(): void {
    if (!this.drawMode && this.drawPoints.length === 0) return
    this.drawMode = false
    this.drawPoints = []
    this.renderToolbar()
    this.renderDrawPreview()
  }

  private updateEmptyState(): void {
    this.emptyState.style.display = this.assetId ? 'none' : 'flex'
    this.renderer.domElement.style.visibility = this.assetId ? 'visible' : 'hidden'
  }

  // -- model loading -------------------------------------------------------

  private clearModel(): void {
    if (this.modelGroup) {
      this.scene.remove(this.modelGroup)
      this.modelGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.isMesh) {
          mesh.geometry.dispose()
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const m of mats) m.dispose()
        }
      })
      this.modelGroup = null
    }
    this.surfaceMeshes = []
  }

  private async loadModel(): Promise<void> {
    const token = ++this.loadToken
    this.clearModel()
    if (!this.assetId) return

    const { url } = await callBridge('asset.url', { assetId: this.assetId })
    if (!url) return

    const gltf = await new GLTFLoader().loadAsync(url)
    if (token !== this.loadToken) return // a newer load started while this one was in flight

    const box = new THREE.Box3().setFromObject(gltf.scene)
    const size = box.getSize(new THREE.Vector3())
    const center = box.getCenter(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z) || 1

    gltf.scene.position.sub(center)
    const group = new THREE.Group()
    group.add(gltf.scene)
    group.scale.setScalar(TARGET_SIZE / maxDim)
    group.updateMatrixWorld(true)

    this.scene.add(group)
    this.modelGroup = group
    gltf.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) this.surfaceMeshes.push(obj as THREE.Mesh)
    })
  }

  // -- pins ------------------------------------------------------------------

  private ndcFromEvent(e: { clientX: number; clientY: number }): THREE.Vector2 {
    const rect = this.renderer.domElement.getBoundingClientRect()
    return new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    )
  }

  private worldToScreen(p: THREE.Vector3): { x: number; y: number } {
    const v = p.clone().project(this.camera)
    const { clientWidth, clientHeight } = this.root
    return { x: ((v.x + 1) / 2) * clientWidth, y: ((-v.y + 1) / 2) * clientHeight }
  }

  private onCanvasClick(e: MouseEvent): void {
    if (this.dialogOpen) return
    this.raycaster.setFromCamera(this.ndcFromEvent(e), this.camera)

    if (this.drawMode || this.addMode) {
      if (this.surfaceMeshes.length === 0) return
      const hits = this.raycaster.intersectObjects(this.surfaceMeshes, false)
      if (hits.length === 0) return
      if (this.drawMode) {
        this.onDrawClick(hits[0].point, e)
      } else {
        const { point } = hits[0]
        this.addMode = false
        this.renderToolbar()
        this.promptCreatePin(point.x, point.y, point.z)
      }
      return
    }

    // Normal mode: clicking an existing region opens its note (pins handle their own
    // clicks via the DOM overlay, so they don't need to go through this raycast).
    const entries = [...this.regionMeshes.entries()]
    if (entries.length === 0) return
    const hits = this.raycaster.intersectObjects(entries.map(([, m]) => m), false)
    if (hits.length === 0) return
    const id = (hits[0].object as THREE.Mesh).userData.regionId as string
    const liveNoteIds = (this.regions[id]?.noteIds ?? []).filter((n) => this.notesById().has(n))
    this.openRegion(id, liveNoteIds)
  }

  private onCanvasContextMenu(e: MouseEvent): void {
    if (this.dialogOpen || this.regionMeshes.size === 0) return
    if (!this.can('canvas-sidecar')) return
    this.raycaster.setFromCamera(this.ndcFromEvent(e), this.camera)
    const entries = [...this.regionMeshes.entries()]
    const hits = this.raycaster.intersectObjects(entries.map(([, m]) => m), false)
    if (hits.length === 0) return
    e.preventDefault()
    const id = (hits[0].object as THREE.Mesh).userData.regionId as string
    const liveNoteIds = (this.regions[id]?.noteIds ?? []).filter((n) => this.notesById().has(n))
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
  }

  /** A region with one note opens it directly; with several, shows a small picker. */
  private openRegion(regionId: string, liveNoteIds: string[]): void {
    if (liveNoteIds.length === 0) return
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
  private showColorMenu(clientX: number, clientY: number, current: number, onPick: (color: number) => void): void {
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
        boxShadow: selected ? `0 0 0 3px ${colorToRgba(c.value, 0.35)}` : 'none',
        background: colorToCss(c.value),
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

  // -- regions -----------------------------------------------------------

  private onDrawClick(point: THREE.Vector3, e: MouseEvent): void {
    const first = this.drawPoints[0]
    if (first) {
      const rect = this.root.getBoundingClientRect()
      const a = this.worldToScreen(new THREE.Vector3(first.x, first.y, first.z))
      const clickPx = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      if (this.drawPoints.length >= 3 && Math.hypot(a.x - clickPx.x, a.y - clickPx.y) < 14) {
        const points = this.drawPoints
        this.drawMode = false
        this.drawPoints = []
        this.renderToolbar()
        this.renderDrawPreview()
        this.promptCreateRegion(points)
        return
      }
    }
    this.drawPoints.push({ x: point.x, y: point.y, z: point.z })
    this.renderToolbar()
    this.renderDrawPreview()
  }

  private renderDrawPreview(): void {
    if (this.drawLine) {
      this.scene.remove(this.drawLine)
      this.drawLine.geometry.dispose()
      ;(this.drawLine.material as THREE.Material).dispose()
      this.drawLine = null
    }
    for (const m of this.drawMarkerMeshes) {
      this.scene.remove(m)
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
    this.drawMarkerMeshes = []
    if (this.drawPoints.length === 0) return

    const positions = new Float32Array(this.drawPoints.length * 3)
    this.drawPoints.forEach((p, i) => {
      positions[i * 3] = p.x
      positions[i * 3 + 1] = p.y
      positions[i * 3 + 2] = p.z
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    this.drawLine = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: this.selectedColor }))
    this.scene.add(this.drawLine)

    this.drawMarkerMeshes = this.drawPoints.map((p, i) => {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(i === 0 ? 0.09 : 0.06, 12, 12),
        new THREE.MeshBasicMaterial({ color: this.selectedColor })
      )
      mesh.position.set(p.x, p.y, p.z)
      this.scene.add(mesh)
      return mesh
    })
  }

  private regionCentroid(points: PinPosition[]): PinPosition {
    const n = points.length
    return {
      x: points.reduce((s, p) => s + p.x, 0) / n,
      y: points.reduce((s, p) => s + p.y, 0) / n,
      z: points.reduce((s, p) => s + p.z, 0) / n
    }
  }

  /** Fan triangulation from the centroid — correct for convex (and most star-shaped)
   *  outlines, which covers the common "circle a region on the surface" case; a very
   *  concave outline can render with a small overlap near its own dents. */
  private buildRegionGeometry(points: PinPosition[]): THREE.BufferGeometry {
    const centroid = this.regionCentroid(points)
    const verts: number[] = [centroid.x, centroid.y, centroid.z]
    for (const p of points) verts.push(p.x, p.y, p.z)
    const indices: number[] = []
    const n = points.length
    for (let i = 0; i < n; i++) indices.push(0, i + 1, ((i + 1) % n) + 1)

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    return geo
  }

  private promptCreateRegion(points: PinPosition[]): void {
    this.promptTitle('New region — note title', 'e.g. Engine bay', (title) => void this.createRegion(title, points))
  }

  private promptCreatePin(x: number, y: number, z: number): void {
    this.promptTitle('New pin — note title', 'e.g. Left Wing', (title) => void this.createPin(title, x, y, z))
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

  private async createPin(title: string, x: number, y: number, z: number): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = { x, y, z, color: this.selectedColor }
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

  private setPinColor(id: string, color: number): void {
    const pin = this.pins[id]
    if (!pin) return
    this.pins[id] = { ...pin, color }
    this.scheduleSave()
    const mesh = this.pinMeshes.get(id)
    if (mesh) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      this.pinMeshes.delete(id)
    }
    this.pinEls.get(id)?.remove()
    this.pinEls.delete(id)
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

  private setRegionColor(regionId: string, color: number): void {
    const region = this.regions[regionId]
    if (!region) return
    region.color = color
    this.scheduleSave()
    const mesh = this.regionMeshes.get(regionId)
    if (mesh) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      this.regionMeshes.delete(regionId)
    }
    const outline = this.regionOutlines.get(regionId)
    if (outline) {
      this.scene.remove(outline)
      outline.geometry.dispose()
      ;(outline.material as THREE.Material).dispose()
      this.regionOutlines.delete(regionId)
    }
    this.renderRegions()
  }

  // -- drag ------------------------------------------------------------------

  private startDrag(id: string): void {
    // Read-only (e.g. a published site): pins open their note on click but can't
    // be moved.
    if (!this.can('canvas-sidecar')) return
    this.draggingId = id
    this.dragMoved = false
    this.controls.enabled = false
  }

  private onWindowPointerMove(e: PointerEvent): void {
    if (!this.draggingId || this.surfaceMeshes.length === 0) return
    this.raycaster.setFromCamera(this.ndcFromEvent(e), this.camera)
    const hits = this.raycaster.intersectObjects(this.surfaceMeshes, false)
    if (hits.length === 0) return

    const { point } = hits[0]
    this.pins[this.draggingId] = { ...this.pins[this.draggingId], x: point.x, y: point.y, z: point.z }
    this.dragMoved = true
    this.syncPinMeshPosition(this.draggingId)
  }

  private onWindowPointerUp(): void {
    if (this.draggingId && this.dragMoved) this.scheduleSave()
    this.draggingId = null
    this.controls.enabled = true
  }

  // -- pin rendering -----------------------------------------------------

  private syncPinMeshPosition(id: string): void {
    const pos = this.pins[id]
    const mesh = this.pinMeshes.get(id)
    if (pos && mesh) mesh.position.set(pos.x, pos.y, pos.z)
  }

  private renderPins(): void {
    const byId = this.notesById()
    const liveIds = new Set(Object.keys(this.pins).filter((id) => byId.has(id)))

    for (const [id, mesh] of this.pinMeshes) {
      if (!liveIds.has(id)) {
        this.scene.remove(mesh)
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
        this.pinMeshes.delete(id)
      }
    }
    for (const [id, el] of this.pinEls) {
      if (!liveIds.has(id)) {
        el.remove()
        this.pinEls.delete(id)
      }
    }

    for (const id of liveIds) {
      const pos = this.pins[id]
      const note = byId.get(id)!

      if (!this.pinMeshes.has(id)) {
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.075, 16, 16),
          new THREE.MeshBasicMaterial({ color: this.pins[id]?.color ?? DEFAULT_COLOR })
        )
        this.scene.add(mesh)
        this.pinMeshes.set(id, mesh)
      }
      this.pinMeshes.get(id)!.position.set(pos.x, pos.y, pos.z)

      if (!this.pinEls.has(id)) {
        this.pinEls.set(id, this.buildPinEl(id))
      }
      const tooltip = this.pinEls.get(id)!.querySelector<HTMLDivElement>('[data-tooltip]')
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
      background: colorToCss(color),
      border: `2px solid ${theme.bgDeep}`,
      boxShadow: `0 0 0 4px ${colorToRgba(color, 0.25)}`,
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
      this.startDrag(id)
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
    if (this.pinMeshes.size === 0) return
    const { clientWidth, clientHeight } = this.root
    const v = new THREE.Vector3()

    for (const [id, mesh] of this.pinMeshes) {
      const el = this.pinEls.get(id)
      if (!el) continue
      v.copy(mesh.position).project(this.camera)
      if (v.z > 1) {
        el.style.display = 'none'
        continue
      }
      el.style.display = 'block'
      el.style.left = `${((v.x + 1) / 2) * clientWidth}px`
      el.style.top = `${((-v.y + 1) / 2) * clientHeight}px`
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

    for (const [id, mesh] of this.regionMeshes) {
      if (!liveNoteIdsFor.has(id)) {
        this.scene.remove(mesh)
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
        this.regionMeshes.delete(id)
      }
    }
    for (const [id, line] of this.regionOutlines) {
      if (!liveNoteIdsFor.has(id)) {
        this.scene.remove(line)
        line.geometry.dispose()
        ;(line.material as THREE.Material).dispose()
        this.regionOutlines.delete(id)
      }
    }
    for (const [id, el] of this.regionBadgeEls) {
      if (!liveNoteIdsFor.has(id)) {
        el.remove()
        this.regionBadgeEls.delete(id)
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
      const color = region.color ?? DEFAULT_COLOR

      if (!this.regionMeshes.has(id)) {
        const mesh = new THREE.Mesh(
          this.buildRegionGeometry(region.points),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false })
        )
        mesh.userData.regionId = id
        this.scene.add(mesh)
        this.regionMeshes.set(id, mesh)
      }
      if (!this.regionOutlines.has(id)) {
        const loopPoints = [...region.points, region.points[0]]
        const positions = new Float32Array(loopPoints.length * 3)
        loopPoints.forEach((p, i) => {
          positions[i * 3] = p.x
          positions[i * 3 + 1] = p.y
          positions[i * 3 + 2] = p.z
        })
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color }))
        this.scene.add(line)
        this.regionOutlines.set(id, line)
      }
      if (!this.regionBadgeEls.has(id)) {
        this.regionBadgeEls.set(id, this.buildRegionBadgeEl(id))
      }
      this.regionBadgeEls.get(id)!.title = liveNoteIds.length > 1 ? `Delete ${liveNoteIds.length} notes` : 'Delete note'

      if (!this.regionLabelEls.has(id)) {
        this.regionLabelEls.set(id, this.buildRegionLabelEl())
      }
      const titles = liveNoteIds.map((n) => byId.get(n)?.title ?? 'Untitled')
      this.regionLabelEls.get(id)!.textContent = titles.length > 1 ? `${titles[0]} +${titles.length - 1}` : titles[0]
    }

    this.syncRegionBadgePositions()
  }

  /** Continuous raycast against region meshes so hovering one — even without clicking —
   *  visibly brightens it, the same "this is clickable" signal the DOM-based image/map
   *  regions already give via pointerenter/pointerleave (which don't fire for 3D meshes
   *  drawn on a canvas, since there's no DOM element under the cursor to listen on). */
  private updateRegionHover(): void {
    let nextId: string | null = null
    if (this.hoverPointer && this.regionMeshes.size > 0 && !this.dialogOpen) {
      this.raycaster.setFromCamera(this.hoverPointer, this.camera)
      const entries = [...this.regionMeshes.entries()]
      const hits = this.raycaster.intersectObjects(entries.map(([, m]) => m), false)
      if (hits.length > 0) nextId = (hits[0].object as THREE.Mesh).userData.regionId as string
    }
    // Runs every frame regardless of whether hover itself changed — add/draw mode can
    // toggle on its own (e.g. clicking the toolbar) without the pointer ever moving.
    this.renderer.domElement.style.cursor =
      this.addMode || this.drawMode ? 'crosshair' : nextId ? 'pointer' : this.draggingId ? 'grabbing' : 'grab'

    if (nextId === this.hoveredRegionId) return

    // A visibly stronger highlight (more opaque fill, same hue) so it's obvious the shape
    // is clickable, not just decoration — matches the map/image-anchor canvases' hover.
    if (this.hoveredRegionId) {
      const mesh = this.regionMeshes.get(this.hoveredRegionId)
      if (mesh) (mesh.material as THREE.MeshBasicMaterial).opacity = 0.28
    }
    this.hoveredRegionId = nextId
    if (nextId) {
      const mesh = this.regionMeshes.get(nextId)
      if (mesh) (mesh.material as THREE.MeshBasicMaterial).opacity = 0.45
    }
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
      cursor: 'pointer',
      pointerEvents: this.can('delete-notes') ? 'auto' : 'none'
    })
    del.textContent = this.can('delete-notes') ? '×' : ''
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.deleteRegionNotes(id)
    })
    this.overlayLayer.appendChild(del)
    return del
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

  private syncRegionBadgePositions(): void {
    if (this.regionBadgeEls.size === 0 && this.regionLabelEls.size === 0) return
    const v = new THREE.Vector3()
    const p = new THREE.Vector3()
    for (const [id, region] of Object.entries(this.regions)) {
      const badgeEl = this.regionBadgeEls.get(id)
      const labelEl = this.regionLabelEls.get(id)
      if (!badgeEl && !labelEl) continue
      const centroid = this.regionCentroid(region.points)
      v.set(centroid.x, centroid.y, centroid.z).project(this.camera)
      const offscreen = v.z > 1
      if (badgeEl) badgeEl.style.display = offscreen ? 'none' : 'block'
      if (labelEl) labelEl.style.display = offscreen ? 'none' : 'block'
      if (offscreen) continue

      if (labelEl) {
        labelEl.style.left = `${((v.x + 1) / 2) * this.root.clientWidth}px`
        labelEl.style.top = `${((-v.y + 1) / 2) * this.root.clientHeight}px`
      }
      if (badgeEl) {
        // Top-left of the region's on-screen (projected) bounding box, not the centroid —
        // keeps the delete badge out of the middle of the shape, where a click meant for the
        // region itself could land on it by accident. Visibility above still keys off the
        // centroid's depth, since a region straddling the camera plane has no single
        // well-defined screen-space box anyway.
        let minX = Infinity
        let minY = Infinity
        for (const pt of region.points) {
          p.set(pt.x, pt.y, pt.z).project(this.camera)
          minX = Math.min(minX, p.x)
          minY = Math.min(minY, p.y)
        }
        badgeEl.style.left = `${((minX + 1) / 2) * this.root.clientWidth}px`
        badgeEl.style.top = `${((-minY + 1) / 2) * this.root.clientHeight}px`
      }
    }
  }

  // -- go to file -----------------------------------------------------------

  /** Handles the host's `anchor.selected` event (fired after "Go to file" picks a note
   *  this canvas owns): re-centers the camera on the pin/region without changing the
   *  current view angle or zoom, then flashes it a few times. */
  private focusAnchor(id: string): void {
    if (this.pins[id]) {
      this.panTo(this.pins[id])
      this.flashPin(id)
      return
    }
    const region = Object.entries(this.regions).find(([, r]) => r.noteIds.includes(id))
    if (!region) return
    this.panTo(this.regionCentroid(region[1].points))
    this.flashRegion(region[0])
  }

  /** Shifts the camera and orbit target by the same delta, preserving the current view
   *  angle/distance — a "pan to" rather than a full re-orbit. */
  private panTo(point: PinPosition): void {
    const target = new THREE.Vector3(point.x, point.y, point.z)
    const delta = target.clone().sub(this.controls.target)
    this.camera.position.add(delta)
    this.controls.target.copy(target)
  }

  private flashPin(id: string): void {
    const mesh = this.pinMeshes.get(id)
    if (!mesh) return
    const material = mesh.material as THREE.MeshBasicMaterial
    const color = this.pins[id]?.color ?? DEFAULT_COLOR
    pulse(
      3,
      180,
      (on) => {
        mesh.scale.setScalar(on ? 1.8 : 1)
        material.color.setHex(on ? 0xffffff : color)
      },
      () => {
        mesh.scale.setScalar(1)
        material.color.setHex(color)
      }
    )
  }

  private flashRegion(id: string): void {
    const mesh = this.regionMeshes.get(id)
    if (!mesh) return
    pulse(
      3,
      180,
      (on) => {
        ;(mesh.material as THREE.MeshBasicMaterial).opacity = on ? 0.5 : 0.28
      },
      () => {
        ;(mesh.material as THREE.MeshBasicMaterial).opacity = 0.28
      }
    )
  }

  // -- render loop -------------------------------------------------------

  private handleResize(): void {
    const { clientWidth, clientHeight } = this.root
    this.renderer.setSize(clientWidth, clientHeight)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.camera.aspect = clientWidth / Math.max(1, clientHeight)
    this.camera.updateProjectionMatrix()
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate)
    this.controls.update()
    this.updateRegionHover()
    this.renderer.render(this.scene, this.camera)
    this.syncPinScreenPositions()
    this.syncRegionBadgePositions()
  }
}

void new ModelViewerApp().start()
