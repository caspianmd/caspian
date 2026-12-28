import { useEffect, useRef, useState } from 'react'
import type { InstalledCanvas } from '@shared/types'
import type { AiModelOverride, CanvasBuildEstimate, CanvasChatFile, CanvasDesignImage, CanvasPick, CanvasVersionsInfo, CopilotChatMessage, CopilotDataQuery, CopilotTaskAction, RouteTier } from '@shared/ipc'
import type { ReviseState } from '../pages/AppShell'
import { Icon } from '../components/icons'
import { DrawerHeader } from '../panels/DrawerHeader'
import { designProgressLabel } from '../components/CreateCanvasModal'
import { BuildConfirmCard, EstimateRow, RouteOptionsCard, StepChecklist } from './buildEstimateUi'
import { LocalAgentPicker } from './LocalAgentPicker'
import { api } from '../lib/api'
import { skillDraftFromWorkflow } from '@shared/skillWorkflow'
import { ipcErrorMessage } from '../lib/reportError'
import { ChatMarkdown } from './ChatMarkdown'
import { ArtefactList } from './ArtefactList'
import { PluginRequestCards } from './PluginRequestCard'
import { VideoRequestCard } from './VideoRequestCard'

/** The proposal card's own cost/time/steps confirm step — fetches its initial estimate
 *  (no model call, just the same heuristic `canvasEstimateDesignFromPrompt` uses) the
 *  moment a proposal appears, then hands off to the shared `BuildConfirmCard` for the
 *  provider+model picker and live re-estimate, same as "Design my project"'s card. */
function ProposalConfirmCard({
  canvasId,
  instruction,
  suggestedModel,
  suggestedTier,
  unbuilt,
  chatMode,
  onCancel,
  onConfirm
}: {
  canvasId: string
  instruction: string
  suggestedModel?: string
  suggestedTier?: RouteTier
  /** Nothing has been built on this project yet — this proposal builds it from scratch. */
  unbuilt: boolean
  /** Chat mode: offer the best three routes (Fast / Balanced / Capable), like the CLI's
   *  pre-flight, before the full tool+model picker. */
  chatMode: boolean
  onCancel: () => void
  onConfirm: (modelOverride?: AiModelOverride) => void
}): JSX.Element {
  const [custom, setCustom] = useState(false)
  const [initialEstimate, setInitialEstimate] = useState<CanvasBuildEstimate | null>(null)
  useEffect(() => {
    let cancelled = false
    void api
      .canvasEstimateReviseFromPrompt(canvasId, instruction)
      .then((e) => {
        if (!cancelled) setInitialEstimate(e)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId, instruction])

  const title = unbuilt ? 'Shall I build this?' : 'Apply this change?'
  if (chatMode && !custom) {
    return (
      <RouteOptionsCard
        title={title}
        fetchOptions={() => api.canvasBuildRouteOptions(canvasId, instruction, suggestedTier)}
        onCancel={onCancel}
        onConfirm={onConfirm}
        onCustom={() => setCustom(true)}
        confirmLabel="Go ahead"
      />
    )
  }
  return (
    <BuildConfirmCard
      title={title}
      suggestedModel={suggestedModel}
      initialEstimate={initialEstimate}
      fetchEstimate={(override) => api.canvasEstimateReviseFromPrompt(canvasId, instruction, override)}
      onCancel={onCancel}
      onConfirm={onConfirm}
      confirmLabel="Go ahead"
      compact
    />
  )
}

/** The cost/time card on a 'dataQuery' turn: Copilot's queries returned more than it reads
 *  without asking, so answering waits for the person's OK — same card as a change's. */
function DataAnswerConfirmCard({
  canvasId,
  turnId,
  suggestedModel,
  onCancel,
  onConfirm
}: {
  canvasId: string
  turnId: string
  suggestedModel?: string
  onCancel: () => void
  onConfirm: (modelOverride?: AiModelOverride) => void
}): JSX.Element {
  const [initialEstimate, setInitialEstimate] = useState<CanvasBuildEstimate | null>(null)
  useEffect(() => {
    let cancelled = false
    void api
      .canvasCopilotEstimateDataAnswer(canvasId, turnId)
      .then((e) => {
        if (!cancelled) setInitialEstimate(e)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [canvasId, turnId])

  return (
    <BuildConfirmCard
      title="That's a lot of data to read. Answer from it?"
      suggestedModel={suggestedModel}
      initialEstimate={initialEstimate}
      fetchEstimate={(override) => api.canvasCopilotEstimateDataAnswer(canvasId, turnId, override)}
      onCancel={onCancel}
      onConfirm={onConfirm}
      confirmLabel="Answer"
      compact
    />
  )
}

/** The SQL behind a data answer (or a data change, with `write`), folded away under the reply. */
function DataQueriesDetails({ queries, write = false }: { queries: CopilotDataQuery[]; write?: boolean }): JSX.Element {
  const noun = write ? (queries.length === 1 ? 'Statement' : 'statements') : queries.length === 1 ? 'Query' : 'queries'
  return (
    <details style={{ alignSelf: 'flex-start', maxWidth: 'min(90%, 76ch)', fontSize: 10.5, color: 'var(--text-faint)' }}>
      <summary style={{ cursor: 'pointer' }}>
        {queries.length === 1 ? noun : `${queries.length} ${noun}`} {write ? 'that change your data' : 'on your data'}
      </summary>
      {queries.map((q, i) => (
        <pre
          key={i}
          style={{
            margin: '4px 0 0',
            padding: '6px 8px',
            background: 'var(--bg-elevated)',
            border: '1px solid var(--border-soft)',
            borderRadius: 6,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontSize: 10.5
          }}
        >
          {q.source !== 'app' ? `-- ${q.source}\n` : ''}
          {q.sql}
        </pre>
      ))}
    </details>
  )
}

/** The confirm card on a 'dataChange' turn: what the change does, worked out on a copy of the
 *  data — the same card shape as a code change's, but there's no AI call left to pay for. */
function DataChangeConfirmCard({
  preview,
  onCancel,
  onConfirm
}: {
  preview: string[]
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 10,
        textAlign: 'center',
        width: '100%',
        boxSizing: 'border-box',
        border: '1px solid var(--border-soft)',
        borderRadius: 'var(--radius-sm)',
        padding: '12px 14px',
        margin: '2px 0'
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600 }}>Apply this change to your data?</div>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: '100%',
          boxSizing: 'border-box',
          textAlign: 'left',
          border: '1px solid var(--border-soft)',
          borderRadius: 'var(--radius-sm)',
          padding: 10,
          background: 'var(--bg-elevated)'
        }}
      >
        <pre
          style={{
            margin: 0,
            fontSize: 10.5,
            lineHeight: 1.5,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: 'var(--text)',
            maxHeight: 160,
            overflowY: 'auto'
          }}
        >
          {preview.join('\n')}
        </pre>
        <EstimateRow label="Estimated cost" value="None — no AI call" compact />
      </div>
      <div style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>
        Saved in History, where you can restore the data from before it. The project reloads to show it.
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-ghost" onClick={onCancel} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={onConfirm} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Apply
        </button>
      </div>
    </div>
  )
}

const TASK_ACTION_TITLE: Record<CopilotTaskAction['action'], string> = {
  add: 'Add this background task?',
  edit: 'Change this background task?',
  run: 'Run this task now?',
  stop: 'Stop this run?',
  pause: 'Pause this task?',
  resume: 'Resume this task?',
  done: 'Mark this task done?',
  remove: 'Delete this task?'
}

/** The confirm card on a 'task' turn: what Copilot will do to the project's background tasks
 *  (the `caspian` CLI's). Nothing happens until "Do it". */
function TaskConfirmCard({ action, onCancel, onConfirm }: { action: CopilotTaskAction; onCancel: () => void; onConfirm: () => void }): JSX.Element {
  const rows = [
    action.title && ['Name', action.title],
    action.when && ['When', action.when],
    action.request && ['Does', action.request]
  ].filter((r): r is [string, string] => !!r)
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 10,
        textAlign: 'center',
        width: '100%',
        boxSizing: 'border-box',
        border: '1px solid var(--border-soft)',
        borderRadius: 'var(--radius-sm)',
        padding: '12px 14px',
        margin: '2px 0'
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600 }}>{TASK_ACTION_TITLE[action.action]}</div>
      {rows.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            width: '100%',
            boxSizing: 'border-box',
            textAlign: 'left',
            border: '1px solid var(--border-soft)',
            borderRadius: 'var(--radius-sm)',
            padding: 10,
            background: 'var(--bg-elevated)'
          }}
        >
          {rows.map(([label, value]) => (
            <div key={label} style={{ display: 'flex', gap: 8, fontSize: 11, lineHeight: 1.45 }}>
              <span style={{ color: 'var(--text-faint)', width: 40, flexShrink: 0 }}>{label}</span>
              <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 140, overflowY: 'auto' }}>{value}</span>
            </div>
          ))}
        </div>
      )}
      {action.action === 'add' && (
        <div style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>
          Runs in this project's folder in the background, read-only — it reports, it doesn't change the project. The Tasks tab lists it.
        </div>
      )}
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-ghost" onClick={onCancel} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={onConfirm} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Do it
        </button>
      </div>
    </div>
  )
}

interface CopilotPanelProps {
  activeCanvas: InstalledCanvas | null
  activeVersions: CanvasVersionsInfo | null
  activeReviseState: ReviseState | null
  buildBusy: boolean
  onStartRevise: (canvasId: string, instruction: string, opts?: { refinePrompt?: boolean; modelOverride?: AiModelOverride; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }) => void
  onDismissRevise: (canvasId: string) => void
  /** Unlike CanvasDock's fire-and-forget version, this one resolves so Copilot can
   *  finalize the chat turn (applied/rejected) right after. */
  onResolveCandidate: (canvasId: string, accept: boolean) => Promise<void>
  /** Canvas marking is a No-code builder feature, hidden in Chat and Code IDE. */
  showCanvasPicker: boolean
  /** The full-width Chat workspace mode: proposals offer the CLI-style best-three routes. */
  chatMode?: boolean
  /** The proposal whose build is running or under review, per project — held by AppShell so the
   *  Chat-mode panel and the drawer's panel (two instances) agree after a mode switch. */
  confirmedTurnId: string | null
  onConfirmedTurnChange: (canvasId: string, turnId: string | null) => void
  /** This instance is the one on screen — only it finalizes a failed build's turn. */
  active: boolean
  /** Explicit requests to focus the composer after the drawer opens. */
  focusRequest?: number
  /** The latest thing the user marked, if any — `token` changes on every report (even a
   *  repeat of the same label), which is what the effect below keys on to append it to
   *  the accumulating chip list exactly once. */
  pickResult: { label: string; token: number } | null
  /** A project setting changed from here (User registration turned on with the person's OK). */
  onProjectSettingsChanged: () => void
  /** Copilot changed this project's data — reload the canvas and the History tab. */
  onDataChanged: (canvasId: string) => void
  onRenameProject?: (canvasId: string, title: string) => Promise<void>
  onChatActivity?: (canvasId: string, active: boolean) => void
  onSaveAsSkill?: (draft: { id: string; content: string }) => void
  onClose?: () => void
}

/** "Change this canvas", promoted from a popover into its own persistent chat panel —
 *  Copilot's own space beside the canvas, open by default, not an overlay. Every message
 *  is first classified as a QUESTION (answered directly, nothing built — asking about a
 *  canvas should never cost a rebuild) or a CHANGE (Copilot proposes a short plan and
 *  waits for the user to confirm it before building anything, so a misunderstood request
 *  doesn't burn a build for nothing). Confirming still goes through the exact same
 *  staged-candidate pipeline as before (`onStartRevise` → a pending candidate the user
 *  tries, then accepts or rejects here) — so every change Copilot makes still lands in
 *  version history exactly like its precursor did. The whole transcript is persisted in
 *  this canvas's own folder (see main/canvas/copilotChat.ts) and reloaded on switch. */
export function CopilotPanel({
  activeCanvas,
  activeVersions,
  activeReviseState,
  buildBusy,
  onStartRevise,
  onDismissRevise,
  onResolveCandidate,
  showCanvasPicker,
  chatMode = false,
  confirmedTurnId,
  onConfirmedTurnChange,
  active,
  focusRequest = 0,
  pickResult,
  onProjectSettingsChanged,
  onDataChanged,
  onRenameProject,
  onChatActivity,
  onSaveAsSkill,
  onClose
}: CopilotPanelProps): JSX.Element {
  const canvasId = activeCanvas?.manifest.id ?? null
  const canRevise = !!activeCanvas?.revisable

  const [chat, setChat] = useState<CopilotChatMessage[]>([])
  const [loadingChat, setLoadingChat] = useState(false)
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const lastFocusRequest = useRef(0)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [images, setImages] = useState<CanvasDesignImage[]>([])
  const [files, setFiles] = useState<CanvasChatFile[]>([])
  const [cameraEnabled, setCameraEnabled] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)
  // On by default: a quick, cheap-model pass cleans up the message and picks how big a
  // described change is before the real (often pricier) model sees it — see
  // `askAboutCanvas`'s doc comment. Remembered in app prefs (`copilotRefinePrompt`).
  const [refinePrompt, setRefinePrompt] = useState(true)
  useEffect(() => {
    void api
      .appGetPrefs()
      .then((p) => { setRefinePrompt(p.copilotRefinePrompt); setCameraEnabled(p.plugins.camera) })
      .catch(() => undefined)
  }, [])
  function changeRefinePrompt(next: boolean): void {
    setRefinePrompt(next)
    void api.appSetPrefs({ copilotRefinePrompt: next }).catch(() => undefined)
  }
  // Everything marked with the pencil since the last send — the user can mark several
  // things in a row before writing their message. Cleared on send and on canvas switch.
  const [picks, setPicks] = useState<(CanvasPick & { token: number })[]>([])
  const lastPickToken = useRef<number | null>(null)
  // Waiting on the "Refine prompt" pass itself (canvasCopilotRefine), before the review
  // card below even exists.
  const [refining, setRefining] = useState(false)
  // The "Refine prompt" pass's own review step, shown once it returns — session-local,
  // never persisted: only whatever the user ultimately picks here (refined, edited, or
  // their original wording) becomes the actual chat message sent to `canvasCopilotAsk`.
  const [refineReview, setRefineReview] = useState<{
    original: string
    edited: string
    picks: (CanvasPick & { token: number })[]
    images: CanvasDesignImage[]
    files: CanvasChatFile[]
  } | null>(null)
  // The proposal turn the user just hit "Build it" on — kept locally (not persisted)
  // just long enough to know which chat message to finalize once the build settles.
  const setConfirmedTurnId = (id: string | null): void => {
    if (canvasId) onConfirmedTurnChange(canvasId, id)
  }
  // The message just sent, shown in the chat straight away while Copilot refines or answers it —
  // the saved turn replaces it once the reply lands (main saves both sides only then).
  const [pendingUser, setPendingUser] = useState<{ text: string; pickedLabels?: string[]; attachmentNames?: string[] } | null>(null)
  // Set by the Stop button beside the spinner, so the turn's rejection reads as a stop, not an error.
  const stopRequested = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  const candidate = activeVersions?.candidate ?? null
  const revising = activeReviseState?.phase === 'running'
  const failed = activeReviseState?.phase === 'error'
  const editingOld = !!activeVersions && !candidate && activeVersions.current < activeVersions.count
  // A blank project with nothing built yet (same rule as isUnbuiltProject in designCanvas.ts):
  // its proposal builds the UI from scratch, so it reads "build", not "change".
  const unbuilt = !!canvasId && canvasId.startsWith('blank-project__') && !!activeVersions && activeVersions.count <= 1 && !candidate
  const pendingProposal = [...chat].reverse().find((m) => m.kind === 'proposal') ?? null
  // Also a 'task' suggestion: like a data change, it waits for Do it / Cancel before the chat goes on.
  const pendingDataQuery = [...chat].reverse().find((m) => m.kind === 'dataQuery' || m.kind === 'dataChange' || m.kind === 'task') ?? null
  useEffect(() => {
    if (canvasId) onChatActivity?.(canvasId, !!text.trim() || asking || refining || !!refineReview)
  }, [canvasId, text, asking, refining, refineReview, onChatActivity])
  useEffect(() => {
    if (!showCanvasPicker) setPicks([])
  }, [showCanvasPicker])
  // A confirmed 'dataQuery' turn being answered, or 'dataChange' being applied, right now.
  const [answeringTurnId, setAnsweringTurnId] = useState<string | null>(null)

  async function reloadChat(): Promise<void> {
    if (!canvasId) return
    setChat(await api.canvasCopilotChatGet(canvasId))
  }

  useEffect(() => {
    setChat([])
    setPendingUser(null)
    setAnsweringTurnId(null)
    setAskError(null)
    setText('')
    setRenameOpen(false)
    setRenameValue(activeCanvas?.manifest.name ?? '')
    setPicks([])
    setImages([])
    setFiles([])
    if (!canvasId) return
    let cancelled = false
    setLoadingChat(true)
    void api
      .canvasCopilotChatGet(canvasId)
      .then((list) => {
        if (!cancelled) setChat(list)
      })
      .finally(() => {
        if (!cancelled) setLoadingChat(false)
      })
    return () => {
      cancelled = true
    }
  }, [canvasId])

  // Copilot's summary after a build or an accepted change lands a moment later, from main.
  useEffect(() => {
    if (!canvasId) return
    return api.onCopilotChatChanged((e) => {
      if (e.canvasId === canvasId) void reloadChat().catch(() => undefined)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [chat, asking, revising, candidate, pendingUser, answeringTurnId])

  // Every fresh pickResult (new token) becomes one more chip — never replaces the list,
  // since the user can mark several things before writing their message.
  useEffect(() => {
    if (!pickResult || pickResult.token === lastPickToken.current) return
    lastPickToken.current = pickResult.token
    setPicks((cur) => [...cur, { label: pickResult.label, token: pickResult.token }])
  }, [pickResult])

  // A confirmed build failed outright (never even staged a candidate to review) — finalize
  // that chat turn as an error and clear the top status strip, automatically, the moment it
  // happens (nothing for the user to click to make this land in history).
  const prevRevisingRef = useRef(false)
  useEffect(() => {
    const wasRevising = prevRevisingRef.current
    prevRevisingRef.current = revising
    if (!wasRevising || revising || !canvasId || !confirmedTurnId || !active) return
    if (activeReviseState?.phase === 'error') {
      const message = activeReviseState.error
      void api
        .canvasCopilotFinalizeProposal(canvasId, confirmedTurnId, 'error', message)
        .then(() => {
          setConfirmedTurnId(null)
          onDismissRevise(canvasId)
          return reloadChat()
        })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revising])

  /** The actual chat turn — classifies `finalText` as a question or a change and, for a
   *  change, shows the "Apply this change?" (or, on a blank project, "Shall I build this?") proposal. Always sent with `refinePrompt:
   *  false`: either the checkbox was off to begin with, or the refine review step
   *  already ran and this is whatever the user decided to go with, so there's nothing
   *  left to refine. */
  async function sendFinal(finalText: string, sentPicks: (CanvasPick & { token: number })[], sentImages = images, sentFiles = files): Promise<void> {
    if (!canvasId) return
    stopRequested.current = false
    setPendingUser({ text: finalText, pickedLabels: labelsOf(sentPicks), attachmentNames: [...sentImages.map((i) => i.name || 'Image'), ...sentFiles.map((f) => f.name)] })
    setAsking(true)
    setAskError(null)
    try {
      const { userMessage, assistantMessage } = await api.canvasCopilotAsk(canvasId, finalText, {
        refinePrompt: false,
        picks: sentPicks.map(({ label }) => ({ label })),
        images: sentImages,
        files: sentFiles
      })
      setChat((cur) => [...cur, userMessage, assistantMessage])
    } catch (err) {
      if (!stopRequested.current) setAskError(ipcErrorMessage(err, 'Could not reach the model.'))
      // Back in the composer (stopped or failed), ready to edit and send again.
      setText(finalText)
      setPicks(sentPicks)
      setImages(sentImages)
      setFiles(sentFiles)
    } finally {
      setPendingUser(null)
      setAsking(false)
    }
  }

  /** The × beside the spinner: stops the refine or ask turn in flight. */
  function stopTurn(): void {
    if (!canvasId) return
    stopRequested.current = true
    void api.canvasCopilotCancel(canvasId).catch(() => undefined)
  }

  async function send(): Promise<void> {
    if (!canvasId || asking || revising || pendingProposal || pendingDataQuery || refining || refineReview) return
    const trimmed = text.trim() || 'Please review the attached items in the context of this project.'
    if (!text.trim() && images.length === 0 && files.length === 0) return
    const sentPicks = picks
    const sentImages = images
    const sentFiles = files
    setText('')
    setPicks([])
    setImages([])
    setFiles([])
    setAskError(null)

    if (!refinePrompt) {
      await sendFinal(trimmed, sentPicks, sentImages, sentFiles)
      return
    }

    stopRequested.current = false
    setPendingUser({ text: trimmed, pickedLabels: labelsOf(sentPicks), attachmentNames: [...sentImages.map((i) => i.name || 'Image'), ...sentFiles.map((f) => f.name)] })
    setRefining(true)
    try {
      const { refined } = await api.canvasCopilotRefine(
        canvasId,
        trimmed,
        sentPicks.map(({ label }) => ({ label })),
        sentImages,
        sentFiles
      )
      setRefineReview({ original: trimmed, edited: refined, picks: sentPicks, images: sentImages, files: sentFiles })
    } catch (err) {
      if (!stopRequested.current) setAskError(ipcErrorMessage(err, 'Could not refine the prompt.'))
      setText(trimmed)
      setPicks(sentPicks)
      setImages(sentImages)
      setFiles(sentFiles)
    } finally {
      setPendingUser(null)
      setRefining(false)
    }
  }

  /** "Use refined prompt" on the review card — sends the (possibly hand-edited) rewrite. */
  function acceptRefined(): void {
    if (!refineReview) return
    const finalText = refineReview.edited.trim()
    const sentPicks = refineReview.picks
    setRefineReview(null)
    if (!finalText) return
    void sendFinal(finalText, sentPicks, refineReview.images, refineReview.files)
  }

  /** "Use original prompt" — discards the rewrite and sends exactly what was typed. */
  function useOriginalPrompt(): void {
    if (!refineReview) return
    void sendFinal(refineReview.original, refineReview.picks, refineReview.images, refineReview.files)
    setRefineReview(null)
  }

  /** Abandons this turn entirely — back to an empty composer, nothing sent. */
  function cancelRefineReview(): void {
    if (!refineReview) return
    setText(refineReview.original)
    setPicks(refineReview.picks)
    setImages(refineReview.images)
    setFiles(refineReview.files)
    setRefineReview(null)
  }

  function confirmProposal(msg: CopilotChatMessage, modelOverride?: AiModelOverride): void {
    if (!canvasId || !msg.instruction) return
    setConfirmedTurnId(msg.id)
    // The plan the user just confirmed IS the instruction — skip the separate
    // prompt-refinement pass, it would just be re-interpreting something already settled.
    // `modelOverride` is whatever the proposal's own confirm card picker landed on.
    onStartRevise(canvasId, msg.instruction, { refinePrompt: false, modelOverride, images: msg.images, files: msg.files })
  }

  async function addAttachments(list: FileList | null): Promise<void> {
    if (!list) return
    const nextImages = [...images]
    const nextFiles = [...files]
    for (const file of Array.from(list)) {
      if (file.type.startsWith('image/')) {
        if (file.size > 5 * 1024 * 1024) { setAskError(`${file.name} is over the 5 MB image limit.`); continue }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error(`Could not read ${file.name}.`))
          reader.readAsDataURL(file)
        })
        nextImages.push({ data: dataUrl.split(',')[1] ?? '', mediaType: file.type, name: file.name })
      } else {
        if (file.size > 200 * 1024) { setAskError(`${file.name} is over the 200 KB text file limit.`); continue }
        try { nextFiles.push({ name: file.name, text: await file.text() }) }
        catch { setAskError(`Could not read ${file.name}.`) }
      }
    }
    setImages(nextImages)
    setFiles(nextFiles)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  /** The person's own click on the proposal's "Turn on User registration" — Copilot only asks. */
  async function enableUserRegistration(id: string): Promise<void> {
    await api.projectSettingsSet(id, { userRegistration: true })
    onProjectSettingsChanged()
  }

  /** "Answer" on a 'dataQuery' card: re-runs the lookup and answers; the message becomes the answer. */
  async function answerFromData(msg: CopilotChatMessage, modelOverride?: AiModelOverride): Promise<void> {
    if (!canvasId) return
    stopRequested.current = false
    setAnsweringTurnId(msg.id)
    setAskError(null)
    try {
      const answered = await api.canvasCopilotAnswerFromData(canvasId, msg.id, modelOverride)
      setChat((cur) => cur.map((m) => (m.id === answered.id ? answered : m)))
    } catch (err) {
      if (!stopRequested.current) setAskError(ipcErrorMessage(err, 'Could not answer from the data.'))
    } finally {
      setAnsweringTurnId(null)
    }
  }

  /** "Apply" on a 'dataChange' card. */
  async function applyDataChange(msg: CopilotChatMessage): Promise<void> {
    if (!canvasId) return
    setAnsweringTurnId(msg.id)
    setAskError(null)
    try {
      const done = await api.canvasCopilotApplyDataChange(canvasId, msg.id)
      setChat((cur) => cur.map((m) => (m.id === done.id ? done : m)))
      if (done.kind === 'applied') onDataChanged(canvasId)
    } catch (err) {
      setAskError(ipcErrorMessage(err, 'Could not change the data.'))
    } finally {
      setAnsweringTurnId(null)
    }
  }

  /** "Do it" on a 'task' card. */
  async function applyTask(msg: CopilotChatMessage): Promise<void> {
    if (!canvasId) return
    setAnsweringTurnId(msg.id)
    setAskError(null)
    try {
      const done = await api.canvasCopilotApplyTask(canvasId, msg.id)
      setChat((cur) => cur.map((m) => (m.id === done.id ? done : m)))
    } catch (err) {
      setAskError(ipcErrorMessage(err, 'Could not do that.'))
    } finally {
      setAnsweringTurnId(null)
    }
  }

  async function dismissProposal(msg: CopilotChatMessage): Promise<void> {
    if (!canvasId) return
    await api.canvasCopilotDismissProposal(canvasId, msg.id)
    await reloadChat()
  }

  async function resolveCandidate(accept: boolean): Promise<void> {
    if (!canvasId) return
    // The app closes the proposal's chat turn (AppShell.resolveCandidate), for either Accept button.
    await onResolveCandidate(canvasId, accept)
    await reloadChat()
  }

  async function saveProjectName(): Promise<void> {
    if (!canvasId || !onRenameProject || !renameValue.trim() || renameBusy) return
    setRenameBusy(true)
    try {
      await onRenameProject(canvasId, renameValue.trim())
      setRenameOpen(false)
    } finally {
      setRenameBusy(false)
    }
  }

  const inputDisabled = !canvasId || asking || revising || !!pendingProposal || !!pendingDataQuery || refining || !!refineReview
  useEffect(() => {
    if (!active || !focusRequest || lastFocusRequest.current === focusRequest || inputDisabled) return
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
      lastFocusRequest.current = focusRequest
    })
    return () => cancelAnimationFrame(frame)
  }, [active, focusRequest, inputDisabled, canvasId])

  return (
    // flex/minWidth: in Chat mode this sits in a flex row and must fill it — otherwise an empty
    // chat shrinks to its one-line hint and leaves a gap before the right rail.
    <div style={{ height: '100%', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon="message" title="Chat" onClose={onClose} />

      <div
        ref={scrollRef}
        className="scroll-region"
        style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        {!activeCanvas ? (
          <EmptyNote>Pick a project to chat about it.</EmptyNote>
        ) : !canRevise ? (
          <EmptyNote>This project can't be changed with AI, but you can still ask about it.</EmptyNote>
        ) : loadingChat ? (
          <EmptyNote>Loading…</EmptyNote>
        ) : (
          <>
            {chat.length === 0 && (
              <EmptyNote>
                Ask a question, or describe a change — Copilot proposes what it'll do first, and only builds once
                you confirm.
              </EmptyNote>
            )}

            {chat.map((msg, messageIndex) => {
              const skillDraft = msg.kind === 'answer' ? skillDraftFromWorkflow(msg.workflow) : null
              if (msg.role === 'user') {
                return (
                  <UserBubble key={msg.id} pickedLabels={msg.pickedLabels} attachmentNames={msg.attachmentNames}>
                    {msg.text}
                  </UserBubble>
                )
              }

              if (msg.kind === 'proposal') {
                const isPending = msg.id === pendingProposal?.id
                const isConfirmed = msg.id === confirmedTurnId
                return (
                  <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <AssistantLine tone="review">
                      <ChatMarkdown text={msg.text} />
                    </AssistantLine>
                    {isPending && !isConfirmed && canvasId && msg.needsUserRegistration && (
                      <UserRegistrationAsk
                        enabled={!!activeCanvas?.userRegistration}
                        onEnable={() => enableUserRegistration(canvasId)}
                      />
                    )}
                    {isPending && !isConfirmed && canvasId && msg.instruction && (
                      <ProposalConfirmCard
                        canvasId={canvasId}
                        instruction={msg.instruction}
                        suggestedModel={msg.suggestedModel}
                        suggestedTier={msg.suggestedTier}
                        unbuilt={unbuilt}
                        chatMode={chatMode}
                        onCancel={() => void dismissProposal(msg)}
                        onConfirm={(override) => confirmProposal(msg, override)}
                      />
                    )}
                    {isConfirmed && revising && activeReviseState?.progress?.parts?.length ? (
                      <StepChecklist
                        title={unbuilt ? 'Building your project' : 'Applying your change'}
                        parts={activeReviseState.progress.parts}
                        activeChars={activeReviseState.progress.chars}
                        onCancel={() => void api.canvasCancelDesign()}
                        compact
                      />
                    ) : (
                      isConfirmed &&
                      revising && (
                        <AssistantLine spinner>
                          {unbuilt ? 'Building your project…' : 'Applying your change…'} {designProgressLabel(activeReviseState?.progress ?? null)}
                        </AssistantLine>
                      )
                    )}
                    {isConfirmed && !revising && failed && (
                      <AssistantLine tone="danger">Change failed: {activeReviseState?.error}</AssistantLine>
                    )}
                    {isConfirmed && !revising && candidate && (
                      <>
                        <AssistantLine>Reviewing this change — try it, then accept or reject.</AssistantLine>
                        {editingOld && activeVersions && (
                          <div style={{ fontSize: 10.5, color: 'var(--warning)', lineHeight: 1.5 }}>
                            You're on v{activeVersions.current}. Accepting will discard v{activeVersions.current + 1}
                            {activeVersions.count > activeVersions.current + 1 ? `–v${activeVersions.count}` : ''}.
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className="btn btn-ghost"
                            style={{ fontSize: 11, padding: '3px 10px' }}
                            onClick={() => void resolveCandidate(false)}
                          >
                            Reject
                          </button>
                          <button
                            className="btn btn-primary"
                            style={{ fontSize: 11, padding: '3px 10px' }}
                            onClick={() => void resolveCandidate(true)}
                          >
                            Accept
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              }

              if (msg.kind === 'dataChange') {
                return (
                  <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <AssistantLine tone="review">
                      <ChatMarkdown text={msg.text} />
                    </AssistantLine>
                    {msg.dataWrites?.length ? <DataQueriesDetails queries={msg.dataWrites} write /> : null}
                    {msg.id === answeringTurnId ? (
                      <AssistantLine spinner>Changing the data…</AssistantLine>
                    ) : (
                      msg.id === pendingDataQuery?.id && (
                        <DataChangeConfirmCard
                          preview={msg.dataPreview ?? []}
                          onCancel={() => void dismissProposal(msg)}
                          onConfirm={() => void applyDataChange(msg)}
                        />
                      )
                    )}
                  </div>
                )
              }

              if (msg.kind === 'media' && msg.media && canvasId) {
                return (
                  <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <AssistantLine>
                      <ChatMarkdown text={msg.text} />
                    </AssistantLine>
                    <VideoRequestCard
                      canvasId={canvasId}
                      turnId={msg.id}
                      job={msg.media}
                      onStarted={() => void reloadChat()}
                      onSkip={() => void dismissProposal(msg)}
                    />
                  </div>
                )
              }

              if (msg.kind === 'task' && msg.taskAction) {
                return (
                  <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <AssistantLine tone="review">
                      <ChatMarkdown text={msg.text} />
                    </AssistantLine>
                    {msg.id === answeringTurnId ? (
                      <AssistantLine spinner>Working on it…</AssistantLine>
                    ) : (
                      msg.id === pendingDataQuery?.id && (
                        <TaskConfirmCard action={msg.taskAction} onCancel={() => void dismissProposal(msg)} onConfirm={() => void applyTask(msg)} />
                      )
                    )}
                  </div>
                )
              }

              if (msg.kind === 'dataQuery') {
                const answering = msg.id === answeringTurnId
                return (
                  <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <AssistantLine tone="review">
                      <ChatMarkdown text={msg.text} />
                    </AssistantLine>
                    {msg.dataQueries?.length ? <DataQueriesDetails queries={msg.dataQueries} /> : null}
                    {answering ? (
                      <AssistantLine spinner onStop={stopTurn}>
                        Reading the results…
                      </AssistantLine>
                    ) : (
                      canvasId &&
                      msg.id === pendingDataQuery?.id && (
                        <DataAnswerConfirmCard
                          canvasId={canvasId}
                          turnId={msg.id}
                          suggestedModel={msg.suggestedModel}
                          onCancel={() => void dismissProposal(msg)}
                          onConfirm={(override) => void answerFromData(msg, override)}
                        />
                      )
                    )}
                  </div>
                )
              }

              return (
                <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <AssistantLine icon={msg.kind === 'applied' ? 'check' : undefined} tone={msg.kind === 'error' ? 'danger' : undefined}>
                    <ChatMarkdown text={msg.text} />
                  </AssistantLine>
                  {msg.kind === 'summary' && onRenameProject && canvasId && (
                    renameOpen ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') void saveProjectName(); if (e.key === 'Escape') setRenameOpen(false) }}
                          aria-label="Project name"
                          style={{ flex: 1, minWidth: 0, background: 'var(--bg-elevated)', color: 'var(--text)', border: '1px solid var(--cyan-deep)', borderRadius: 5, padding: '5px 7px', font: 'inherit' }}
                        />
                        <button className="btn btn-primary" disabled={renameBusy || !renameValue.trim()} onClick={() => void saveProjectName()}>Save</button>
                        <button className="btn btn-ghost" disabled={renameBusy} onClick={() => setRenameOpen(false)}>Cancel</button>
                      </div>
                    ) : (
                      <button className="btn btn-ghost" style={{ alignSelf: 'flex-start', fontSize: 11, padding: '3px 8px' }} onClick={() => { setRenameValue(activeCanvas?.manifest.name ?? ''); setRenameOpen(true) }}>
                        Rename project
                      </button>
                    )
                  )}
                  {skillDraft && onSaveAsSkill && (
                    <button
                      className="btn"
                      style={{ alignSelf: 'flex-start', fontSize: 10.5, padding: '3px 8px' }}
                      onClick={() => onSaveAsSkill(skillDraft)}
                    >Save as skill</button>
                  )}
                  {msg.artefacts?.length && canvasId ? <ArtefactList canvasId={canvasId} artefacts={msg.artefacts} /> : null}
                  {msg.pluginRequests?.length ? (
                    <PluginRequestCards
                      ids={msg.pluginRequests}
                      // Re-sends the question this reply answered, now with the plugin on.
                      onAskAgain={asking || revising ? undefined : () => {
                        const question = [...chat.slice(0, messageIndex)].reverse().find((item) => item.role === 'user')?.text
                        if (question) void sendFinal(question, [], [], [])
                      }}
                    />
                  ) : null}
                  {msg.dataQueries?.length ? <DataQueriesDetails queries={msg.dataQueries} /> : null}
                  {msg.dataWrites?.length ? <DataQueriesDetails queries={msg.dataWrites} write /> : null}
                </div>
              )
            })}

            {pendingUser && (refining || asking) && (
              <UserBubble pickedLabels={pendingUser.pickedLabels} attachmentNames={pendingUser.attachmentNames}>{pendingUser.text}</UserBubble>
            )}

            {refining && (
              <AssistantLine spinner onStop={stopTurn}>
                Refining your prompt…
              </AssistantLine>
            )}

            {refineReview && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <UserBubble>{refineReview.original}</UserBubble>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 10,
                    textAlign: 'center',
                    width: '100%',
                    boxSizing: 'border-box',
                    border: '1px solid var(--border-soft)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '12px 14px',
                    margin: '2px 0'
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600 }}>Refine this prompt?</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-faint)', lineHeight: 1.4 }}>
                    Here's a clearer version — edit it if you like, then pick which to send.
                  </div>
                  <RefineTextarea
                    value={refineReview.edited}
                    onChange={(edited) => setRefineReview((r) => (r ? { ...r, edited } : r))}
                  />
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6 }}>
                    <button
                      className="btn btn-ghost"
                      onClick={cancelRefineReview}
                      style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}
                    >
                      Cancel
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={useOriginalPrompt}
                      style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}
                    >
                      Use original prompt
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={acceptRefined}
                      disabled={!refineReview.edited.trim()}
                      style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}
                    >
                      Use refined prompt
                    </button>
                  </div>
                </div>
              </div>
            )}

            {asking && (
              <AssistantLine spinner onStop={stopTurn}>
                Thinking…
              </AssistantLine>
            )}
          </>
        )}
      </div>

      {activeCanvas && (
        <div style={{ borderTop: '1px solid var(--border)', padding: 18, display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
          {askError && <div style={{ fontSize: 11, color: 'var(--danger)', lineHeight: 1.4 }}>{askError}</div>}
          {pendingProposal && !confirmedTurnId && (
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>Confirm or dismiss the proposed change above to keep chatting.</div>
          )}
          {pendingDataQuery && !answeringTurnId && (
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
              {pendingDataQuery.kind === 'dataChange'
                ? 'Apply or cancel the data change above'
                : pendingDataQuery.kind === 'task'
                  ? 'Confirm or cancel the task suggestion above'
                  : 'Answer or cancel the lookup above'}{' '}
              to keep chatting.
            </div>
          )}
          {buildBusy && !revising && (
            <div style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>A project build is already running. Wait for it to finish.</div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label
              title="Runs your message through a fast model first (with this project's context) to clean it up and pick a well-suited model, before the real reply."
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-faint)', cursor: 'pointer', width: 'fit-content' }}
            >
              <input
                type="checkbox"
                className="caspian-checkbox"
                checked={refinePrompt}
                onChange={(e) => changeRefinePrompt(e.target.checked)}
                style={{ margin: 0 }}
              />
              Refine prompt
            </label>
          </div>
          {showCanvasPicker && picks.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {picks.map((p) => (
                <span
                  key={p.token}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 10.5,
                    color: 'var(--text)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-soft)',
                    borderRadius: 999,
                    padding: '2px 4px 2px 8px'
                  }}
                >
                  {p.label}
                  <button
                    title="Remove"
                    onClick={() => setPicks((cur) => cur.filter((c) => c.token !== p.token))}
                    style={{ display: 'flex', alignItems: 'center', color: 'var(--text-faint)', padding: 2 }}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {(images.length > 0 || files.length > 0) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {[...images.map((item, index) => ({ label: item.name || 'Image', remove: () => setImages((cur) => cur.filter((_, i) => i !== index)) })), ...files.map((item, index) => ({ label: item.name, remove: () => setFiles((cur) => cur.filter((_, i) => i !== index)) }))].map((item, index) => (
                <span key={`${item.label}-${index}`} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, background: 'var(--bg-elevated)', border: '1px solid var(--border-soft)', borderRadius: 999, padding: '2px 4px 2px 8px' }}>
                  {item.label}<button title="Remove attachment" onClick={item.remove} style={{ display: 'flex', padding: 2, color: 'var(--text-faint)' }}><Icon name="close" size={10} /></button>
                </span>
              ))}
            </div>
          )}
          <input ref={fileInputRef} type="file" multiple accept="image/*,.txt,.md,.csv,.json,.html,.css,.js,.jsx,.ts,.tsx,.py,.sql,.yaml,.yml,.xml,.svg" style={{ display: 'none' }} onChange={(e) => void addAttachments(e.currentTarget.files)} />
          <button className="btn focus-ring" disabled={inputDisabled} onClick={() => fileInputRef.current?.click()} style={{ alignSelf: 'flex-start', fontSize: 11, padding: '6px 10px' }}>Attach images or files</button>
          {cameraEnabled && <button className="focus-ring" disabled={inputDisabled} onClick={() => setCameraOpen(true)} style={{ alignSelf: 'flex-start', color: 'var(--text-faint)', fontSize: 11, padding: '3px 0' }}>Take a photo</button>}
          <LocalAgentPicker disabled={inputDisabled} />
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ask a question, or describe a change…"
            rows={3}
            disabled={inputDisabled}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              if (e.metaKey || e.ctrlKey) {
                // Ctrl/⌘+Enter inserts a newline (a textarea doesn't do that on its own).
                e.preventDefault()
                const el = e.currentTarget
                const { selectionStart: start, selectionEnd: end } = el
                const next = text.slice(0, start) + '\n' + text.slice(end)
                setText(next)
                requestAnimationFrame(() => el.setSelectionRange(start + 1, start + 1))
                return
              }
              // Shift+Enter keeps the textarea's own newline; plain Enter sends.
              if (e.shiftKey) return
              e.preventDefault()
              void send()
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text)',
              fontSize: 14,
              lineHeight: 1.65,
              fontFamily: 'inherit',
              padding: '12px 14px',
              outline: 'none',
              resize: 'vertical',
              opacity: inputDisabled ? 0.6 : 1
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>Enter to send · ⌘/Ctrl + Enter for a new line</span>
            <button className="btn btn-primary" disabled={inputDisabled || (!text.trim() && images.length === 0 && files.length === 0)} onClick={() => void send()}>
              Send
            </button>
          </div>
        </div>
      )}
      {cameraOpen && <CameraCaptureDialog onClose={() => setCameraOpen(false)} onCapture={(image) => { setImages((cur) => [...cur, image]); setCameraOpen(false) }} />}
    </div>
  )
}

function CameraCaptureDialog({ onClose, onCapture }: { onClose: () => void; onCapture: (image: CanvasDesignImage) => void }): JSX.Element {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let stream: MediaStream | null = null
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This device does not provide camera access to Caspian.')
      return
    }
    void navigator.mediaDevices.getUserMedia({ video: true, audio: false }).then((next) => {
      stream = next
      if (videoRef.current) videoRef.current.srcObject = next
    }).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not open the camera.'))
    return () => { stream?.getTracks().forEach((track) => track.stop()) }
  }, [])
  function capture(): void {
    const video = videoRef.current
    if (!video || video.videoWidth === 0) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')?.drawImage(video, 0, 0)
    const data = canvas.toDataURL('image/jpeg', 0.88).split(',')[1]
    if (data) onCapture({ data, mediaType: 'image/jpeg', name: `camera-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg` })
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Take a photo" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ width: 'min(760px, 100%)', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <strong style={{ fontSize: 13 }}>Take a photo</strong>
        <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', maxHeight: '65vh', background: 'var(--bg-deep)', borderRadius: 6, objectFit: 'contain' }} />
        {error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!!error} onClick={capture}>Attach photo</button>
        </div>
      </div>
    </div>
  )
}

/** A textarea that grows to fit whatever's typed in it — no internal scrollbar, no
 *  manual drag-resize handle — since the refine-review card's whole point is showing
 *  the rewritten prompt in full, however long it turns out to be. */
function RefineTextarea({ value, onChange }: { value: string; onChange: (next: string) => void }): JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [value])

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{
        width: '100%',
        boxSizing: 'border-box',
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        color: 'var(--text)',
        fontSize: 13,
        fontFamily: 'inherit',
        textAlign: 'left',
        padding: '7px 9px',
        outline: 'none',
        resize: 'none',
        overflow: 'hidden'
      }}
    />
  )
}

function EmptyNote({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div style={{ fontSize: 12, color: 'var(--text-faint)', textAlign: 'center', padding: '20px 10px', lineHeight: 1.5 }}>{children}</div>
  )
}

function UserBubble({ children, pickedLabels, attachmentNames }: { children: React.ReactNode; pickedLabels?: string[]; attachmentNames?: string[] }): JSX.Element {
  return (
    <div style={{ alignSelf: 'flex-end', maxWidth: 'min(90%, 76ch)', display: 'flex', flexDirection: 'column', gap: 4 }}>
      {!!pickedLabels?.length && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' }}>
          {pickedLabels.map((label, i) => (
            <span
              key={i}
              style={{
                fontSize: 10,
                color: 'var(--text-faint)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-soft)',
                borderRadius: 999,
                padding: '2px 7px'
              }}
            >
              📍 {label}
            </span>
          ))}
        </div>
      )}
      {!!attachmentNames?.length && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, justifyContent: 'flex-end' }}>
          {attachmentNames.map((name, i) => <span key={`${name}-${i}`} style={{ fontSize: 10, color: 'var(--text-faint)', background: 'var(--bg-elevated)', border: '1px solid var(--border-soft)', borderRadius: 999, padding: '2px 7px' }}>📎 {name}</span>)}
        </div>
      )}
      <div
        style={{
          background: 'var(--cyan-glow)',
          color: 'var(--text)',
          borderRadius: 'var(--radius-md)',
          padding: '7px 10px',
          fontSize: 14,
          lineHeight: 1.45,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word'
        }}
      >
        {children}
      </div>
    </div>
  )
}

/** Shown on a proposal that needs accounts while the project has User registration off. Copilot
 *  never turns it on by itself: the person's click here is the permission. Proceeding without it
 *  builds the change without accounts. */
function UserRegistrationAsk({ enabled, onEnable }: { enabled: boolean; onEnable: () => Promise<void> }): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <div
      role="note"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '8px 10px',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--cyan-glow)',
        border: '1px solid var(--cyan-deep)',
        fontSize: 11.5,
        lineHeight: 1.5,
        color: 'var(--text)'
      }}
    >
      <span style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
        <Icon name="users" size={13} style={{ flexShrink: 0, marginTop: 2, color: 'var(--cyan-bright)' }} />
        {enabled ? (
          <span>
            <strong>User registration is on.</strong> This change can add accounts and sign-in.
          </span>
        ) : (
          <span>
            <strong>This change needs User registration</strong> so people can create an account and sign in. Copilot
            can turn it on for this project with your OK. You can turn it off any time in Project Settings.
          </span>
        )}
      </span>
      {!enabled && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            className="btn btn-primary"
            style={{ fontSize: 11, padding: '3px 10px' }}
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setError(null)
              onEnable()
                .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not turn it on.'))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? 'Turning on…' : 'Turn on User registration'}
          </button>
          <span style={{ color: 'var(--text-muted)' }}>or proceed without accounts</span>
        </div>
      )}
      {error && <span style={{ color: 'var(--danger)' }}>{error}</span>}
    </div>
  )
}

function AssistantLine({
  children,
  icon,
  spinner,
  onStop,
  tone
}: {
  children: React.ReactNode
  icon?: 'check'
  spinner?: boolean
  /** Shows a × after the text that stops whatever the spinner is waiting on. */
  onStop?: () => void
  tone?: 'danger' | 'review'
}): JSX.Element {
  // A bubble mirroring UserBubble (same size and padding), on the left in a neutral colour.
  return (
    <div
      style={{
        alignSelf: 'flex-start',
        maxWidth: 'min(90%, 76ch)',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        background: 'var(--bg-elevated)',
        border: tone === 'danger' ? '1px solid var(--danger)' : '1px solid var(--border-soft)',
        color: tone === 'danger' ? 'var(--danger)' : 'var(--text)',
        borderRadius: 'var(--radius-md)',
        padding: '11px 14px',
        fontSize: 14,
        lineHeight: 1.65,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word'
      }}
    >
      {spinner && <div className="caspian-spinner" style={{ width: 11, height: 11, flexShrink: 0, marginTop: 3 }} />}
      {icon === 'check' && <Icon name="check" size={12} style={{ flexShrink: 0, marginTop: 3, color: 'var(--cyan-bright)' }} />}
      <span style={{ minWidth: 0 }}>{children}</span>
      {onStop && (
        <button
          className="btn btn-ghost focus-ring"
          title="Stop"
          aria-label="Stop"
          onClick={onStop}
          style={{ padding: 2, minHeight: 'unset', marginTop: 1, flexShrink: 0, color: 'var(--text-faint)' }}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  )
}

const labelsOf = (picks: CanvasPick[]): string[] | undefined => (picks.length ? picks.map((p) => p.label) : undefined)
