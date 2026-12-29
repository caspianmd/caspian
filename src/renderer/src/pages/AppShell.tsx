import { ProjectNotices } from '../components/ProjectNotices'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodeFileRecord, InstalledCanvas, VaultInfo } from '@shared/types'
import {
  CANCELLED_MESSAGE,
  type AiModelOverride,
  type CanvasBuildEstimate,
  type CanvasChatFile,
  type CanvasDesignImage,
  type CanvasDesignProgress,
  type CanvasVersionsInfo,
  type CliDraft,
  type ContextProblem,
  type DesignStartOpts,
  type RepoRef
} from '@shared/ipc'
import { canvasFolderName } from '@shared/canvasId'
import { api } from '../lib/api'
import { workspaceModeForProject } from '@shared/workspaceMode'
import { ipcErrorMessage, reportError } from '../lib/reportError'
import { IconRail, type SidebarPanel } from '../components/IconRail'
import { RightIconRail, RIGHT_PANELS, type RightPanel } from '../components/RightIconRail'
import { Sidebar } from '../components/Sidebar'
import { FolderPickerModal } from '../components/FolderPickerModal'
import { CliDraftModal } from '../components/CliDraftModal'
import { FileExplorer } from '../explorer/FileExplorer'
import { CanvasDock } from '../canvas/CanvasDock'
import { CopilotPanel } from '../canvas/CopilotPanel'
import { ContextPanel } from '../canvas/ContextPanel'
import { DatabasePanel } from '../canvas/DatabasePanel'
import { DrawerShell } from '../panels/DrawerHeader'
import { ProjectSettingsPanel } from '../canvas/ProjectSettingsPanel'
import { VersionHistoryPanel } from '../canvas/VersionHistoryPanel'
import { RIGHT_RAIL_WIDTH } from '../layoutConstants'
import { TokenUsagePanel } from '../panels/TokenUsagePanel'
import { AiModelsPanel } from '../panels/AiModelsPanel'
import { TasksPanel } from '../panels/TasksPanel'
import { BackupsPanel } from '../panels/BackupsPanel'
import { UpdatesPanel } from '../panels/UpdatesPanel'
import { SupportPanel } from '../panels/SupportPanel'
import { PluginsPanel } from '../panels/PluginsPanel'
import { SkillsPanel, type SkillDraft } from '../panels/SkillsPanel'
import { ImportModal } from '../components/ImportModal'
import type { WorkspaceMode } from '../components/CodeModeSwitch'
import { ChatFilePane } from '../workspace/ChatFilePane'

interface AppShellProps {
  vault: VaultInfo
  onCloseVault: () => void
  onSwitchVault: (path: string) => void
  onPickVault: () => void
}

const PANEL_TITLE: Record<SidebarPanel, string> = {
  files: 'Explorer'
}

function isUsable(canvas: InstalledCanvas): boolean {
  return canvas.approvedCapabilities.length > 0 || canvas.manifest.capabilities.length === 0
}

export interface PendingDesign {
  title: string
  description: string
  /** Data-source endpoint for a "From an API" build — carried so a retry rebuilds
   *  the same kind. */
  apiUrl?: string
  /** Images the user attached in the create modal — carried so a retry sees them too. */
  images?: CanvasDesignImage[]
  /** The create modal already ran the prompt-enhancement pass and the user reviewed
   *  (possibly edited) the result — build and retries must not enhance it again. */
  alreadyEnhanced?: boolean
  /** "User registration", as chosen in the create modal — kept so a retry builds the same kind of project. */
  userRegistration?: boolean
  /** "From a public repo": the cloned repo this build wraps — its temp clone lives until the build
   *  finishes or this placeholder is dismissed, so a Retry can reuse it. */
  repo?: RepoRef
  /** Cost/time estimate for this build, fetched (no model call) as soon as the pending
   *  placeholder appears. Null while it's still loading, or if it failed to load — the
   *  confirm card falls back to a plain Proceed with no numbers either way. Re-fetched
   *  live by the confirm card itself as the user picks a different provider/model (see
   *  `modelOverride`) — this field always reflects the currently-selected one. */
  estimate: CanvasBuildEstimate | null
  /** Provider/model the confirm card's picker landed on, if different from the app's
   *  globally-active one — undefined means "use the default". Carried into the real
   *  build once confirmed, and reused as-is on a Retry (a retry isn't a new model
   *  decision). */
  modelOverride?: AiModelOverride
  /** False while the confirm card (cost + Proceed/Cancel) is showing; the real build —
   *  `progress`/`error` below — only starts once the user proceeds. */
  confirmed: boolean
  progress: CanvasDesignProgress | null
  error: string | null
  /** Made from a session the CLI left here (main/cliDrafts.ts) — that draft goes once this
   *  build succeeds. */
  draftId?: string
}

export interface ReviseState {
  phase: 'running' | 'error'
  progress: CanvasDesignProgress | null
  error?: string
  /** What the user asked for this turn — Copilot shows it as their chat bubble while
   *  it's running or after it fails (an accepted change gets this from version history
   *  instead, see CopilotPanel). */
  instruction: string
}

/** Right-sidebar drawers that belong to one project — while a first-time build is being
 *  viewed they show that it's building instead of the previously open project. */
const PROJECT_PANELS: readonly (RightPanel | null)[] = [
  'copilot', 'context', 'database', 'project-settings', 'history'
]

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? relPath : relPath.slice(idx + 1)
}

// Layout is stored as fractions of the space beside the icon rail, not pixels, so the
// explorer / canvas / right-panel split (default 20 / 60 / 20) holds as the window is
// resized or full-screened — only a drag on a divider changes it.
const RAIL_WIDTH = 44
const DEFAULT_SIDEBAR_FRAC = 0.2
const DEFAULT_CANVAS_FRAC = 0.6
/** Matches Sidebar's own MIN/MAX and CanvasDock's MIN_WIDTH / MIN_PANEL_SPACE. */
const SIDEBAR_MIN_PX = 200
const SIDEBAR_MAX_PX = 480
const CANVAS_MIN_PX = 300
const PANEL_MIN_PX = 240

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const clampFrac = (f: number): number => (Number.isFinite(f) ? clamp(f, 0.1, 0.85) : DEFAULT_SIDEBAR_FRAC)

export function AppShell({ vault, onCloseVault, onSwitchVault, onPickVault }: AppShellProps): JSX.Element {
  const [canvases, setCanvases] = useState<InstalledCanvas[]>([])
  const [canvasInstances, setCanvasInstances] = useState<InstalledCanvas[]>([])
  const [folders, setFolders] = useState<string[]>([])
  // Each project opens in Chat or Chat + Canvas according to its existing canvas.
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('chat')
  const [projectOpenEpoch, setProjectOpenEpoch] = useState(0)
  const workspaceSelection = useRef(0)
  // Every file the explorer lists, in both modes.
  const [codeFiles, setCodeFiles] = useState<CodeFileRecord[]>([])
  // Files open in the editor, in tab order — shared by both modes.
  const [codeTabs, setCodeTabs] = useState<string[]>([])
  // The file in front: over the canvas in Chat + Canvas, beside the chat in Chat. Null = none.
  const [activeCodeTab, setActiveCodeTab] = useState<string | null>(null)
  const [activeCanvasId, setActiveCanvasId] = useState<string | null>(null)
  const chatDraftCanvasIds = useRef(new Set<string>())
  const reportChatActivity = useCallback((canvasId: string, active: boolean): void => {
    if (active) chatDraftCanvasIds.current.add(canvasId)
    else chatDraftCanvasIds.current.delete(canvasId)
  }, [])
  const [canvasRevisions, setCanvasRevisions] = useState<Record<string, number>>({})
  // A "Design my canvas" run in flight — shown as a placeholder in the dock until it
  // resolves into a real instance.
  const [pendingDesign, setPendingDesign] = useState<PendingDesign | null>(null)
  /** Whether the dock + project tabs are showing the first-time build (`pendingDesign`)
   *  rather than `activeCanvas`. Picking any project switches away; the build keeps running
   *  and its row in the explorer brings it back. */
  const [viewingPending, setViewingPending] = useState(false)
  const viewingPendingRef = useRef(false)
  viewingPendingRef.current = viewingPending
  /** Sessions the `caspian` CLI left as temporary projects, and the one open, if any. */
  const [cliDrafts, setCliDrafts] = useState<CliDraft[]>([])
  const [openDraftId, setOpenDraftId] = useState<string | null>(null)
  const openDraft = cliDrafts.find((d) => d.id === openDraftId) ?? null
  // "Change this canvas" runs in flight / just failed, keyed by canvas id — persists
  // across canvas switches so the user can start one and come back.
  const [reviseState, setReviseState] = useState<Record<string, ReviseState>>({})
  // Per project: the Copilot proposal whose build is running or under review (see CopilotPanel).
  const [confirmedTurns, setConfirmedTurns] = useState<Record<string, string | null>>({})
  const setConfirmedTurn = useCallback((canvasId: string, turnId: string | null): void => {
    setConfirmedTurns((cur) => ({ ...cur, [canvasId]: turnId }))
  }, [])
  const [canvasVersions, setCanvasVersions] = useState<Record<string, CanvasVersionsInfo>>({})
  // Per-project context.md state: a model call (or its write-back) in flight makes the file
  // read-only, and the checker's problems drive the red "!" on the Context tab.
  const [contextBusy, setContextBusy] = useState<Record<string, boolean>>({})
  const [contextProblems, setContextProblems] = useState<Record<string, ContextProblem[]>>({})
  const [contextEmpty, setContextEmpty] = useState<Record<string, boolean>>({})
  const [changeToken, setChangeToken] = useState(0)
  // Copilot's "mark something on the canvas" pencil. Lives here (not in CopilotPanel)
  // because the click actually happens inside CanvasDock's iframe, a sibling — pickMode
  // goes down to CanvasHost as the `pick.mode` event; each report comes back up as a
  // fresh `pickResult` (token forces re-delivery even for the same label twice in a row)
  // that CopilotPanel appends to its own accumulating chip list.
  const [pickMode, setPickMode] = useState(false)
  const [pickResult, setPickResult] = useState<{ label: string; token: number } | null>(null)

  const [sidebarPanel, setSidebarPanel] = useState<SidebarPanel>('files')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  // Which panel occupies the workspace's right-hand space (Copilot chat, version
  // history, … — see RightIconRail); null collapses it to just the rail. Copilot
  // is the default so "Change this canvas" is available the moment a canvas is picked,
  // instead of needing a click to reveal it.
  const [rightPanel, setRightPanel] = useState<RightPanel | null>('copilot')
  const [chatFocusRequest, setChatFocusRequest] = useState(0)
  const [skillDraft, setSkillDraft] = useState<SkillDraft | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  // Fractions of the space beside the icon rail (see layout constants above).
  const [sidebarFrac, setSidebarFrac] = useState(DEFAULT_SIDEBAR_FRAC)
  const [canvasFrac, setCanvasFrac] = useState(DEFAULT_CANVAS_FRAC)
  const [settingsLoaded, setSettingsLoaded] = useState(false)

  // Live width of the row that holds every panel, so the fractions above can be turned
  // into pixel widths that track the window as it resizes / goes full-screen.
  const shellRef = useRef<HTMLDivElement>(null)
  const [shellWidth, setShellWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const el = shellRef.current
    if (!el) return
    setShellWidth(el.getBoundingClientRect().width)
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 0) setShellWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Real space beside the left rail and the (always-visible, fixed-width) right rail.
  // Widths below always sum to LESS than this (the right panel keeps PANEL_MIN_PX, or
  // whatever is left on a very small window) so the row never overflows and the
  // canvas↔right-panel divider can't get pushed off-screen.
  const layoutAvail = Math.max(1, shellWidth - RAIL_WIDTH - RIGHT_RAIL_WIDTH)
  const sidebarWidth = sidebarCollapsed
    ? 0
    : Math.round(clamp(layoutAvail * sidebarFrac, SIDEBAR_MIN_PX, SIDEBAR_MAX_PX))
  // The right panel keeps its full minimum when open; collapsed (null), the canvas dock
  // gets the rest of the row and the right panel's content area is 0-width (the rail
  // beyond it, subtracted from layoutAvail above, is what stays visible).
  const rightPanelReserve = rightPanel === null ? 0 : PANEL_MIN_PX
  const canvasRoom = Math.max(0, layoutAvail - sidebarWidth - rightPanelReserve)
  const canvasWidth = rightPanel === null
    ? canvasRoom
    : Math.round(clamp(layoutAvail * canvasFrac, Math.min(CANVAS_MIN_PX, canvasRoom), canvasRoom))
  const rightPanelWidth = rightPanel === null ? 0 : Math.max(0, layoutAvail - sidebarWidth - canvasWidth)

  const [moveRequest, setMoveRequest] = useState<{ relPath: string; isFolder: boolean } | null>(null)
  /** Bumped each time the AI Models drawer saves a card so the Create-canvas model
   *  card re-reads prefs and reflects a provider/model just changed there. */
  const [aiPrefsEpoch, setAiPrefsEpoch] = useState(0)

  const allCanvases = [...canvases, ...canvasInstances]
  const activeCanvas = allCanvases.find((c) => c.manifest.id === activeCanvasId) ?? null
  const canvasIdByFolder = new Map(allCanvases.map((c) => [canvasFolderName(c.manifest.id), c.manifest.id]))

  // Also covers the initially selected project and re-opening the same project. Do not
  // reapply on background refreshes: users can still switch modes while it is open.
  useEffect(() => {
    if (!activeCanvas) return
    const selection = ++workspaceSelection.current
    void workspaceModeForProject(activeCanvas, api.canvasVersionsGet)
      .then((mode) => {
        if (selection !== workspaceSelection.current) return
        setWorkspaceMode(mode)
        if (mode === 'canvas') setRightPanel((current) => current ?? 'copilot')
      })
      .catch(() => undefined)
    return () => { workspaceSelection.current++ }
    // The opening, rather than refreshed metadata, determines when to choose a mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCanvas?.manifest.id, projectOpenEpoch])

  const refresh = useCallback(() => {
    void api.canvasList().then(setCanvases)
    // The default active canvas (when none is picked yet) comes from the user's own
    // instances, never a bare type — a bare type isn't something anyone should land on
    // by default (see pickableCanvases's doc comment on CanvasDock).
    void api.canvasInstanceList().then((list) => {
      setCanvasInstances(list)
      setActiveCanvasId((cur) => cur ?? list.find(isUsable)?.manifest.id ?? null)
    })
    void api.vaultListFolders().then(setFolders)
    void api.vaultListCodeFiles().then(setCodeFiles)
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh, vault])

  useEffect(() => {
    const load = (): void => void api.cliDraftsList().then(setCliDrafts).catch(() => undefined)
    load()
    return api.onCliDraftsChanged(load)
  }, [])

  useEffect(() => {
    if (!settingsLoaded) {
      setSettingsLoaded(true)
      void api.vaultGetSettings().then((s) => {
        if (typeof s.sidebarFrac === 'number') setSidebarFrac(clampFrac(s.sidebarFrac))
        if (typeof s.canvasFrac === 'number') setCanvasFrac(clampFrac(s.canvasFrac))
        // Workspace mode is chosen per project on open, rather than restored globally.
        if (s.rightPanel === null || (typeof s.rightPanel === 'string' && (RIGHT_PANELS as readonly string[]).includes(s.rightPanel))) {
          setRightPanel(s.rightPanel as RightPanel | null)
        }
      })
    }
  }, [settingsLoaded])

  // Drop tabs whose file was deleted or moved away. An empty list is skipped: it's also what
  // `codeFiles` is before the first listing lands, and pruning then would close every tab.
  useEffect(() => {
    if (codeFiles.length === 0) return
    const present = new Set(codeFiles.map((f) => f.path))
    setCodeTabs((tabs) => (tabs.every((p) => present.has(p)) ? tabs : tabs.filter((p) => present.has(p))))
    setActiveCodeTab((cur) => (cur && !present.has(cur) ? null : cur))
  }, [codeFiles])

  useEffect(() => {
    return api.onVaultChanged(() => {
      void api.canvasInstanceList().then(setCanvasInstances)
      void api.vaultListFolders().then(setFolders)
      void api.vaultListCodeFiles().then(setCodeFiles)
      setChangeToken((t) => t + 1)
    })
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      if (moveRequest) setMoveRequest(null)
      else if (pickMode) setPickMode(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [moveRequest, pickMode])

  /** Shared by both `selectCanvas` (picking an existing card) and `handleInstanceCreated`
   *  (a freshly created one isn't in `canvasInstances` state yet at the moment it's
   *  created, so that path can't go through an id-based lookup here). Also the single
   *  chokepoint for "the active canvas changed". */
  function activateCanvas(canvas: InstalledCanvas): void {
    // Every canvas here is one of our own bundled types, not a third-party plugin — no
    // real reason to make the user click through a permission prompt for it. Approve
    // automatically (CanvasHost re-sends capabilities once this lands, same as it
    // already does for a canvas approved via any other path) and open it right away.
    // Checking for a gap (rather than just "nothing approved yet") also re-approves a
    // canvas type whose manifest gained a capability after it was first approved — a
    // stale, narrower approval from before that capability existed would otherwise be
    // stuck forever, since CanvasManager.approve() only ever gets called from here.
    // Exception: the 'backend' capability requires explicit user approval due to its
    // higher security implications (unsandboxed Node.js code vs sandboxed iframe).
    const missingCapabilities = canvas.manifest.capabilities.filter((c) => !canvas.approvedCapabilities.includes(c))
    const needsBackendApproval = missingCapabilities.includes('backend')

    if (missingCapabilities.length > 0) {
      if (needsBackendApproval) {
        // Require explicit approval for backend capability
        const shouldApprove = confirm(
          `This project runs its own local program with full access to your files and network, ` +
          `not the sandboxed preview everything else uses.\n\n` +
          `Approve the "${canvas.manifest.name}" project to run its backend?`
        )
        if (!shouldApprove) {
          // Don't activate the canvas if backend capability is not approved
          return
        }
      }
      void api.canvasApprove(canvas.manifest.id).then(refresh)
    }
    // Switching to a different project brings the dock back to the project view; a folder
    // click inside the one already open shouldn't kick the user out of the code they're reading.
    if (canvas.manifest.id !== activeCanvasId) setActiveCodeTab(null)
    setViewingPending(false)
    setActiveCanvasId(canvas.manifest.id)
    setProjectOpenEpoch((epoch) => epoch + 1)
    // Opening a project always brings its conversation forward, even if another
    // drawer (or no drawer) was selected for the previous project.
    openRightPanel('copilot')
    // A pick session belongs to whichever canvas was active when it started — switching
    // away mid-pick would otherwise leave the new canvas silently stuck in picking mode.
    setPickMode(false)
  }

  function selectCanvas(id: string): void {
    const canvas = allCanvases.find((c) => c.manifest.id === id)
    if (!canvas) return
    activateCanvas(canvas)
  }

  function handleInstanceCreated(canvas: InstalledCanvas): void {
    setCanvasInstances((cur) => [...cur, canvas])
    activateCanvas(canvas)
  }

  async function createBlankProject(): Promise<void> {
    try {
      const excludeCanvasId = activeCanvasId && chatDraftCanvasIds.current.has(activeCanvasId) ? activeCanvasId : undefined
      const canvas = await api.canvasProjectCreateBlank(excludeCanvasId)
      handleInstanceCreated(canvas)
    } catch (err) {
      reportError('Could not create the project.')(err)
    }
  }

  /** Explorer folder click hook: a top-level (or nested) folder belongs to whichever
   *  canvas owns it — switch the dock to that canvas. No-op for folders outside any
   *  canvas's own tree. */
  function openCanvasForFolder(relPath: string): void {
    const canvasId = canvasIdByFolder.get(relPath.split('/')[0])
    if (canvasId) selectCanvas(canvasId)
  }

  /** Explorer "Rename" on a canvas's own folder — the canvas's id changes along with its
   *  folder (see canvasInstanceRename), so the local instance/active-canvas state needs
   *  to follow it explicitly; nothing else in the renderer knows the old id is gone. */
  async function renameCanvas(id: string, title: string): Promise<void> {
    const updated = await api.canvasInstanceRename(id, title).catch((err: unknown) => {
      reportError('Could not rename the project.')(err)
      return null
    })
    if (!updated) return
    setCanvasInstances((cur) => cur.map((c) => (c.manifest.id === id ? updated : c)))
    setActiveCanvasId((cur) => (cur === id ? updated.manifest.id : cur))
  }

  /** Explorer "Delete canvas". */
  async function deleteCanvas(id: string): Promise<void> {
    // Drop it from the dock first (unmounts its iframe) — deleting out from under a
    // canvas that's still actively displaying its own assets/sidecar is exactly the
    // situation most likely to hit a transient file lock on Windows.
    setActiveCanvasId((cur) => (cur === id ? null : cur))
    try {
      await api.canvasInstanceDelete(id)
    } catch (err) {
      reportError('Could not delete the project.')(err)
      return
    }
    setCanvasInstances((cur) => cur.filter((c) => c.manifest.id !== id))
  }

  /** A fresh screenshot was just cached for a canvas (on switch-away) — patch the matching
   *  card's thumbnail in place so the canvas picker shows it right away, instead of
   *  waiting for the next full instance re-list. */
  function applyThumbnail(canvasId: string, url: string): void {
    const patch = (list: InstalledCanvas[]): InstalledCanvas[] =>
      list.map((c) => (c.manifest.id === canvasId ? { ...c, thumbnailUrl: url } : c))
    setCanvasInstances(patch)
    setCanvases(patch)
  }

  const buildBusy = pendingDesign !== null || Object.values(reviseState).some((s) => s.phase === 'running')
  // Canvas ids with a "Change this canvas" revision in flight — drives the explorer's
  // spinner badge on that canvas's (already real) folder row.
  const revisingCanvasIds = new Set(
    Object.entries(reviseState)
      .filter(([, s]) => s.phase === 'running')
      .map(([id]) => id)
  )

  /** Force the CanvasHost iframe for `id` to remount onto whatever is now in its dist/. */
  function bumpRevision(id: string): void {
    setCanvasRevisions((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }))
  }

  // Bumped when Copilot changes a project's data (or a data change is restored): the canvas
  // reloads to show it, and the History tab re-reads its data changes.
  const [dataHistoryToken, setDataHistoryToken] = useState(0)
  function dataChanged(id: string): void {
    bumpRevision(id)
    setDataHistoryToken((t) => t + 1)
  }

  async function loadVersions(canvasId: string): Promise<void> {
    const info = await api.canvasVersionsGet(canvasId).catch(() => null)
    if (info) setCanvasVersions((v) => ({ ...v, [canvasId]: info }))
  }

  function reportContextProblems(canvasId: string, problems: ContextProblem[]): void {
    setContextProblems((cur) => ({ ...cur, [canvasId]: problems }))
    // Also learns whether the file is now empty, which the panel doesn't report.
    refreshContextStatus(canvasId)
  }

  const refreshContextStatus = useCallback((canvasId: string) => {
    void api
      .canvasContextStatus(canvasId)
      .then((s) => {
        setContextProblems((cur) => ({ ...cur, [canvasId]: s.problems }))
        setContextEmpty((cur) => ({ ...cur, [canvasId]: s.empty }))
        setContextBusy((cur) => ({ ...cur, [canvasId]: s.busy }))
      })
      .catch(() => undefined)
  }, [])

  // The main process tells us when a model call starts/finishes touching a project's
  // context. When it finishes, re-check the file — the call just rewrote part of it.
  useEffect(() => {
    return api.onCanvasContextBusy(({ canvasId, busy }) => {
      setContextBusy((cur) => ({ ...cur, [canvasId]: busy }))
      if (!busy) refreshContextStatus(canvasId)
    })
  }, [refreshContextStatus])

  // Re-check the active project's context.md when it becomes active and whenever the window
  // regains focus — that's how a hand edit made in another editor gets noticed.
  useEffect(() => {
    if (!activeCanvasId) return
    refreshContextStatus(activeCanvasId)
    const onFocus = (): void => refreshContextStatus(activeCanvasId)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [activeCanvasId, refreshContextStatus])

  // Keep the active canvas's version info fresh (drives the version dropdown + the
  // "review this change" banner).
  useEffect(() => {
    if (activeCanvasId) void loadVersions(activeCanvasId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCanvasId])

  /** Actually starts a "Design my project" build (the confirm card, if any, has already
   *  been shown/accepted by this point): shows it running in the dock, streams progress
   *  into `pendingDesign`, and on success adds + activates the real project. On failure
   *  the dock keeps the placeholder with `error` set so the user can edit the prompt and
   *  Retry, or delete it. */
  function runDesignBuild(
    title: string,
    description: string,
    apiUrl?: string,
    images?: CanvasDesignImage[],
    opts?: DesignStartOpts & { modelOverride?: AiModelOverride }
  ): void {
    const draftId = pendingDesign?.draftId
    setPendingDesign((d) => ({
      title,
      description,
      apiUrl,
      images,
      alreadyEnhanced: opts?.alreadyEnhanced,
      repo: opts?.repo,
      userRegistration: opts?.userRegistration,
      estimate: d?.estimate ?? null,
      modelOverride: opts?.modelOverride,
      confirmed: true,
      progress: null,
      error: null,
      draftId: d?.draftId
    }))
    const off = api.onCanvasDesignProgress((p) => setPendingDesign((d) => (d ? { ...d, progress: p } : d)))
    api
      .canvasDesignFromPrompt(title, description, apiUrl, images, opts)
      .then((canvas) => {
        off()
        setPendingDesign(null)
        // Its background tasks follow it into the new project, then the draft goes.
        if (draftId) void api.cliDraftPromoted(draftId, canvas.manifest.id).catch(() => undefined)
        // Only take the person to the new project if they're still watching its build;
        // if they went off to work on something else, it just appears in the list.
        if (viewingPendingRef.current) handleInstanceCreated(canvas)
        else {
          setCanvasInstances((cur) => [...cur, canvas])
          refresh()
        }
      })
      .catch((err: unknown) => {
        off()
        // The build checklist's Stop button — a quiet stop, not a failure: no error
        // screen, no Retry, just drop the placeholder (the main process has already
        // deleted whatever partial project it had written).
        if (err instanceof Error && err.message.includes(CANCELLED_MESSAGE)) {
          if (opts?.repo) void api.canvasDiscardRepo(opts.repo.tempId)
          setPendingDesign(null)
          // Anything after it is what OpenRouter charged, or may still charge, for the stopped build.
          const note = ipcErrorMessage(err, '').split(CANCELLED_MESSAGE)[1]?.trim()
          if (note) window.alert(note)
          return
        }
        setPendingDesign((d) => (d ? { ...d, error: ipcErrorMessage(err, 'Could not build the project.') } : d))
      })
  }

  /** "Design my project" from the create modal — the modal has already closed. Shows a
   *  cost/time estimate card in the dock first (fetched with no model call); the actual
   *  build (`runDesignBuild`) only starts once the user proceeds past it, via
   *  `confirmPendingDesign`. The description passed is the enhanced brief the user
   *  reviewed (alreadyEnhanced), plus any attached images. */
  function startDesign(
    title: string,
    description: string,
    apiUrl?: string,
    images?: CanvasDesignImage[],
    opts?: DesignStartOpts
  ): void {
    if (buildBusy) return
    // The build's progress and confirm card live in the canvas area, which Chat mode hides.
    if (workspaceMode === 'chat') changeWorkspaceMode('canvas')
    setViewingPending(true)
    setPendingDesign({
      title,
      description,
      apiUrl,
      images,
      alreadyEnhanced: opts?.alreadyEnhanced,
      repo: opts?.repo,
      userRegistration: opts?.userRegistration,
      estimate: null,
      confirmed: false,
      progress: null,
      error: null
    })
    api
      .canvasEstimateDesignFromPrompt(title, description, apiUrl, undefined, opts?.repo?.tempId)
      .then((estimate) => setPendingDesign((d) => (d && !d.confirmed ? { ...d, estimate } : d)))
      .catch(() => {
        // No estimate available (e.g. no API key configured yet) — the confirm card
        // falls back to a plain Proceed with no numbers; the real build call below
        // surfaces that error properly once the user tries to proceed anyway.
      })
  }

  /** "Continue to pre-flight" on a CLI draft: its reviewed brief goes the way "Design my project"
   *  does — the estimate card first, then the build. The draft stays until that build succeeds. */
  function buildFromDraft(draftId: string, title: string, prompt: string): void {
    if (buildBusy) return
    setOpenDraftId(null)
    startDesign(title, prompt, undefined, undefined, { alreadyEnhanced: true })
    setPendingDesign((d) => (d ? { ...d, draftId } : d))
  }

  function discardDraft(id: string): void {
    setOpenDraftId(null)
    setCliDrafts((cur) => cur.filter((d) => d.id !== id))
    void api.cliDraftRemove(id).catch(() => undefined)
  }

  /** "Proceed" on the pending build's cost/time confirm card — starts the real build.
   *  `modelOverride` is whatever the card's provider+model picker landed on (undefined
   *  if the user never touched it, meaning "use the default"). */
  function confirmPendingDesign(modelOverride?: AiModelOverride): void {
    const pending = pendingDesign
    if (!pending || pending.confirmed) return
    runDesignBuild(pending.title, pending.description, pending.apiUrl, pending.images, {
      alreadyEnhanced: pending.alreadyEnhanced,
      repo: pending.repo,
      userRegistration: pending.userRegistration,
      modelOverride
    })
  }

  /** The build checklist's red Stop button — asks the main process to cancel the build
   *  in flight (and delete whatever it had already written). The pending placeholder
   *  itself clears once that build's promise rejects with `CANCELLED_MESSAGE`, in
   *  `runDesignBuild`'s catch — not here, so the checklist stays visible (mid-stop, not
   *  gone) until the cancellation is actually confirmed. */
  /** Dismissing the pending placeholder (cancel on the confirm card, or Delete after a failure)
   *  also deletes a "From a public repo" build's temp clone — nothing will use it now. */
  function dismissPendingDesign(): void {
    if (pendingDesign?.repo) void api.canvasDiscardRepo(pendingDesign.repo.tempId)
    setPendingDesign(null)
    setViewingPending(false)
  }

  function cancelPendingDesign(): void {
    if (!pendingDesign?.confirmed) return
    void api.canvasCancelDesign()
  }

  /** "Retry" on a failed build, with a prompt the user may have edited in the dock. Goes
   *  straight back to building — the user already confirmed the cost once for this
   *  placeholder, retrying isn't a new spend decision. Keeps the original
   *  alreadyEnhanced/images/modelOverride — re-running the enhancer would rewrite an
   *  edit the user just made on purpose, and a retry isn't a new model decision either. */
  function retryDesign(description: string): void {
    const pending = pendingDesign
    if (!pending || Object.values(reviseState).some((s) => s.phase === 'running')) return
    runDesignBuild(pending.title, description.trim() || pending.description, pending.apiUrl, pending.images, {
      alreadyEnhanced: pending.alreadyEnhanced,
      repo: pending.repo,
      userRegistration: pending.userRegistration,
      modelOverride: pending.modelOverride
    })
  }

  /** "Change this canvas" — runs in the background; the result is a staged candidate the
   *  user reviews (accept/reject) via the dock banner. `opts.refinePrompt` mirrors the
   *  popover's checkbox: off sends the raw instruction without the enhancement pass. */
  function startRevise(canvasId: string, instruction: string, opts?: { refinePrompt?: boolean; modelOverride?: AiModelOverride; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }): void {
    if (buildBusy) return
    // Building or changing the UI from Chat mode: switch to Chat + Canvas so the
    // person sees the canvas take shape (Copilot carries on in its right-hand drawer).
    if (workspaceMode === 'chat') {
      changeWorkspaceMode('canvas')
      openRightPanel('copilot')
    }
    setReviseState((s) => ({ ...s, [canvasId]: { phase: 'running', progress: null, instruction } }))
    const off = api.onCanvasDesignProgress((p) =>
      setReviseState((s) => (s[canvasId] ? { ...s, [canvasId]: { ...s[canvasId], progress: p } } : s))
    )
    api
      .canvasReviseFromPrompt(canvasId, instruction, opts)
      .then(() => {
        off()
        setReviseState((s) => {
          const next = { ...s }
          delete next[canvasId]
          return next
        })
        refresh()
        void loadVersions(canvasId)
        bumpRevision(canvasId)
      })
      .catch((err: unknown) => {
        off()
        setReviseState((s) => ({
          ...s,
          [canvasId]: { phase: 'error', progress: null, error: ipcErrorMessage(err, 'Change failed.'), instruction }
        }))
      })
  }

  function dismissRevise(canvasId: string): void {
    setReviseState((s) => {
      const next = { ...s }
      delete next[canvasId]
      return next
    })
  }

  async function resolveCandidate(canvasId: string, accept: boolean): Promise<void> {
    await api.canvasCandidateResolve(canvasId, accept).catch(reportError('Could not apply that.'))
    // The build came from a Chat proposal: close that turn too, whichever Accept / Reject button
    // was used (the banner over the canvas or the one in Chat) — or Chat stays locked on it.
    const turnId = confirmedTurns[canvasId]
    if (turnId) {
      await api.canvasCopilotFinalizeProposal(canvasId, turnId, accept ? 'applied' : 'rejected').catch(() => undefined)
      setConfirmedTurn(canvasId, null)
    }
    refresh()
    await loadVersions(canvasId)
    bumpRevision(canvasId)
  }

  async function switchVersion(canvasId: string, n: number): Promise<void> {
    await api.canvasVersionSetCurrent(canvasId, n).catch(reportError('Could not switch version.'))
    refresh()
    await loadVersions(canvasId)
    bumpRevision(canvasId)
  }

  async function deleteVersionsFrom(canvasId: string, n: number): Promise<void> {
    await api.canvasVersionDeleteFrom(canvasId, n).catch(reportError('Could not delete versions.'))
    refresh()
    await loadVersions(canvasId)
    bumpRevision(canvasId)
  }

  function changeWorkspaceMode(next: WorkspaceMode): void {
    // A manual choice wins over an in-flight canvas-content lookup.
    workspaceSelection.current++
    setWorkspaceMode(next)
    void api.vaultSetSettings({ workspaceMode: next, codeMode: undefined })
    if (next !== 'canvas') {
      setPickMode(false)
      setPickResult(null)
    }
    if (next !== 'chat' && rightPanel === null) {
      setRightPanel('copilot')
      void api.vaultSetSettings({ rightPanel: 'copilot' })
    }
  }

  function openCodeFile(relPath: string): void {
    setCodeTabs((tabs) => (tabs.includes(relPath) ? tabs : [...tabs, relPath]))
    setActiveCodeTab(relPath)
  }

  function closeCodeTab(relPath: string): void {
    const idx = codeTabs.indexOf(relPath)
    if (idx === -1) return
    const remaining = codeTabs.filter((p) => p !== relPath)
    setCodeTabs(remaining)
    // Closing the tab in front moves to its neighbour, or back to the project when it was the last.
    setActiveCodeTab((cur) => (cur === relPath ? (remaining[Math.min(idx, remaining.length - 1)] ?? null) : cur))
  }

  function selectPanel(panel: SidebarPanel): void {
    if (!sidebarCollapsed && sidebarPanel === panel) {
      setSidebarCollapsed(true)
      return
    }
    setSidebarCollapsed(false)
    setSidebarPanel(panel)
  }

  function resizeSidebar(w: number): void {
    const frac = clampFrac(w / layoutAvail)
    setSidebarFrac(frac)
    void api.vaultSetSettings({ sidebarFrac: frac })
  }

  function resizeCanvasDock(w: number): void {
    const frac = clampFrac(w / layoutAvail)
    setCanvasFrac(frac)
    void api.vaultSetSettings({ canvasFrac: frac })
  }

  /** Clicking the already-active tab collapses the right panel to just the rail — same
   *  convention the left sidebar's Files/Search tabs use. */
  function selectRightPanel(panel: RightPanel): void {
    setRightPanel((cur) => {
      const next = cur === panel ? null : panel
      void api.vaultSetSettings({ rightPanel: next })
      return next
    })
  }

  /** The X button every drawer's header now has — always collapses the right sidebar
   *  back to just the rail, regardless of which drawer is open (unlike selectRightPanel,
   *  which only closes on a repeat click of the same tab). */
  function closeRightPanel(): void {
    setRightPanel(null)
    void api.vaultSetSettings({ rightPanel: null })
  }

  /** Force-opens a right-sidebar drawer (never toggles it closed) — used by entry
   *  points that mean "take me there" rather than "toggle this tab": the left rail's
   *  gear button and every "Change in Settings → AI" link (now "open the AI Models
   *  drawer"), both of which used to open the Settings modal. */
  function openRightPanel(panel: RightPanel): void {
    setRightPanel(panel)
    void api.vaultSetSettings({ rightPanel: panel })
  }

  function openAndFocusChat(): void {
    openRightPanel('copilot')
    setChatFocusRequest((request) => request + 1)
  }

  async function pickMoveDestination(dest: string): Promise<void> {
    if (!moveRequest) return
    const { relPath, isFolder } = moveRequest
    setMoveRequest(null)
    const name = baseName(relPath)
    const newPath = dest ? `${dest}/${name}` : name
    if (newPath !== relPath) await api.vaultMovePath(relPath, newPath, isFolder).catch(reportError('Could not move it.'))
  }

  return (
    <div ref={shellRef} style={{ height: '100%', display: 'flex' }}>
      <ProjectNotices />
      <IconRail activePanel={sidebarPanel} sidebarCollapsed={sidebarCollapsed} onSelectPanel={selectPanel} />

      <Sidebar
        vault={vault}
        collapsed={sidebarCollapsed}
        width={sidebarWidth}
        onResize={resizeSidebar}
        panelTitle={PANEL_TITLE[sidebarPanel]}
        onSwitchVault={onSwitchVault}
        onPickVault={onPickVault}
        onCloseVault={onCloseVault}
      >
        <FileExplorer
            vaultAbsPath={vault.path}
            folders={folders}
            codeFiles={codeFiles}
            activeCodePath={activeCodeTab}
            onOpenCodeFile={openCodeFile}
            canvasFolders={canvasIdByFolder}
            allowProjectCreation
            pendingDesignTitle={pendingDesign?.title}
            pendingDesignFailed={!!pendingDesign?.error}
            pendingDesignActive={viewingPending}
            onOpenPendingDesign={() => setViewingPending(true)}
            cliDrafts={cliDrafts.filter((d) => d.id !== pendingDesign?.draftId)}
            onOpenCliDraft={setOpenDraftId}
            revisingCanvasIds={revisingCanvasIds}
            onCanvasCreated={handleInstanceCreated}
            onCreateProject={() => void createBlankProject()}
            onOpenFolder={openCanvasForFolder}
            onMoveRequest={(relPath, isFolder) => setMoveRequest({ relPath, isFolder })}
            onRenameCanvas={(id, title) => void renameCanvas(id, title)}
            onDeleteCanvas={(id) => void deleteCanvas(id)}
          />
      </Sidebar>

      <div
        style={{
          display: workspaceMode === 'chat' ? 'flex' : 'none',
          flex: 1,
          minWidth: 0,
          height: '100%',
          overflow: 'hidden'
        }}
      >
        <div style={{ flex: '1 1 50%', minWidth: 0, height: '100%', display: 'flex' }}>
          <CopilotPanel
            activeCanvas={activeCanvas}
            activeVersions={activeCanvasId ? (canvasVersions[activeCanvasId] ?? null) : null}
            activeReviseState={activeCanvasId ? (reviseState[activeCanvasId] ?? null) : null}
            buildBusy={buildBusy}
            onStartRevise={startRevise}
            onDismissRevise={dismissRevise}
            onResolveCandidate={(id, accept) => resolveCandidate(id, accept)}
            showCanvasPicker={workspaceMode === 'canvas'}
            chatMode={workspaceMode === 'chat'}
            confirmedTurnId={activeCanvasId ? (confirmedTurns[activeCanvasId] ?? null) : null}
            onConfirmedTurnChange={setConfirmedTurn}
            active={workspaceMode === 'chat'}
            pickResult={pickResult}
            onProjectSettingsChanged={refresh}
            onDataChanged={dataChanged}
            onRenameProject={renameCanvas}
            onChatActivity={reportChatActivity}
            onSaveAsSkill={(draft) => { setSkillDraft(draft); openRightPanel('skills') }}
          />
        </div>
        {/* Chat mode's file editor: an opened file shows beside the conversation. */}
        {workspaceMode === 'chat' && activeCodeTab && codeTabs.includes(activeCodeTab) && (
          <ChatFilePane
            tabs={codeTabs}
            activeTab={activeCodeTab}
            refreshToken={changeToken}
            onSelectTab={setActiveCodeTab}
            onCloseTab={closeCodeTab}
            onHide={() => setActiveCodeTab(null)}
          />
        )}
      </div>

      <div
        style={{
          display: workspaceMode === 'chat' ? 'none' : 'flex',
          flex: 1,
          minWidth: 0,
          height: '100%',
          overflow: 'hidden'
        }}
      >
      <CanvasDock
        canvases={allCanvases}
        pickableCanvases={canvasInstances}
        activeCanvasId={activeCanvasId}
        changeToken={changeToken}
        width={canvasWidth}
        otherPanelsWidth={44 + (sidebarCollapsed ? 0 : sidebarWidth) + RIGHT_RAIL_WIDTH}
        contentPanelOpen={rightPanel !== null}
        chatOpen={rightPanel === 'copilot'}
        onOpenChat={openAndFocusChat}
        onResize={resizeCanvasDock}
        onSelectCanvas={selectCanvas}
        pickMode={pickMode}
        onPicked={(label) => setPickResult({ label, token: Date.now() })}
        onCreateProject={() => void createBlankProject()}
        onDeleteCanvas={(id) => void deleteCanvas(id)}
        onThumbnailCaptured={applyThumbnail}
        revisions={canvasRevisions}
        buildBusy={buildBusy}
        pendingDesign={viewingPending ? pendingDesign : null}
        onDismissPendingDesign={dismissPendingDesign}
        onConfirmPendingDesign={confirmPendingDesign}
        onCancelPendingDesign={cancelPendingDesign}
        onRetryDesign={retryDesign}
        activeVersions={activeCanvasId ? (canvasVersions[activeCanvasId] ?? null) : null}
        activeReviseState={activeCanvasId ? (reviseState[activeCanvasId] ?? null) : null}
        onDismissRevise={dismissRevise}
        onResolveCandidate={(id, accept) => void resolveCandidate(id, accept)}
        onRefreshCanvases={refresh}
        codeTabs={codeTabs}
        activeCodeTab={activeCodeTab}
        onSelectCodeTab={setActiveCodeTab}
        onCloseCodeTab={closeCodeTab}
      />

      {/* Canvas ↔ right-panel divider — its own flex child so it stays put even if the
          row is squeezed, rather than riding on a panel's border which can get clipped. */}
      <div style={{ width: 1, flexShrink: 0, background: 'var(--border)' }} />
      </div>

      {workspaceMode === 'chat' && rightPanel !== null && rightPanel !== 'copilot' && <div style={{ width: 1, flexShrink: 0, background: 'var(--border)' }} />}

      {rightPanel !== null && (
        <div
          style={{
            display: workspaceMode === 'chat' && rightPanel === 'copilot' ? 'none' : 'block',
            width: rightPanelWidth,
            minWidth: rightPanelWidth,
            height: '100%',
            overflow: 'hidden'
          }}
        >
          {viewingPending && pendingDesign && PROJECT_PANELS.includes(rightPanel) ? (
            <DrawerShell icon="cpu" title={pendingDesign.title} onClose={closeRightPanel}>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.55, margin: 0 }}>
                {pendingDesign.error
                  ? 'This project’s build failed. Retry or delete it in the canvas area.'
                  : 'This project is still being built. Its Copilot and settings are available once it’s done. You can keep working on other projects meanwhile.'}
              </p>
            </DrawerShell>
          ) : rightPanel === 'copilot' ? (
            <CopilotPanel
              activeCanvas={activeCanvas}
              activeVersions={activeCanvasId ? (canvasVersions[activeCanvasId] ?? null) : null}
              activeReviseState={activeCanvasId ? (reviseState[activeCanvasId] ?? null) : null}
              buildBusy={buildBusy}
              onStartRevise={startRevise}
              onDismissRevise={dismissRevise}
              onResolveCandidate={(id, accept) => resolveCandidate(id, accept)}
              showCanvasPicker={workspaceMode === 'canvas'}
              chatMode={workspaceMode === 'chat'}
              confirmedTurnId={activeCanvasId ? (confirmedTurns[activeCanvasId] ?? null) : null}
              onConfirmedTurnChange={setConfirmedTurn}
              active={workspaceMode !== 'chat'}
              focusRequest={chatFocusRequest}
              pickResult={pickResult}
              onProjectSettingsChanged={refresh}
              onDataChanged={dataChanged}
              onRenameProject={renameCanvas}
              onChatActivity={reportChatActivity}
              onSaveAsSkill={(draft) => { setSkillDraft(draft); openRightPanel('skills') }}
              onClose={closeRightPanel}
            />
          ) : rightPanel === 'context' ? (
            <ContextPanel
              activeCanvas={activeCanvas}
              busy={activeCanvasId ? !!contextBusy[activeCanvasId] : false}
              onProblemsChange={reportContextProblems}
              onClose={closeRightPanel}
            />
          ) : rightPanel === 'database' ? (
            <DatabasePanel activeCanvas={activeCanvas} onOpenSettings={() => openRightPanel('project-settings')} onClose={closeRightPanel} />
          ) : rightPanel === 'project-settings' ? (
            <ProjectSettingsPanel activeCanvas={activeCanvas} onChanged={refresh} onClose={closeRightPanel} />
          ) : rightPanel === 'history' ? (
            <VersionHistoryPanel
              activeCanvas={activeCanvas}
              activeVersions={activeCanvasId ? (canvasVersions[activeCanvasId] ?? null) : null}
              onSwitchVersion={(id, n) => void switchVersion(id, n)}
              onDeleteVersionsFrom={(id, n) => void deleteVersionsFrom(id, n)}
              dataHistoryToken={dataHistoryToken}
              onDataRestored={dataChanged}
              onClose={closeRightPanel}
            />
          ) : rightPanel === 'token-usage' ? (
            <TokenUsagePanel onClose={closeRightPanel} />
          ) : rightPanel === 'ai-models' ? (
            <AiModelsPanel onClose={closeRightPanel} />
          ) : rightPanel === 'plugins' ? (
            <PluginsPanel onClose={closeRightPanel} />
          ) : rightPanel === 'skills' ? (
            <SkillsPanel initialDraft={skillDraft} onClose={() => { setSkillDraft(null); closeRightPanel() }} />
          ) : rightPanel === 'tasks' ? (
            <TasksPanel activeCanvas={activeCanvas} drafts={cliDrafts} onClose={closeRightPanel} />
          ) : rightPanel === 'backups' ? (
            <BackupsPanel
              onImport={() => setImportOpen(true)}
              onClose={closeRightPanel}
            />
          ) : rightPanel === 'updates' ? (
            <UpdatesPanel onClose={closeRightPanel} />
          ) : (
            <SupportPanel onClose={closeRightPanel} />
          )}
        </div>
      )}

      <RightIconRail
        activePanel={rightPanel}
        onSelectPanel={selectRightPanel}
        workspaceMode={workspaceMode}
        onWorkspaceModeChange={changeWorkspaceMode}
        contextProblem={activeCanvasId && !contextEmpty[activeCanvasId] ? contextProblems[activeCanvasId]?.find((p) => !p.warning) : undefined}
        contextWarning={activeCanvasId && !contextEmpty[activeCanvasId] ? contextProblems[activeCanvasId]?.find((p) => p.warning) : undefined}
        contextEmpty={!!activeCanvasId && !!contextEmpty[activeCanvasId]}
        hasProject={!!activeCanvas && !activeCanvas.missingType}
        showDatabase={!!activeCanvas?.userRegistration}
        needsAttention={
          !!activeCanvasId &&
          (!!canvasVersions[activeCanvasId]?.candidate || reviseState[activeCanvasId]?.phase === 'error')
        }
        onCloseVault={onCloseVault}
      />

      {importOpen && <ImportModal canvasId={activeCanvas?.manifest.id ?? null} onClose={() => setImportOpen(false)} />}

      {openDraft && (
        <CliDraftModal
          key={openDraft.id}
          draft={openDraft}
          designBusy={buildBusy}
          onBuild={(title, prompt) => buildFromDraft(openDraft.id, title, prompt)}
          onDiscard={() => discardDraft(openDraft.id)}
          onClose={() => setOpenDraftId(null)}
        />
      )}
      {moveRequest && (
        <FolderPickerModal folders={folders} itemLabel={baseName(moveRequest.relPath)} onPick={(dest) => void pickMoveDestination(dest)} onClose={() => setMoveRequest(null)} />
      )}
    </div>
  )
}
