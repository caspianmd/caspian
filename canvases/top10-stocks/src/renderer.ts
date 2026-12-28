import { callBridge, onBridgeEvent } from '../../_sdk/bridge'
import { theme } from '../../_sdk/theme'
import { featureEnabled } from '../../_sdk/features'
import type { Capability, NoteRecord } from '../../../shared/types'

/** A pin here is attached to a ticker symbol, not to a table position — a row's rank
 *  shuffles constantly as prices move, so the only stable thing to anchor a note to is
 *  the symbol itself. The pin (and its note) simply aren't shown at all while that symbol
 *  isn't one of the current top 10 — no separate "your pinned tickers" list — so pinning
 *  IBM when it's #7 and watching it drop to #14 makes the pin vanish, and it reappears the
 *  moment IBM's price puts it back in the top 10, still attached to the same note. */
interface Pin {
  symbol: string
  color?: string
}

interface Sidecar {
  keyId?: string
  secretKey?: string
  /** Resolved once (paper vs live account) and cached so every later request doesn't have
   *  to re-probe both hosts — see resolveHost's own comment. */
  tradingHost?: string
  pins: Record<string, Pin>
}

interface MenuItem {
  label: string
  danger?: boolean
  onClick: () => void
}

/** One row's live data. Only ever populated for symbols currently being polled (the
 *  candidate pool) — see scanUniverse's comment for why that's a bounded subset of the
 *  whole market, not all ~8000+ tradable US equities. */
interface Quote {
  price: number
  prevClose?: number
  name?: string
}

type Status = 'idle' | 'scanning' | 'live' | 'error'

const TABLE_SIZE = 10
/** How many of the highest-priced symbols (by the coarse daily-bar scan) get tracked live
 *  between full rescans. Wider than TABLE_SIZE so a stock hovering just outside the top 10
 *  doesn't need a full rescan to cross back in. */
const CANDIDATE_POOL_SIZE = 40
/** Batch size for the coarse universe scan — comma-separated symbols in one query string,
 *  comfortably under any URL length limit. */
const SCAN_BATCH_SIZE = 200
const SCAN_BATCH_DELAY_MS = 150
const LIVE_POLL_MS = 10_000
const FULL_RESCAN_MS = 30 * 60 * 1000
/** A single failed poll is almost always a transient network hiccup — only treat it as a
 *  real credentials problem once it's happened enough in a row that "temporary blip"
 *  stops being the likely explanation. */
const AUTH_FAILURES_BEFORE_ERROR = 2

const DATA_HOST = 'https://data.alpaca.markets'
const TRADING_HOSTS = ['https://paper-api.alpaca.markets', 'https://api.alpaca.markets']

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Distinguishes "your key is wrong" from "the network hiccuped" so the two can be
 *  handled very differently — see handleApiError. */
class AlpacaAuthError extends Error {}

interface AlpacaAsset {
  symbol: string
  name: string
  tradable: boolean
}

interface AlpacaSnapshot {
  latestTrade?: { p: number }
  dailyBar?: { c: number }
  prevDailyBar?: { c: number }
}

class Top10StocksApp {
  private notes: NoteRecord[] = []
  private pins: Record<string, Pin> = {}
  private capabilities: Capability[] = []
  private keyId = ''
  private secretKey = ''
  private tradingHost = ''
  private addMode = false
  private selectedColor: string = DEFAULT_COLOR
  private dialogOpen = false
  private menuEl: HTMLDivElement | null = null

  private status: Status = 'idle'
  private scanProgress: { done: number; total: number } | null = null
  private consecutiveAuthFailures = 0

  /** Everything currently being live-polled — the coarse-scan top N plus any pinned
   *  symbol, so a pinned ticker is never dropped from tracking just because a stale scan
   *  didn't rank it highly. */
  private candidatePool = new Set<string>()
  private quotes = new Map<string, Quote>()
  private symbolNames = new Map<string, string>()

  private pollTimer: ReturnType<typeof setInterval> | null = null
  private scanTimer: ReturnType<typeof setInterval> | null = null

  private root = document.getElementById('root')!
  private toolbar = document.createElement('div')
  private statusEl = document.createElement('div')
  private palette = document.createElement('div')
  private tableWrap = document.createElement('div')
  private table = document.createElement('table')
  private tbody = document.createElement('tbody')

  async start(): Promise<void> {
    this.buildChrome()

    onBridgeEvent('capabilities', (payload) => {
      this.capabilities = payload.capabilities
      this.renderToolbar()
    })
    onBridgeEvent('note.changed', () => void this.load())
    onBridgeEvent('anchor.selected', ({ id }) => this.focusAnchor(id))
    await this.load()

    if (this.keyId && this.secretKey) {
      this.beginTracking()
    } else {
      this.renderStatus()
      void this.promptCredentials(true)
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
    this.keyId = sidecar?.keyId ?? ''
    this.secretKey = sidecar?.secretKey ?? ''
    this.tradingHost = sidecar?.tradingHost ?? ''

    this.renderTable()
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSave: Sidecar | null = null

  private scheduleSave(): void {
    this.pendingSave = {
      keyId: this.keyId,
      secretKey: this.secretKey,
      tradingHost: this.tradingHost || undefined,
      pins: this.pins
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

  private pinnedSymbols(): Set<string> {
    return new Set(Object.values(this.pins).map((p) => p.symbol))
  }

  // -- Alpaca API ----------------------------------------------------------

  private authHeaders(): Record<string, string> {
    return { 'APCA-API-KEY-ID': this.keyId, 'APCA-API-SECRET-KEY': this.secretKey }
  }

  /** Alpaca issues separate key pairs for paper vs live accounts, on separate hosts —
   *  rather than asking which kind the user has, try paper first (free, the common case
   *  for anyone just wiring this up) and fall back to live. Cached in the sidecar once
   *  resolved so every later call goes straight to the right host. */
  private async fetchAssets(): Promise<AlpacaAsset[]> {
    const hosts = this.tradingHost ? [this.tradingHost] : TRADING_HOSTS
    let lastErr: unknown
    for (const host of hosts) {
      try {
        const res = await fetch(`${host}/v2/assets?status=active&asset_class=us_equity`, {
          headers: this.authHeaders()
        })
        if (res.status === 401 || res.status === 403) {
          lastErr = new AlpacaAuthError('Invalid Alpaca API key.')
          continue
        }
        if (!res.ok) throw new Error(`Alpaca returned ${res.status} fetching the asset list.`)
        if (!this.tradingHost) {
          this.tradingHost = host
          this.scheduleSave()
        }
        const data = (await res.json()) as AlpacaAsset[]
        return data.filter((a) => a.tradable)
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Could not reach Alpaca.')
  }

  private async fetchSnapshots(symbols: string[]): Promise<Record<string, AlpacaSnapshot>> {
    if (symbols.length === 0) return {}
    const res = await fetch(`${DATA_HOST}/v2/stocks/snapshots?symbols=${encodeURIComponent(symbols.join(','))}`, {
      headers: this.authHeaders()
    })
    if (res.status === 401 || res.status === 403) throw new AlpacaAuthError('Invalid Alpaca API key.')
    if (!res.ok) throw new Error(`Alpaca returned ${res.status} fetching quotes.`)
    return (await res.json()) as Record<string, AlpacaSnapshot>
  }

  /** `scanUniverse` is a one-shot call with no ambient retry loop behind it (unlike
   *  `pollLive`, which runs every LIVE_POLL_MS regardless) — so its failures must surface
   *  immediately, or a bad credential pair would leave the status stuck on "Scanning
   *  market…" forever with nothing left to ever trigger the retry that would reveal the
   *  problem. `isRetried` marks callers (pollLive) that get that free retry for granted,
   *  where waiting out a couple of transient blips before alarming the user is the right
   *  call instead. */
  private handleApiError(err: unknown, isRetried: boolean): void {
    if (err instanceof AlpacaAuthError) {
      this.consecutiveAuthFailures++
      if (!isRetried || this.consecutiveAuthFailures >= AUTH_FAILURES_BEFORE_ERROR) {
        this.status = 'error'
        this.showBanner('Could not authenticate with Alpaca — check your API key.', true)
      }
    } else {
      if (!isRetried) this.status = 'error'
      this.showBanner(err instanceof Error ? err.message : 'Could not reach Alpaca.', true)
    }
    this.renderStatus()
  }

  /** A coarse, infrequent pass over the *entire* tradable US equity universe (thousands
   *  of symbols), using each one's daily-bar close as a cheap stand-in for "roughly how
   *  expensive is this stock" — good enough to find the ~40 candidates worth tracking
   *  live, without polling all several thousand of them every ten seconds. Runs once on
   *  connect, every 30 minutes after that, and on demand via "Rescan market". */
  private async scanUniverse(): Promise<void> {
    this.status = 'scanning'
    this.scanProgress = { done: 0, total: 0 }
    this.renderStatus()
    try {
      const assets = await this.fetchAssets()
      this.symbolNames = new Map(assets.map((a) => [a.symbol, a.name]))
      const symbols = assets.map((a) => a.symbol)
      this.scanProgress = { done: 0, total: symbols.length }
      this.renderStatus()

      const priceMap = new Map<string, number>()
      for (let i = 0; i < symbols.length; i += SCAN_BATCH_SIZE) {
        const batch = symbols.slice(i, i + SCAN_BATCH_SIZE)
        const snapshots = await this.fetchSnapshots(batch)
        for (const [symbol, snap] of Object.entries(snapshots)) {
          const price = snap?.dailyBar?.c ?? snap?.prevDailyBar?.c
          if (typeof price === 'number') priceMap.set(symbol, price)
        }
        this.scanProgress = { done: Math.min(i + SCAN_BATCH_SIZE, symbols.length), total: symbols.length }
        this.renderStatus()
        if (i + SCAN_BATCH_SIZE < symbols.length) await sleep(SCAN_BATCH_DELAY_MS)
      }

      const ranked = [...priceMap.entries()].sort((a, b) => b[1] - a[1]).map(([symbol]) => symbol)
      const pool = new Set(ranked.slice(0, CANDIDATE_POOL_SIZE))
      for (const symbol of this.pinnedSymbols()) pool.add(symbol)
      this.candidatePool = pool
      this.consecutiveAuthFailures = 0
      this.scanProgress = null

      await this.pollLive()
    } catch (err) {
      this.scanProgress = null
      this.handleApiError(err, false)
    }
  }

  /** Refreshes live prices for just the current candidate pool — one batched request,
   *  every LIVE_POLL_MS. This is what actually reorders the table between rescans. */
  private async pollLive(): Promise<void> {
    if (this.candidatePool.size === 0) return
    try {
      const snapshots = await this.fetchSnapshots([...this.candidatePool])
      for (const [symbol, snap] of Object.entries(snapshots)) {
        const price = snap?.latestTrade?.p ?? snap?.dailyBar?.c
        if (typeof price !== 'number') continue
        this.quotes.set(symbol, {
          price,
          prevClose: snap?.prevDailyBar?.c,
          name: this.symbolNames.get(symbol)
        })
      }
      this.status = 'live'
      this.consecutiveAuthFailures = 0
      this.renderStatus()
      this.renderTable()
    } catch (err) {
      this.handleApiError(err, true)
    }
  }

  private beginTracking(): void {
    void this.scanUniverse()
    if (this.pollTimer) clearInterval(this.pollTimer)
    if (this.scanTimer) clearInterval(this.scanTimer)
    this.pollTimer = setInterval(() => void this.pollLive(), LIVE_POLL_MS)
    this.scanTimer = setInterval(() => void this.scanUniverse(), FULL_RESCAN_MS)
  }

  private topRows(): { symbol: string; quote: Quote }[] {
    return [...this.quotes.entries()]
      .map(([symbol, quote]) => ({ symbol, quote }))
      .sort((a, b) => b.quote.price - a.quote.price)
      .slice(0, TABLE_SIZE)
  }

  // -- chrome --------------------------------------------------------------

  private buildChrome(): void {
    this.root.style.position = 'relative'
    this.root.style.width = '100%'
    this.root.style.height = '100%'
    this.root.style.fontFamily = theme.fontSans
    this.root.style.overflow = 'hidden'
    this.root.style.background = theme.bgDeep
    this.root.style.display = 'flex'
    this.root.style.flexDirection = 'column'

    Object.assign(this.toolbar.style, {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '8px',
      padding: '14px',
      flex: '0 0 auto'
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
      display: 'none',
      alignItems: 'center',
      gap: '8px',
      padding: '0 14px 10px',
      flex: '0 0 auto'
    })
    this.root.appendChild(this.palette)

    Object.assign(this.tableWrap.style, {
      flex: '1 1 auto',
      minHeight: 0,
      overflow: 'auto',
      padding: '0 14px 14px'
    })
    this.root.appendChild(this.tableWrap)

    Object.assign(this.table.style, {
      width: '100%',
      borderCollapse: 'collapse',
      fontSize: '13px'
    })
    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    for (const label of ['#', 'Symbol', 'Company', 'Price', 'Chg', '']) {
      const th = document.createElement('th')
      th.textContent = label
      Object.assign(th.style, {
        textAlign: label === 'Price' || label === 'Chg' || label === '#' ? 'right' : 'left',
        position: 'sticky',
        top: '0',
        background: theme.bgDeep,
        color: theme.textFaint,
        fontSize: '11px',
        fontWeight: '600',
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        padding: '8px 10px',
        borderBottom: `1px solid ${theme.border}`
      })
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    this.table.appendChild(thead)
    this.table.appendChild(this.tbody)
    this.tableWrap.appendChild(this.table)

    this.renderToolbar()
    this.renderStatus()
    this.renderTable()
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
        width: '18px',
        height: '18px',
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
    const colorFor: Record<Status, string> = {
      idle: theme.textFaint,
      scanning: theme.warning,
      live: theme.success,
      error: theme.danger
    }
    const dot = document.createElement('span')
    Object.assign(dot.style, {
      width: '7px',
      height: '7px',
      borderRadius: '50%',
      background: colorFor[this.status],
      flex: '0 0 auto'
    })
    const label: Record<Status, string> = {
      idle: 'No API key',
      scanning: this.scanProgress
        ? `Scanning market… ${this.scanProgress.done}/${this.scanProgress.total}`
        : 'Scanning market…',
      live: 'Live',
      error: 'Disconnected — click to retry'
    }
    const text = document.createElement('span')
    text.textContent = label[this.status]
    this.statusEl.style.cursor = this.status === 'error' || this.status === 'idle' ? 'pointer' : 'default'
    this.statusEl.onclick =
      this.status === 'error' ? () => this.beginTracking() : this.status === 'idle' ? () => void this.promptCredentials(false) : null
    this.statusEl.append(dot, text)
  }

  private renderToolbar(): void {
    this.toolbar.innerHTML = ''
    this.renderPalette()
    // The live-status pill is a publisher-toggleable feature (canvas.json "features").
    if (featureEnabled('status-indicator')) this.toolbar.appendChild(this.statusEl)

    const credBtn = this.makeButton('Credentials', () => void this.promptCredentials(false))
    this.toolbar.appendChild(credBtn)

    const rescanBtn = this.makeButton('Rescan market', () => void this.scanUniverse())
    this.toolbar.appendChild(rescanBtn)

    if (!this.can('create-notes')) return

    const addBtn = this.makeButton(
      this.addMode ? 'Click a ticker to pin…' : '+ Pin ticker',
      () => {
        this.addMode = !this.addMode
        this.renderToolbar()
      },
      true
    )
    if (this.addMode) addBtn.style.background = theme.cyanBright
    this.toolbar.appendChild(addBtn)
  }

  // -- dialogs (same shell as the other host canvases) ----------------------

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

  /** Alpaca issues a *pair* of credentials (key ID + secret), unlike a single-key service
   *  — host.prompt only collects one value at a time, so this just asks for each in turn.
   *  Both go through the host's own dialog (never a field this canvas draws itself), same
   *  reasoning as every other canvas that needs a secret from the user. */
  private async promptCredentials(isFirstRun: boolean): Promise<void> {
    const { value: keyId } = await callBridge('host.prompt', {
      title: isFirstRun ? 'Connect to Alpaca' : 'Alpaca API Key ID',
      body: 'Get a free API key pair (paper trading is fine) at alpaca.markets, then paste your Key ID.',
      placeholder: this.keyId ? '•••••••••• (key set)' : 'Key ID',
      confirmLabel: 'Next'
    })
    if (!keyId) return

    const { value: secretKey } = await callBridge('host.prompt', {
      title: 'Alpaca API Secret Key',
      body: 'Now paste the matching secret key.',
      placeholder: this.secretKey ? '•••••••••• (key set)' : 'Secret key',
      secret: true,
      confirmLabel: 'Connect'
    })
    if (!secretKey) return

    this.keyId = keyId
    this.secretKey = secretKey
    this.tradingHost = ''
    this.consecutiveAuthFailures = 0
    this.scheduleSave()
    this.beginTracking()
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
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      pointerEvents: 'none'
    })
    this.root.appendChild(banner)
    setTimeout(() => banner.remove(), 4000)
  }

  // -- pins ------------------------------------------------------------------

  private promptCreatePin(symbol: string): void {
    const name = this.symbolNames.get(symbol)
    this.promptTitle(
      'New pin — note title',
      name ? `e.g. ${name}` : `e.g. Watching ${symbol}`,
      (title) => void this.createPin(title, symbol)
    )
  }

  private async createPin(title: string, symbol: string): Promise<void> {
    try {
      const { note } = await callBridge('anchor.create', { initialFrontmatter: {}, title })
      this.pins[note.id] = { symbol, color: this.selectedColor }
      this.candidatePool.add(symbol)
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
      'This will permanently delete the note pinned to this ticker. This action cannot be undone.',
      'Delete',
      () => void this.doDeletePin(id)
    )
  }

  private async doDeletePin(id: string): Promise<void> {
    try {
      await callBridge('anchor.delete', { id })
      delete this.pins[id]
      this.scheduleSave()
      this.renderTable()
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : 'Could not delete the pin.', true)
    }
  }

  private setPinColor(id: string, color: string): void {
    const pin = this.pins[id]
    if (!pin) return
    this.pins[id] = { ...pin, color }
    this.scheduleSave()
    this.renderTable()
  }

  private async openPin(id: string): Promise<void> {
    await callBridge('anchor.click', { id })
  }

  // -- table rendering -----------------------------------------------------

  private renderTable(): void {
    const byId = this.notesById()
    const symbolToPin = new Map<string, { noteId: string; pin: Pin }>()
    for (const [noteId, pin] of Object.entries(this.pins)) {
      if (byId.has(noteId)) symbolToPin.set(pin.symbol, { noteId, pin })
    }

    this.tbody.innerHTML = ''
    const rows = this.topRows()

    if (rows.length === 0) {
      const tr = document.createElement('tr')
      const td = document.createElement('td')
      td.colSpan = 6
      td.textContent =
        this.status === 'scanning'
          ? 'Scanning the market for the highest-priced stocks…'
          : this.status === 'idle'
            ? 'Add your Alpaca API key to start tracking.'
            : 'Waiting for the first quote…'
      Object.assign(td.style, { padding: '24px 10px', color: theme.textFaint, fontSize: '13px', textAlign: 'center' })
      tr.appendChild(td)
      this.tbody.appendChild(tr)
      return
    }

    rows.forEach(({ symbol, quote }, i) => {
      const pinned = symbolToPin.get(symbol)
      const tr = document.createElement('tr')
      tr.style.borderBottom = `1px solid ${theme.borderSoft}`
      if (pinned || this.addMode) tr.style.cursor = 'pointer'

      const rankTd = this.cell(String(i + 1), 'right')
      rankTd.style.color = theme.textFaint

      const symbolTd = this.cell(symbol, 'left')
      symbolTd.style.fontWeight = '600'

      const nameTd = this.cell(quote.name ?? '—', 'left')
      nameTd.style.color = theme.textMuted
      nameTd.style.maxWidth = '220px'
      nameTd.style.overflow = 'hidden'
      nameTd.style.textOverflow = 'ellipsis'
      nameTd.style.whiteSpace = 'nowrap'

      const priceTd = this.cell(`$${quote.price.toFixed(2)}`, 'right')

      const change = typeof quote.prevClose === 'number' ? ((quote.price - quote.prevClose) / quote.prevClose) * 100 : null
      const changeTd = this.cell(change === null ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`, 'right')
      if (change !== null) changeTd.style.color = change >= 0 ? theme.success : theme.danger
      else changeTd.style.color = theme.textFaint

      const pinTd = document.createElement('td')
      Object.assign(pinTd.style, { padding: '8px 10px', textAlign: 'center' })
      const dot = document.createElement('button')
      Object.assign(dot.style, {
        width: '14px',
        height: '14px',
        borderRadius: '50%',
        border: `1px solid ${pinned ? theme.bgDeep : theme.border}`,
        background: pinned ? pinned.pin.color ?? DEFAULT_COLOR : 'transparent',
        cursor: 'pointer',
        padding: '0'
      })
      if (pinned) dot.title = byId.get(pinned.noteId)?.title ?? 'Open note'
      pinTd.appendChild(dot)

      for (const td of [rankTd, symbolTd, nameTd, priceTd, changeTd]) tr.appendChild(td)
      tr.appendChild(pinTd)

      const openOrPin = (): void => {
        if (pinned) {
          void this.openPin(pinned.noteId)
        } else if (this.addMode) {
          this.addMode = false
          this.renderToolbar()
          this.promptCreatePin(symbol)
        }
      }
      tr.addEventListener('click', openOrPin)
      dot.addEventListener('click', (e) => {
        e.stopPropagation()
        openOrPin()
      })

      const onContextMenu = (e: MouseEvent): void => {
        e.preventDefault()
        const { clientX, clientY } = e
        if (pinned) {
          const items: MenuItem[] = [
            {
              label: 'Change color',
              onClick: () =>
                this.showColorMenu(clientX, clientY, pinned.pin.color ?? DEFAULT_COLOR, (color) =>
                  this.setPinColor(pinned.noteId, color)
                )
            }
          ]
          if (this.can('delete-notes')) {
            items.push({ label: 'Delete pin', danger: true, onClick: () => this.deletePin(pinned.noteId) })
          }
          this.showMenu(clientX, clientY, items)
        } else if (this.can('create-notes')) {
          this.showMenu(clientX, clientY, [
            { label: 'Pin a note to this ticker', onClick: () => this.promptCreatePin(symbol) }
          ])
        }
      }
      tr.addEventListener('contextmenu', onContextMenu)

      this.tbody.appendChild(tr)
    })
  }

  private cell(text: string, align: 'left' | 'right'): HTMLTableCellElement {
    const td = document.createElement('td')
    td.textContent = text
    Object.assign(td.style, {
      padding: '8px 10px',
      textAlign: align,
      color: theme.text,
      whiteSpace: 'nowrap'
    })
    return td
  }

  // -- go to file -----------------------------------------------------------

  /** If the pinned ticker isn't currently in the top 10 (or we haven't polled it yet),
   *  there's no row to scroll to — same "nothing to focus" outcome the other canvases
   *  have for an anchor that isn't visible right now. */
  private focusAnchor(id: string): void {
    const pin = this.pins[id]
    if (!pin) return
    const rank = this.topRows().findIndex((r) => r.symbol === pin.symbol)
    if (rank === -1) {
      this.showBanner(`${pin.symbol} isn't in the top 10 right now.`)
      return
    }
    const row = this.tbody.children[rank] as HTMLElement | undefined
    row?.scrollIntoView({ block: 'center' })
    if (!row) return
    const original = row.style.background
    row.style.transition = 'background 200ms'
    row.style.background = theme.bgElevatedHover
    setTimeout(() => {
      row.style.background = original
    }, 900)
  }
}

void new Top10StocksApp().start()
