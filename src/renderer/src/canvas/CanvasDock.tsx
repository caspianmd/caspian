import { WaterWave } from '../components/WaterWave'
import { useEffect, useRef, useState } from 'react'
import type { CanvasPage, InstalledCanvas } from '@shared/types'
import { parseMissingTool, type AiModelOverride, type CanvasVersionsInfo } from '@shared/ipc'
import type { PendingDesign, ReviseState } from '../pages/AppShell'
import { CanvasHost } from '../canvas-host/CanvasHost'
import { CanvasPickerModal } from '../components/CanvasPickerModal'
import { designProgressLabel, designProgressFraction } from '../components/CreateCanvasModal'
import { BuildConfirmCard, StepChecklist } from './buildEstimateUi'
import { Icon } from '../components/icons'
import { MissingToolHelp } from '../components/MissingToolHelp'
import { ErrorText } from '../components/ErrorText'
import { BackendControl } from './BackendControl'
import { CodeView } from '../workspace/CodeView'
import { HEADER_HEIGHT } from '../layoutConstants'
import { api } from '../lib/api'
import { isEmptyProjectCanvas } from '@shared/workspaceMode'
import { EmptyProjectCanvas } from './EmptyProjectCanvas'

interface CanvasDockProps {
  canvases: InstalledCanvas[]
  /** `canvases` minus the bare, un-instantiated canvas types — those aren't something a
   *  user should ever pick or see as "a canvas" (an image-anchor/model-viewer one in
   *  particular can't even load an asset once picked, since that only happens at
   *  creation time now). Used for the picker and the dock's empty state; `canvases`
   *  itself is kept around for resolving `activeCanvasId`, in case it's ever a bare
   *  type id from old/migrated data. */
  pickableCanvases: InstalledCanvas[]
  activeCanvasId: string | null
  changeToken: number
  width: number
  /** Width already spent on the left icon rail + sidebar + the fixed right icon rail —
   *  used to cap how far the dock can be dragged right, so a sliver of the right-hand
   *  panel always survives. */
  otherPanelsWidth: number
  /** Whether the right-hand panel (Copilot/History/… — see RightIconRail) is open —
   *  purely cosmetic here: hides this dock's own resize handle when there's nothing
   *  beside it to resize against. */
  contentPanelOpen: boolean
  chatOpen: boolean
  onOpenChat: () => void
  onResize: (width: number) => void
  onSelectCanvas: (id: string) => void
  /** See CanvasHost's `pickMode`/`onPicked` — forwarded straight through. */
  pickMode?: boolean
  onPicked?: (label: string) => void
  onCreateProject: () => void
  onDeleteCanvas: (canvasId: string) => void
  onThumbnailCaptured: (canvasId: string, url: string) => void
  /** Per-canvas remount counter — bumped after any version/candidate change so the
   *  CanvasHost iframe reloads onto whatever is now in dist/. */
  revisions: Record<string, number>
  /** A design or revise is already running — new ones are blocked while true. */
  buildBusy: boolean
  pendingDesign: PendingDesign | null
  onDismissPendingDesign: () => void
  /** "Proceed" on the pending build's cost/time confirm card — starts the real build.
   *  `modelOverride` is whatever the card's provider+model picker landed on. */
  onConfirmPendingDesign: (modelOverride?: AiModelOverride) => void
  /** The build checklist's red Stop button. */
  onCancelPendingDesign: () => void
  /** Re-run a failed build with a (possibly edited) prompt from the error view. */
  onRetryDesign: (description: string) => void
  /** Callback to refresh canvas list after approval changes */
  onRefreshCanvases?: () => void
  /** Version + pending-candidate status for the active canvas (null for non-AI ones) —
   *  only used here to show the "Applying…" / "Change failed" / "Reviewing" status strip
   *  above the canvas; the actual chat + version list live in CopilotPanel /
   *  VersionHistoryPanel now. */
  activeVersions: CanvasVersionsInfo | null
  activeReviseState: ReviseState | null
  onDismissRevise: (canvasId: string) => void
  onResolveCandidate: (canvasId: string, accept: boolean) => void
  /** Relative paths of the code files opened as tabs, in tab order. */
  codeTabs: string[]
  /** The code tab in front, or null when the canvas itself is. */
  activeCodeTab: string | null
  onSelectCodeTab: (relPath: string | null) => void
  onCloseCodeTab: (relPath: string) => void
}

const MIN_WIDTH = 300
/** Kept free for the right-hand panel (Copilot/History/…) no matter how far the dock
 *  is dragged right. Matches AppShell's PANEL_MIN_PX. */
const MIN_PANEL_SPACE = 240

/** Left-docked canvas panel — a "Select canvas" button opens a modal listing every
 *  installed canvas; the dock itself is resizable and collapsible. Shows a status strip
 *  above the canvas while a change is applying/failed/awaiting review; the actual
 *  "Change this canvas" chat and version list live in the right-hand Copilot / Version
 *  history panels now (see RightIconRail, CopilotPanel, VersionHistoryPanel). */
export function CanvasDock(props: CanvasDockProps): JSX.Element {
  const {
    canvases,
    pickableCanvases,
    activeCanvasId,
    changeToken,
    width,
    otherPanelsWidth,
    contentPanelOpen,
    onResize,
    onSelectCanvas,
    pickMode,
    onPicked,
    onCreateProject,
    onDeleteCanvas,
    onThumbnailCaptured,
    revisions,
    buildBusy,
    pendingDesign,
    onDismissPendingDesign,
    onConfirmPendingDesign,
    onCancelPendingDesign,
    onRetryDesign,
    activeVersions,
    activeReviseState,
    onDismissRevise,
    onResolveCandidate,
    onRefreshCanvases,
    codeTabs,
    activeCodeTab,
    onSelectCodeTab,
    onCloseCodeTab
  } = props

  const [showPicker, setShowPicker] = useState(false)
  const dragging = useRef(false)

  const activeCanvas = canvases.find((c) => c.manifest.id === activeCanvasId) ?? null
  // While a "Design my canvas" build is running (or failed), the dock is showing that
  // canvas, so the selector reads its title, not the previously-active canvas's.
  const dockName = pendingDesign ? pendingDesign.title : (activeCanvas?.manifest.name ?? 'Select project')
  const candidate = activeVersions?.candidate ?? null
  const revising = activeReviseState?.phase === 'running'
  // The canvas stays mounted (just hidden) behind a code tab — unmounting its iframe would
  // reload the project and drop whatever state the user had in it.
  const showCode = activeCodeTab !== null && codeTabs.includes(activeCodeTab)

  // Page picker: only for a project with more than one page.
  const pages = activeCanvas?.manifest.pages ?? []
  const [currentPageId, setCurrentPageId] = useState<string | null>(null)
  const [pageRequest, setPageRequest] = useState<{ file: string; token: number } | null>(null)
  useEffect(() => {
    setCurrentPageId(null)
    setPageRequest(null)
  }, [activeCanvasId])

  function startResize(e: React.MouseEvent): void {
    e.preventDefault()
    dragging.current = true
    const startX = e.clientX
    const startWidth = width
    function onMove(ev: MouseEvent): void {
      if (!dragging.current) return
      const maxWidth = Math.max(MIN_WIDTH, window.innerWidth - otherPanelsWidth - MIN_PANEL_SPACE)
      const next = Math.min(maxWidth, Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)))
      onResize(next)
    }
    function onUp(): void {
      dragging.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div
      style={{ width, minWidth: width, height: '100%', background: 'var(--bg-surface)', display: 'flex', flexDirection: 'column', position: 'relative' }}
    >
      {contentPanelOpen && (
        <div onMouseDown={startResize} style={{ position: 'absolute', top: 0, right: -3, width: 6, height: '100%', cursor: 'col-resize', zIndex: 10 }} />
      )}

      <div
        className="drag-region"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: HEADER_HEIGHT,
          boxSizing: 'border-box',
          padding: '0 10px 0 14px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-surface)',
          flexShrink: 0
        }}
      >
        <button
          onClick={() => setShowPicker(true)}
          className="btn btn-ghost focus-ring"
          title={dockName}
          style={{
            flexShrink: 0,
            minWidth: 0,
            maxWidth: 280,
            gap: 6,
            fontSize: 13,
            padding: '5px 8px',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-soft)'
          }}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 7, overflow: 'hidden', minWidth: 0 }}>
            <Icon name="layers" size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
              {dockName}
            </span>
          </span>
          <Icon name="chevron-down" size={13} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
        </button>

        {codeTabs.length > 0 && (
          <div className="scroll-region" style={{ display: 'flex', alignSelf: 'stretch', alignItems: 'stretch', overflowX: 'auto', overflowY: 'hidden', minWidth: 0 }}>
            <DockTab label="Project" icon="layers" active={!showCode} onClick={() => onSelectCodeTab(null)} />
            {codeTabs.map((relPath) => (
              <DockTab
                key={relPath}
                label={relPath.split('/').pop() ?? relPath}
                title={relPath}
                icon="code"
                active={showCode && relPath === activeCodeTab}
                onClick={() => onSelectCodeTab(relPath)}
                onClose={() => onCloseCodeTab(relPath)}
              />
            ))}
          </div>
        )}

        {/* Empty stretch = draggable window region across the rest of the header. */}
        <div style={{ flex: 1, alignSelf: 'stretch' }} />

        {/* Both: an approval outlives a backend the project later drops (approvals only ever grow). */}
        {activeCanvas && !pendingDesign && activeCanvas.manifest.capabilities.includes('backend') && activeCanvas.approvedCapabilities.includes('backend') && (
          <BackendControl canvasId={activeCanvas.manifest.id} />
        )}
      </div>

      {activeCanvas && !pendingDesign && !showCode && pages.length > 1 && (
        <PageBar pages={pages} currentPageId={currentPageId} onPick={(file) => setPageRequest({ file, token: Date.now() })} />
      )}

      {showCode && activeCodeTab && (
        <div style={{ flex: 1, minHeight: 0, background: 'var(--bg-deep)' }}>
          <CodeView key={activeCodeTab} relPath={activeCodeTab} refreshToken={changeToken} />
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, display: showCode ? 'none' : 'flex', flexDirection: 'column' }}>
        {pendingDesign ? (
          <BuildingPlaceholder
            pending={pendingDesign}
            onDismiss={onDismissPendingDesign}
            onConfirm={onConfirmPendingDesign}
            onCancel={onCancelPendingDesign}
            onRetry={onRetryDesign}
          />
        ) : activeCanvas ? (
          <>
            {revising && (
              <Strip tone="info" spinner>
                Applying your change… {designProgressLabel(activeReviseState?.progress ?? null)}
              </Strip>
            )}
            {!revising && activeReviseState?.phase === 'error' && (
              <Strip tone="danger" action={{ label: 'Dismiss', onClick: () => onDismissRevise(activeCanvas.manifest.id) }}>
                Change failed: {activeReviseState.error}
              </Strip>
            )}
            {!revising && candidate && (
              <Strip
                tone="review"
                actions={[
                  { label: 'Reject', onClick: () => onResolveCandidate(activeCanvas.manifest.id, false) },
                  { label: 'Accept', primary: true, onClick: () => onResolveCandidate(activeCanvas.manifest.id, true) }
                ]}
              >
                Reviewing a proposed change. Try it, then accept or reject.
              </Strip>
            )}
            <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
              <CanvasHost
                key={`${activeCanvas.manifest.id}:${revisions[activeCanvas.manifest.id] ?? 0}`}
                canvasId={activeCanvas.manifest.id}
                canvasName={activeCanvas.manifest.name}
                entryUrl={activeCanvas.entryUrl}
                approvedCapabilities={activeCanvas.approvedCapabilities}
                pickMode={pickMode}
                onPicked={onPicked}
                onThumbnailCaptured={onThumbnailCaptured}
                pageRequest={pageRequest}
                onPageChange={setCurrentPageId}
              />
              {activeVersions && isEmptyProjectCanvas(activeCanvas.manifest.id, activeVersions) && (
                <EmptyProjectCanvas chatOpen={props.chatOpen} onOpenChat={props.onOpenChat} />
              )}
              {revising && (
                // While a change is applied, the canvas underneath is about to be replaced:
                // blur it and block clicks, so nobody works in a page that's on its way out.
                <div
                  role="status"
                  aria-live="polite"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 5,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 12,
                    backdropFilter: 'blur(6px)',
                    WebkitBackdropFilter: 'blur(6px)',
                    background: 'color-mix(in srgb, var(--bg-deep) 45%, transparent)',
                    cursor: 'progress'
                  }}
                >
                  <div className="caspian-spinner" style={{ width: 28, height: 28 }} />
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>Updating canvas, please wait...</div>
                </div>
              )}
            </div>
          </>
        ) : (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, color: 'var(--text-faint)', fontSize: 13, padding: 20, textAlign: 'center' }}>
            <span>{pickableCanvases.length === 0 ? 'No projects yet.' : 'Pick a project to get started.'}</span>
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-primary" onClick={onCreateProject}>
                <Icon name="plus" size={14} />
                Create a new project
              </button>
              <button className="btn btn-ghost" onClick={() => setShowPicker(true)}>
                <Icon name="layers" size={14} />
                Select a project
              </button>
            </div>
          </div>
        )}
      </div>

      {showPicker && (
        <CanvasPickerModal
          canvases={pickableCanvases}
          activeCanvasId={activeCanvasId}
          onPick={(id) => {
            setShowPicker(false)
            onSelectCanvas(id)
          }}
          onClose={() => setShowPicker(false)}
          onCreateProject={() => { setShowPicker(false); onCreateProject() }}
          onDeleteCanvas={onDeleteCanvas}
          onApproveCanvas={(canvasId) => {
            void api.canvasApprove(canvasId).then(() => {
              // Refresh the canvas list to show updated approval status
              onRefreshCanvases?.()
            })
          }}
        />
      )}

    </div>
  )
}

/** One tab in the dock header — the project view, or an open code file. */
export function DockTab({
  label,
  title,
  icon,
  active,
  onClick,
  onClose
}: {
  label: string
  title?: string
  icon: 'layers' | 'code'
  active: boolean
  onClick: () => void
  onClose?: () => void
}): JSX.Element {
  return (
    <div
      role="button"
      aria-pressed={active}
      title={title ?? label}
      onClick={onClick}
      onAuxClick={(e) => {
        if (e.button === 1 && onClose) onClose()
      }}
      className="focus-ring tab-bar-item"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        padding: '0 8px 0 12px',
        fontSize: 13,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        maxWidth: 200,
        flexShrink: 0,
        color: active ? 'var(--text)' : 'var(--text-faint)',
        background: active ? 'var(--bg-elevated)' : 'transparent',
        borderRight: '1px solid var(--border-soft)',
        borderTop: active ? '2px solid var(--cyan)' : '2px solid transparent'
      }}
    >
      <Icon name={icon} size={13} style={{ color: active ? 'var(--cyan-bright)' : 'var(--text-faint)' }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      {onClose && (
        <span
          role="button"
          title="Close"
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          style={{ display: 'flex', padding: 2, borderRadius: 4, color: 'var(--text-faint)' }}
        >
          <Icon name="close" size={12} />
        </span>
      )}
    </div>
  )
}

function BuildingPlaceholder({
  pending,
  onDismiss,
  onConfirm,
  onCancel,
  onRetry
}: {
  pending: PendingDesign
  onDismiss: () => void
  onConfirm: (modelOverride?: AiModelOverride) => void
  onCancel: () => void
  onRetry: (description: string) => void
}): JSX.Element {
  // Seeded once (during the progress phase) so the failed prompt is pre-filled and
  // editable when the error view appears.
  const [prompt, setPrompt] = useState(pending.description)

  // Before the real build fires: a cost/time estimate card the user proceeds past (or
  // cancels) — mirrors Copilot's own "confirm before spending" proposal card. `estimate`
  // fills in a moment after the placeholder appears (it's a local heuristic, no model
  // call), so this can render before it's ready.
  if (!pending.confirmed) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <BuildConfirmCard
          title={`Build “${pending.title}”?`}
          initialEstimate={pending.estimate}
          fetchEstimate={(override) =>
            api.canvasEstimateDesignFromPrompt(pending.title, pending.description, pending.apiUrl, override, pending.repo?.tempId)
          }
          onCancel={onDismiss}
          onConfirm={onConfirm}
        />
      </div>
    )
  }

  if (pending.error) {
    return (
      <div className="scroll-region" style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          padding: 24,
          width: '100%',
          maxWidth: 440,
          // auto margins centre the form when it's short and let it scroll from the top when it's tall
          margin: 'auto',
          boxSizing: 'border-box'
        }}
      >
        {(() => {
          const missing = parseMissingTool(pending.error)
          return missing.tool ? (
            <MissingToolHelp tool={missing.tool} message={missing.message} />
          ) : (
            <ErrorText message={pending.error} maxHeight="40vh" fontSize={13} />
          )
        })()}
        <label style={{ fontSize: 12, color: 'var(--text-faint)' }}>Prompt for this build</label>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={5}
          spellCheck={false}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            color: 'var(--text)',
            fontSize: 13,
            fontFamily: 'inherit',
            padding: '8px 10px',
            outline: 'none',
            resize: 'vertical'
          }}
        />
        {pending.apiUrl && (
          <div style={{ fontSize: 11, color: 'var(--text-faint)', wordBreak: 'break-all' }}>
            Built around API: {pending.apiUrl}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
          <button className="btn btn-primary" disabled={!prompt.trim()} onClick={() => onRetry(prompt.trim())}>
            Retry
          </button>
          <button className="btn btn-ghost" onClick={onDismiss}>
            Delete this Project
          </button>
        </div>
      </div>
      </div>
    )
  }
  const parts = pending.progress?.parts
  if (parts?.length) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <StepChecklist title={`Building “${pending.title}”`} parts={parts} activeChars={pending.progress?.chars} onCancel={onCancel} />
      </div>
    )
  }
  const frac = designProgressFraction(pending.progress)
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
      <WaterWave compact />
      <div style={{ fontSize: 14, fontWeight: 600 }}>Bringing your idea to life</div>
      <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>{designProgressLabel(pending.progress)}</div>
      <div style={{ width: 220, height: 5, borderRadius: 3, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
        <div style={{ width: `${frac * 100}%`, height: '100%', background: 'var(--cyan-bright)', transition: 'width 300ms ease' }} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-faint)', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        “{pending.title}”
      </div>
    </div>
  )
}

type StripAction = { label: string; onClick: () => void; primary?: boolean }

function Strip({
  tone,
  spinner,
  action,
  actions,
  children
}: {
  tone: 'info' | 'danger' | 'review'
  spinner?: boolean
  action?: StripAction
  actions?: StripAction[]
  children: React.ReactNode
}): JSX.Element {
  const bg = tone === 'danger' ? 'var(--danger-glow, rgba(248,113,113,0.12))' : 'var(--cyan-glow)'
  const fg = tone === 'danger' ? 'var(--danger)' : 'var(--text)'
  const all = actions ?? (action ? [action] : [])
  return (
    <div
      style={{
        display: 'flex',
        alignItems: tone === 'danger' ? 'flex-start' : 'center',
        gap: 8,
        padding: '7px 10px',
        fontSize: 12,
        background: bg,
        color: fg,
        borderBottom: '1px solid var(--border-soft)',
        flexShrink: 0
      }}
    >
      {spinner && <div className="caspian-spinner" style={{ width: 12, height: 12, flexShrink: 0 }} />}
      <span className="scroll-region" style={{ flex: 1, minWidth: 0, maxHeight: 120, overflowY: 'auto', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', userSelect: 'text' }}>{children}</span>
      {all.map((a) => (
        <button
          key={a.label}
          className={a.primary ? 'btn btn-primary' : 'btn btn-ghost'}
          onClick={a.onClick}
          style={{ flexShrink: 0, padding: '3px 10px', fontSize: 12 }}
        >
          {a.label}
        </button>
      ))}
    </div>
  )
}

/** The page row under the dock header, shown for a project with more than one page: one
 *  tab per page, following whichever page is showing (however it got there). Picking one
 *  navigates the canvas to it; a sign-in-only page still goes through the sign-in check. */
function PageBar({
  pages,
  currentPageId,
  onPick
}: {
  pages: CanvasPage[]
  currentPageId: string | null
  onPick: (file: string) => void
}): JSX.Element {
  return (
    <div
      role="tablist"
      aria-label="Project pages"
      className="scroll-region"
      style={{
        display: 'flex',
        alignItems: 'stretch',
        height: 32,
        flexShrink: 0,
        overflowX: 'auto',
        overflowY: 'hidden',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)'
      }}
    >
      {pages.map((p) => {
        const active = p.id === currentPageId
        return (
          <div
            key={p.id}
            role="tab"
            aria-selected={active}
            tabIndex={0}
            title={p.requiresAuth ? `${p.title} (only for signed-in people)` : p.signIn ? `${p.title} (sign-in page)` : p.title}
            onClick={() => onPick(p.file)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onPick(p.file)
              }
            }}
            className="focus-ring tab-bar-item"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 12px',
              fontSize: 12.5,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              flexShrink: 0,
              color: active ? 'var(--text)' : 'var(--text-faint)',
              background: active ? 'var(--bg-elevated)' : 'transparent',
              borderRight: '1px solid var(--border-soft)',
              borderBottom: active ? '2px solid var(--cyan)' : '2px solid transparent'
            }}
          >
            {p.requiresAuth && <Icon name="lock" size={12} style={{ color: active ? 'var(--cyan-bright)' : 'var(--text-faint)' }} />}
            <span>{p.title}</span>
          </div>
        )
      })}
      {currentPageId === 'sign-in' && (
        <div
          role="tab"
          aria-selected
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '0 12px',
            fontSize: 12.5,
            whiteSpace: 'nowrap',
            color: 'var(--text)',
            background: 'var(--bg-elevated)',
            borderBottom: '2px solid var(--cyan)'
          }}
        >
          Sign in
        </div>
      )}
    </div>
  )
}
