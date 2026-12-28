import { useEffect, useRef, useState } from 'react'
import { REPO_URL } from '@shared/ipc'
import type { InstalledCanvas } from '@shared/types'
import {
  CASPIAN_PRO,
  modelAcceptsImages,
  parseMissingTool,
  type AiSettings,
  type CanvasDesignImage,
  type CanvasDesignProgress,
  type DesignStartOpts,
  type LocalAgentId,
  type RepoPrep
} from '@shared/ipc'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'
import { Icon, type IconName } from './icons'
import { MissingToolHelp } from './MissingToolHelp'
import { ErrorText } from './ErrorText'
import { RepoRequirementsModal } from './RepoRequirementsModal'
import { RepoFitCard } from './RepoFitCard'
import { MapViewPicker, type MapView } from './MapViewPicker'

/** One-line status for the "Design my canvas" run, from the streamed progress events. */
export function designProgressLabel(p: CanvasDesignProgress | null): string {
  if (!p || p.stage === 'contacting') return 'Contacting the model…'
  if (p.stage === 'enhancing') return 'Writing a better prompt…'
  if (p.stage === 'installing') return 'Installing the project…'
  const kb = p.chars ? ` · ${(p.chars / 1024).toFixed(1)} KB` : ''
  return `Writing the project${kb}`
}

/** Rough 0–1 fill for the progress bar. There's no real total (the model decides output
 *  length), so this is a monotonic estimate that feels right, not a measurement. */
export function designProgressFraction(p: CanvasDesignProgress | null): number {
  if (!p || p.stage === 'contacting') return 0.05
  if (p.stage === 'enhancing') return 0.07
  if (p.stage === 'installing') return 0.96
  return Math.min(0.92, 0.1 + ((p.chars ?? 0) / 16000) * 0.8)
}

interface CreateCanvasModalProps {
  onCreated: (canvas: InstalledCanvas) => void
  onClose: () => void
  /** Set only on an option's own modal (From an API, From a public repo, …), which opens over the root
   *  "Create a New Project" modal: the kind it is for. Absent = the root modal itself. */
  kind?: CanvasKind
  /** Closes just this option's modal, back to the root one underneath. Present exactly when `kind` is. */
  onBack?: () => void
  /** When set, "Design my canvas" hands off to the parent (which closes this modal and
   *  runs the build in the background) instead of blocking the modal on it. `apiUrl` is
   *  the optional data-source endpoint typed in the "From a Prompt" step; `images` are
   *  any attachments the user added; `opts.alreadyEnhanced` tells the backend the modal
   *  already ran the prompt-enhancement pass so it shouldn't repeat it. */
  onDesignInBackground?: (
    title: string,
    description: string,
    apiUrl?: string,
    images?: CanvasDesignImage[],
    opts?: DesignStartOpts
  ) => void
  /** Opens Settings on the AI section — shown as a button in place of an inline
   *  API-key field, so the model/key is configured in one place. Settings opens
   *  ON TOP of this modal (higher z-index); this modal stays mounted underneath. */
  onOpenAiSettings?: () => void
  /** Bumped by the parent every time the Settings modal closes. The model card
   *  re-reads prefs on each change, so it reflects a provider/model the user just
   *  picked in Settings → AI without this modal being reopened. */
  aiPrefsEpoch?: number
  /** Another canvas build is already running — disable "Design my canvas". */
  designBusy?: boolean
}

type CanvasKind = 'api' | 'image-anchor' | 'model-viewer' | 'map' | 'webpage' | 'prompt' | 'write-own' | 'repo'


/** Image attachments for "From a Prompt" — a sketch or screenshot is often the clearest
 *  statement of intent. Anthropic caps each image at 5 MB; a handful is plenty. */
const MAX_IMAGES = 4
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

const KIND_OPTIONS: {
  kind: CanvasKind
  icon: IconName
  label: string
  body: string
  needsFile: boolean
  titlePlaceholder: string
}[] = [
  {
    kind: 'prompt',
    icon: 'message',
    label: 'From a Prompt',
    body: 'Describe what you want and let the model build the whole project.',
    needsFile: false,
    titlePlaceholder: 'e.g. My Project'
  },
  // Hidden for now — uncomment to bring these ways to start back into the Create modal. Their
  // flows are all still in place below; only the tiles are gone.
  // {
  //   // Same design flow as "From a Prompt" (kind === 'prompt' above), just a dedicated tile
  //   // for the common case of building a project around an API endpoint.
  //   kind: 'api',
  //   icon: 'globe',
  //   label: 'From an API',
  //   body: 'Describe a project and point it at an API endpoint; the model builds it around that data.',
  //   needsFile: false,
  //   titlePlaceholder: 'e.g. Orders Dashboard'
  // },
  // {
  //   kind: 'repo',
  //   icon: 'code',
  //   label: 'From a public repo',
  //   body: 'Clone a GitHub or GitLab repository, set it up, and get a UI built around it.',
  //   needsFile: false,
  //   titlePlaceholder: "Defaults to the repository's name"
  // },
  // { kind: 'image-anchor', icon: 'image', label: 'From Image', body: 'Pin notes to points on a photo, diagram, or floor plan.', needsFile: true, titlePlaceholder: 'e.g. Body Map' },
  // { kind: 'model-viewer', icon: 'cube', label: 'From a 3D model (.glb)', body: 'Pin notes to points on an uploaded 3D model.', needsFile: true, titlePlaceholder: 'e.g. Engine Assembly' },
  // { kind: 'map', icon: 'map', label: 'Map', body: 'Pin notes to real-world locations on an interactive map.', needsFile: false, titlePlaceholder: 'e.g. World Travels' },
  // { kind: 'webpage', icon: 'globe', label: 'Webpage', body: 'Embed a website and pin notes to points on it.', needsFile: false, titlePlaceholder: 'e.g. Product Docs' },
  {
    kind: 'write-own',
    icon: 'folder-open',
    label: "I'll write my own project",
    body: 'Build the project folder yourself, then install it from disk.',
    needsFile: false,
    titlePlaceholder: 'e.g. My Project'
  }
]

/** Two-step "create a new canvas" flow, opened from CanvasPickerModal: pick a kind, then
 *  name it — "Create" triggers the native file picker (image or .glb, filtered by kind)
 *  via `api.canvasInstanceCreate`, which does the actual copy + registration. */
export function CreateCanvasModal({
  onCreated,
  onClose,
  kind: forcedKind,
  onBack,
  onDesignInBackground,
  onOpenAiSettings,
  aiPrefsEpoch,
  designBusy
}: CreateCanvasModalProps): JSX.Element {
  // The root modal is the "From a Prompt" form; each option below it opens as its OWN modal — another
  // instance of this component with `kind` fixed — stacked on top, with its own fields and steps, so
  // nothing typed in one leaks into the other.
  const isOverlay = forcedKind !== undefined
  const [overlayKind, setOverlayKind] = useState<CanvasKind | null>(null)
  const kind: CanvasKind = forcedKind ?? 'prompt'
  // 'prompt' is the modal's root screen now, not a picked option — it's never null.
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null)
  const [localAgent, setLocalAgent] = useState<LocalAgentId | null>(null)
  /** Data-source endpoint for the "From an API" flow (required there; not shown for
   *  "From a Prompt"). The model builds the canvas around this API. */
  const [apiUrl, setApiUrl] = useState('')
  const [url, setUrl] = useState('')
  const [cache, setCache] = useState(true)
  const [mapView, setMapView] = useState<MapView | null>(null)
  const [busy, setBusy] = useState(false)
  const [designing, setDesigning] = useState(false)
  const [designProgress, setDesignProgress] = useState<CanvasDesignProgress | null>(null)
  const [error, setError] = useState<string>()
  /** Attached images for the "From a Prompt" flow — `{ data }` is base64, IPC-ready. */
  const [images, setImages] = useState<CanvasDesignImage[]>([])
  const imageInputRef = useRef<HTMLInputElement>(null)
  /** The prompt flow's third step: 'form' collects title/desc/images, 'prompt' reviews
   *  the AI-written build brief (editable) before the real canvas build runs. */
  const [promptStep, setPromptStep] = useState<'form' | 'prompt'>('form')
  const [enhancedPrompt, setEnhancedPrompt] = useState('')
  const [enhancing, setEnhancing] = useState(false)
  // "From a public repo": the URL, the repo once it's been cloned + analyzed (awaiting the user's review),
  // and the explicit "I trust this code" checkbox that gates building from it.
  const [repoUrl, setRepoUrl] = useState('')
  const [repoPrep, setRepoPrep] = useState<RepoPrep | null>(null)
  const [repoBusy, setRepoBusy] = useState(false)
  /** The requirements card is up (a repo needs something this computer lacks) until it is answered. */
  const [reqOpen, setReqOpen] = useState(false)
  const [reqChecking, setReqChecking] = useState(false)
  const [repoTrust, setRepoTrust] = useState(false)
  const repoPrepRef = useRef<RepoPrep | null>(null)
  repoPrepRef.current = repoPrep
  const handedOffRef = useRef(false)
  // A temp clone the user never built from (closed the modal, went back) is deleted; one that was handed
  // to the build is not — the build owns it now.
  useEffect(
    () => () => {
      const prep = repoPrepRef.current
      if (prep && !handedOffRef.current) void api.canvasDiscardRepo(prep.tempId)
    },
    []
  )
  /** "Refine my prompt" — on by default. Off = the raw description goes straight to the
   *  canvas model, skipping the enhancer turn and the review step entirely. */
  const [refinePrompt, setRefinePrompt] = useState(true)
  /** "User registration" — off by default; saved as the new project's setting (changeable
   *  later in Project Settings). Lets the project have accounts and sign-in-only pages. */
  const [userRegistration, setUserRegistration] = useState(false)

  const isWebpage = kind === 'webpage'
  const isMap = kind === 'map'
  // 'api' shares the "describe it and let the model build it" flow with 'prompt' — every
  // branch keyed on isPrompt applies to both. 'api' additionally requires a data-source
  // endpoint (isApi). 'write-own' is the manual folder install.
  const isApi = kind === 'api'
  const isPrompt = kind === 'prompt' || isApi
  const isWriteOwn = kind === 'write-own'
  const isRepo = kind === 'repo'
  // The modal's default screen: the "From a Prompt" form inline, plus the rest of the
  // options below it — not a separate picker step anymore. No Back button here (nothing
  // to go back to) and every other kind's "Back" returns to this screen.
  const isRootScreen = kind === 'prompt' && promptStep === 'form'
  // Back only means something INSIDE an option's flow (the review step after "Create prompt", or the repo
  // review after cloning). At an option's first screen Cancel already returns to the root modal.
  const showBack = !isRootScreen && (isRepo ? !!repoPrep : isPrompt && promptStep === 'prompt')
  const trimmedUrl = url.trim()
  const effectiveDescription = description.trim()
  /** "Design my canvas" is ready once the title + description are in, plus the API
   *  endpoint for "From an API" (required only for that kind). */
  const designReady = !!title.trim() && !!description.trim() && (!isApi || !!apiUrl.trim())

  // Re-reads on mount and whenever Settings closes (aiPrefsEpoch bump), so the model-gated
  // parts of this form (imagesSupported, providerEntry) track a provider/
  // model the user just changed in Settings → AI. The actual provider/model used to build
  // is picked later, at the point of the real call — see CanvasDock's BuildConfirmCard.
  useEffect(() => {
    void api.appGetPrefs().then((p) => {
      setAiSettings(p.ai)
      setLocalAgent(p.localAgent)
    })
  }, [aiPrefsEpoch])

  const activeProvider = 'caspian' as const
  const activeModel = aiSettings?.providers.caspian.model ?? CASPIAN_PRO.defaultModel
  /** Image attachments only make sense when the selected model can read them — the
   *  catalog flags vision-capable models; anything else gets the field disabled. A local AI
   *  tool picked in Copilot (Claude Code, Codex, …) is only sent text, so no images then. */
  const imagesSupported = !localAgent && modelAcceptsImages(activeProvider, activeModel)
  async function create(): Promise<void> {
    if (!kind) return
    const trimmedTitle = title.trim()
    if (!trimmedTitle) return
    if (isWebpage && !trimmedUrl) return
    setBusy(true)
    setError(undefined)
    try {
      let typeId: string = kind
      if (isWriteOwn) {
        const manifest = await api.canvasTypeInstallFromFolder()
        if (!manifest) {
          setError('No folder selected.')
          setBusy(false)
          return
        }
        typeId = manifest.id
      }
      const canvas = await api.canvasInstanceCreate(typeId, trimmedTitle, '', {
        ...(isWebpage ? { url: trimmedUrl, cache } : isMap && mapView ? { mapView } : {}),
        userRegistration
      })
      if (canvas) onCreated(canvas)
      else setError('No file selected.')
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not create the project.'))
    } finally {
      setBusy(false)
    }
  }

  /** Reads picked image files into base64 attachments, capped at MAX_IMAGES / 5 MB each
   *  (the provider limit). Oversized files are skipped with a visible note. */
  async function onPickImages(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const files = Array.from(e.target.files ?? [])
    e.target.value = ''
    const next = [...images]
    for (const f of files) {
      if (next.length >= MAX_IMAGES) break
      if (f.size > MAX_IMAGE_BYTES) {
        setError(`"${f.name}" is over 5 MB — attach a smaller image.`)
        continue
      }
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
        r.onerror = () => reject(new Error(`Could not read "${f.name}".`))
        r.readAsDataURL(f)
      })
      next.push({ data, mediaType: f.type || 'image/png', name: f.name })
    }
    setImages(next)
  }

  /** Step 1 of "From a public repo": clone + analyze (no code runs), then show what was found. */
  async function prepareRepoNow(): Promise<void> {
    if (!repoUrl.trim() || repoBusy) return
    setRepoBusy(true)
    setError(undefined)
    try {
      const prep = await api.canvasPrepareRepo(repoUrl.trim())
      setRepoPrep(prep)
      setRepoTrust(false)
      // Before anything is built: does this computer have what the repository needs?
      setReqOpen(prep.requirements.some((r) => !r.met))
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not clone the repository.'))
    } finally {
      setRepoBusy(false)
    }
  }

  /** Back from the review screen deletes the temp clone; back from the URL form leaves the option. */
  function backFromRepo(): void {
    if (repoPrep) {
      void api.canvasDiscardRepo(repoPrep.tempId)
      setRepoPrep(null)
      setReqOpen(false)
      setRepoTrust(false)
      setError(undefined)
      return
    }
    onBack?.()
  }

  /** "Check again" on the requirements card — after the user installed something. */
  async function recheckRequirements(): Promise<void> {
    if (!repoPrep) return
    setReqChecking(true)
    try {
      const requirements = await api.canvasRecheckRepo(repoPrep.tempId)
      setRepoPrep({ ...repoPrep, requirements })
      if (!requirements.some((r) => !r.met)) setReqOpen(false)
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not re-check this computer.'))
    } finally {
      setReqChecking(false)
    }
  }

  /** Step 2: build the UI + adapter around the reviewed repo. The build itself shows the usual cost
   *  estimate and Proceed/Cancel card before anything is paid for. */
  function buildRepo(): void {
    if (!repoPrep || !repoTrust || designBusy) return
    if (!onDesignInBackground) {
      setError("Building from a repository isn't available here.")
      return
    }
    handedOffRef.current = true
    onDesignInBackground(title.trim() || repoPrep.name, description.trim() || repoPrep.defaultGoal, undefined, undefined, {
      alreadyEnhanced: true,
      repo: { tempId: repoPrep.tempId },
      userRegistration
    })
  }

  /** The "create a prompt" step: asks the model to turn the rough description into the
   *  build brief, then shows it for review/edit before anything gets built. */
  async function enhance(): Promise<void> {
    if (!designReady || designBusy || enhancing) return
    setEnhancing(true)
    setError(undefined)
    try {
      const { prompt } = await api.canvasEnhancePrompt(
        title.trim(),
        effectiveDescription,
        apiUrl.trim() || undefined,
        imagesSupported && images.length ? images : undefined
      )
      setEnhancedPrompt(prompt)
      setPromptStep('prompt')
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not create the prompt.'))
    } finally {
      setEnhancing(false)
    }
  }

  /** "Design my canvas" — builds the whole canvas from the (already enhanced) brief the
   *  user reviewed on the prompt step, or straight from the raw description when "Refine
   *  my prompt" is off. When the parent provides `onDesignInBackground` (the normal
   *  path), this hands off and returns — the parent closes the modal and shows the new
   *  canvas building in the dock. The inline path is kept as a fallback. The model +
   *  key come from Settings → AI. */
  async function design(): Promise<void> {
    const trimmedTitle = title.trim()
    const brief = promptStep === 'prompt' ? enhancedPrompt.trim() : effectiveDescription
    if (!designReady || !brief || designBusy) return

    const trimmedApiUrl = apiUrl.trim() || undefined
    const imgs = imagesSupported && images.length ? images : undefined
    // alreadyEnhanced covers both cases: the brief was reviewed after enhancement, or
    // the user opted out of refinement — either way the backend must not enhance again.
    const opts = { alreadyEnhanced: true, userRegistration }

    if (onDesignInBackground) {
      onDesignInBackground(trimmedTitle, brief, trimmedApiUrl, imgs, opts)
      return
    }

    setDesigning(true)
    setDesignProgress(null)
    setError(undefined)
    const off = api.onCanvasDesignProgress(setDesignProgress)
    try {
      const canvas = await api.canvasDesignFromPrompt(trimmedTitle, brief, trimmedApiUrl, imgs, opts)
      onCreated(canvas)
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not design the project.'))
    } finally {
      off()
      setDesigning(false)
      setDesignProgress(null)
    }
  }

  return (
    <>
    <div
      style={{
        position: 'fixed',
        inset: 0,
        // An option's modal sits ABOVE the root one, which stays visible (dimmed) behind it.
        background: isOverlay ? 'rgba(6, 10, 13, 0.5)' : 'rgba(6, 10, 13, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: isOverlay ? 265 : 260
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) (isOverlay ? onBack : onClose)?.()
      }}
    >
      <div
        style={{
          width: 600,
          maxHeight: '85vh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative'
        }}
      >
      {/* Close: the root modal closes the whole dialog; an option's modal closes just itself (back to the
          root one under it). Locked while something is running, like Cancel. */}
      <button
        type="button"
        aria-label="Close"
        title="Close"
        className="focus-ring"
        onClick={isOverlay ? onBack : onClose}
        disabled={busy || designing || enhancing || repoBusy}
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          zIndex: 2,
          width: 26,
          height: 26,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 'var(--radius-sm)',
          color: 'var(--text-faint)',
          opacity: busy || designing || enhancing || repoBusy ? 0.4 : 1
        }}
        onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
        onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
      >
        <Icon name="close" size={15} />
      </button>
      <div className="scroll-region" style={{ padding: 22, overflowY: 'auto' }}>
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4, paddingRight: 30 }}>
          {kind === 'prompt' ? 'Create a New Project' : KIND_OPTIONS.find((o) => o.kind === kind)?.label}
        </div>
            <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '0 0 16px' }}>
              {isPrompt
                ? promptStep === 'prompt'
                  ? 'Review the prompt the model wrote from your description — edit anything, then build the project from it.'
                  : refinePrompt
                    ? 'Describe what it should do. The model first turns that into a build prompt you can review.'
                    : 'Describe what it should do, and the model builds the whole project from your description.'
                : isRepo
                  ? repoPrep
                    ? 'Check what was cloned. Nothing has been installed or run yet — that only happens after you confirm you trust it.'
                    : 'Paste a public GitHub, GitLab, Bitbucket or Codeberg repository. Caspian clones it, sets it up, and builds a UI around it.'
                  : isWriteOwn
                  ? 'Build the project folder yourself, then name it and pick that folder. Caspian installs it and opens it.'
                  : isWebpage
                    ? 'Name it and give it a URL. "Create" checks the site can be embedded, then opens it.'
                    : isMap
                      ? 'Name it and pick where it opens by default. "Create" opens it, ready to pin.'
                      : KIND_OPTIONS.find((o) => o.kind === kind)?.needsFile
                        ? 'Name it, then pick the file. "Create" opens the file picker.'
                        : 'Name it, then "Create" opens it, ready to pin.'}
            </p>

            {isWriteOwn && (
              <button
                type="button"
                className="btn focus-ring"
                onClick={() => window.open(REPO_URL, '_blank')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 14 }}
              >
                <Icon name="docs" size={14} />
                Open Docs
              </button>
            )}

            <div>
            <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>Title</label>
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={KIND_OPTIONS.find((o) => o.kind === kind)?.titlePlaceholder}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                if (isPrompt) void (promptStep === 'prompt' || !refinePrompt ? design() : enhance())
                else if (isRepo) void (repoPrep ? buildRepo() : prepareRepoNow())
                else void create()
              }}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--cyan-deep)',
                borderRadius: 6,
                color: 'var(--text)',
                fontSize: 13,
                padding: '8px 10px',
                outline: 'none',
                marginBottom: 12
              }}
            />

            {isPrompt && promptStep === 'form' && (
              <>
                {isApi && (
                  <>
                    <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 2 }}>
                      API endpoint
                    </label>
                    <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 6 }}>
                      "Design my project" builds the project around this API, following your description.
                    </div>
                    <input
                      value={apiUrl}
                      onChange={(e) => setApiUrl(e.target.value)}
                      placeholder="https://api.example.com/v1/data"
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        background: 'var(--bg-elevated)',
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        color: 'var(--text)',
                        fontSize: 13,
                        padding: '8px 10px',
                        outline: 'none',
                        marginBottom: 10
                      }}
                    />
                  </>
                )}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 2 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-faint)' }}>Prompt</label>
                  {kind === 'prompt' && (
                    <button
                      type="button"
                      title={
                        imagesSupported
                          ? 'Attach a reference image'
                          : "The default model can't read images."
                      }
                      disabled={!imagesSupported || images.length >= MAX_IMAGES}
                      onClick={() => imageInputRef.current?.click()}
                      className="focus-ring"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 11,
                        color: 'var(--text-faint)',
                        padding: '2px 7px',
                        borderRadius: 'var(--radius-sm)',
                        border: '1px solid var(--border-soft)',
                        opacity: !imagesSupported || images.length >= MAX_IMAGES ? 0.4 : 1
                      }}
                    >
                      <Icon name="plus" size={11} />
                      Image
                    </button>
                  )}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 6 }}>
                  Describe what should be present in your workspace
                </div>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="I want to track inventory for my shop with products, stock levels and low stock alerts."
                  rows={3}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--cyan-deep)',
                    borderRadius: 6,
                    color: 'var(--text)',
                    fontSize: 13,
                    fontFamily: 'inherit',
                    padding: '8px 10px',
                    outline: 'none',
                    resize: 'vertical',
                    marginBottom: 10
                  }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text-muted)', marginBottom: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={refinePrompt} onChange={(e) => setRefinePrompt(e.target.checked)} />
                  Refine my prompt with AI first - recommended for vague descriptions
                </label>
                {kind === 'prompt' && images.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                    {images.map((img, i) => (
                      <div key={i} style={{ position: 'relative', width: 56, height: 56 }}>
                        <img
                          src={`data:${img.mediaType};base64,${img.data}`}
                          alt={img.name ?? 'attachment'}
                          style={{
                            width: 56,
                            height: 56,
                            objectFit: 'cover',
                            borderRadius: 6,
                            border: '1px solid var(--border)',
                            opacity: 0.65
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setImages(images.filter((_, j) => j !== i))}
                          title="Remove"
                          style={{
                            position: 'absolute',
                            top: -6,
                            right: -6,
                            width: 18,
                            height: 18,
                            borderRadius: '50%',
                            border: '1px solid var(--border)',
                            background: 'var(--bg-surface)',
                            color: 'var(--text-muted)',
                            fontSize: 11,
                            lineHeight: 1,
                            cursor: 'pointer',
                            padding: 0
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {kind === 'prompt' && (
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    hidden
                    disabled={!imagesSupported}
                    onChange={(e) => void onPickImages(e)}
                  />
                )}
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 4, lineHeight: 1.5 }}>
                  {designing
                    ? `${CASPIAN_PRO.label} is building the project. This usually takes 20 to 60 seconds.`
                    : enhancing
                      ? `${CASPIAN_PRO.label} is turning your description into a build prompt…`
                      : designBusy
                        ? 'Another project is currently being built. Wait for it to finish.'
                        : refinePrompt
                          ? `${CASPIAN_PRO.label} first writes a build prompt from your description — you review it, then the project is built from it.`
                          : `${CASPIAN_PRO.label} builds the whole project from your description, then it opens in the panel and finishes building there.`}
                </div>
              </>
            )}

            {isRepo && !repoPrep && (
              <>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 2 }}>Repository URL</label>
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 6 }}>
                  A public repo with Python or Node.js code. Only the source is downloaded at this step — nothing is installed or run.
                </div>
                <input
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  disabled={repoBusy}
                  placeholder="https://github.com/owner/repo"
                  spellCheck={false}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    color: 'var(--text)',
                    fontSize: 13,
                    padding: '8px 10px',
                    outline: 'none',
                    marginBottom: 10
                  }}
                />
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>
                  What should the UI do? (optional)
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={repoBusy}
                  rows={4}
                  placeholder="e.g. Let me upload a CSV and see the charts it produces"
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
                {repoBusy && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>
                    <div className="caspian-spinner" style={{ width: 12, height: 12 }} />
                    Cloning and reading the repository…
                  </div>
                )}
              </>
            )}

            {isRepo && repoPrep && (
              <>
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-soft)',
                    background: 'var(--bg-elevated)',
                    marginBottom: 12
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{repoPrep.name}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-faint)', margin: '2px 0 6px', wordBreak: 'break-all' }}>
                    {repoPrep.url} · {repoPrep.branch} @ {repoPrep.commit.slice(0, 7)}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {{ python: 'Python', node: 'Node.js', go: 'Go', rust: 'Rust', java: 'Java' }[repoPrep.kind]} · {repoPrep.fileCount.toLocaleString()} files ·{' '}
                    {(repoPrep.sizeBytes / 1e6).toFixed(1)} MB
                  </div>
                  {repoPrep.readmeExcerpt && (
                    <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.5 }}>
                      {repoPrep.readmeExcerpt}
                      {repoPrep.readmeExcerpt.length >= 600 ? '…' : ''}
                    </div>
                  )}
                </div>
                <RepoFitCard fit={repoPrep.fit} />
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>
                  What should the UI do?
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  placeholder={repoPrep.defaultGoal}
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
                    resize: 'vertical',
                    marginBottom: 12
                  }}
                />
                <label
                  style={{
                    display: 'flex',
                    gap: 10,
                    alignItems: 'flex-start',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${repoTrust ? 'var(--cyan)' : 'var(--border)'}`,
                    background: repoTrust ? 'var(--cyan-glow)' : 'transparent',
                    fontSize: 12.5,
                    lineHeight: 1.5,
                    cursor: 'pointer'
                  }}
                >
                  <input type="checkbox" checked={repoTrust} onChange={(e) => setRepoTrust(e.target.checked)} style={{ marginTop: 3 }} />
                  <span>
                    <strong>I trust this repository.</strong> Caspian will install its dependencies and run its code on my computer — with
                    access to my files and network — so the UI can work. I know this is not sandboxed.
                  </span>
                </label>
              </>
            )}

            {isPrompt && promptStep === 'prompt' && (
              <>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 2 }}>
                  Build prompt
                </label>
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 6 }}>
                  {CASPIAN_PRO.label} wrote this from your description — edit it however you like.
                </div>
                <textarea
                  autoFocus
                  value={enhancedPrompt}
                  onChange={(e) => setEnhancedPrompt(e.target.value)}
                  rows={10}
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
                    resize: 'vertical',
                    marginBottom: 10
                  }}
                />
                {imagesSupported && images.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
                    {images.map((img, i) => (
                      <img
                        key={i}
                        src={`data:${img.mediaType};base64,${img.data}`}
                        alt={img.name ?? 'attachment'}
                        title={img.name}
                        style={{
                          width: 40,
                          height: 40,
                          objectFit: 'cover',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          opacity: 0.65
                        }}
                      />
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 4, lineHeight: 1.5 }}>
                  {designing
                    ? `${CASPIAN_PRO.label} is building the project. This usually takes 20 to 60 seconds.`
                    : designBusy
                      ? 'Another project is currently being built. Wait for it to finish.'
                      : `The project is built from this prompt${imagesSupported && images.length ? ' and your attached image(s)' : ''}, then opens in the panel.`}
                </div>
              </>
            )}

            {isWebpage && (
              <>
                <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>URL</label>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void create()
                  }}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    color: 'var(--text)',
                    fontSize: 13,
                    padding: '8px 10px',
                    outline: 'none',
                    marginBottom: 12
                  }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text-muted)', marginBottom: 12, cursor: 'pointer' }}>
                  <input type="checkbox" checked={cache} onChange={(e) => setCache(e.target.checked)} />
                  Cache this website (don't re-fetch its page every time the project loads)
                </label>
              </>
            )}

            {isMap && <MapViewPicker onChange={setMapView} />}

            </div>

            {error &&
              (() => {
                const missing = parseMissingTool(error)
                return missing.tool ? (
                  <MissingToolHelp tool={missing.tool} message={missing.message} />
                ) : (
                  <ErrorText message={error} margin="10px 0 0" />
                )
              })()}

            <label
              title="People can create an account and sign in, and the project can have pages only signed-in people can open. Change it any time in Project Settings."
              style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--text-muted)', marginTop: 16, cursor: 'pointer' }}
            >
              <input type="checkbox" checked={userRegistration} onChange={(e) => setUserRegistration(e.target.checked)} />
              User registration - people can create accounts and sign in (change any time in Project Settings)
            </label>

            <div style={{ display: 'flex', justifyContent: showBack ? 'space-between' : 'flex-end', marginTop: 20 }}>
              {showBack && (
                <button
                  className="btn btn-ghost"
                  onClick={() => (isRepo ? backFromRepo() : setPromptStep('form'))}
                  disabled={busy || designing || enhancing || repoBusy}
                >
                  Back
                </button>
              )}
              <div style={{ display: 'flex', gap: 10 }}>
                <button className="btn btn-ghost" onClick={isOverlay ? onBack : onClose} disabled={busy || designing || enhancing || repoBusy}>
                  Cancel
                </button>
                {isRepo ? (
                  <button
                    className="btn btn-primary"
                    onClick={() => void (repoPrep ? buildRepo() : prepareRepoNow())}
                    disabled={repoBusy || !!designBusy || (repoPrep ? !repoTrust || repoPrep.requirements.some((r) => !r.met && r.blocking) : !repoUrl.trim())}
                  >
                    {repoBusy ? 'Cloning…' : repoPrep ? 'Build project' : 'Clone & analyze'}
                  </button>
                ) : isPrompt && promptStep === 'prompt' ? (
                  <button
                    className="btn btn-primary"
                    onClick={() => void design()}
                    disabled={designing || !enhancedPrompt.trim() || !!designBusy}
                  >
                    {designing ? designProgressLabel(designProgress) : 'Build project'}
                  </button>
                ) : (
                  <button
                    className="btn btn-primary"
                    onClick={() => (isPrompt ? void (refinePrompt ? enhance() : design()) : void create())}
                    disabled={
                      busy ||
                      enhancing ||
                      designing ||
                      (isPrompt
                        ? !designReady || !!designBusy
                        : !title.trim() || (isWebpage && !trimmedUrl))
                    }
                  >
                    {isPrompt
                      ? refinePrompt
                        ? enhancing
                          ? 'Writing the prompt…'
                          : 'Create prompt'
                        : designing
                          ? designProgressLabel(designProgress)
                          : 'Create'
                      : busy
                        ? 'Working…'
                        : isWriteOwn
                          ? 'Pick a folder'
                          : 'Create'}
                  </button>
                )}
              </div>
            </div>

            {isRootScreen && (
              <>
                {/* The other ways to start. Cancel / Create prompt above belong to the prompt form; each
                    option below opens its own modal on top of this one. */}
                {/* Empty while those options are commented out in KIND_OPTIONS — skip the section then. */}
                {KIND_OPTIONS.some((o) => o.kind !== 'prompt' && o.kind !== 'write-own') && (
                  <div>
                    <div style={{ height: 1, background: 'var(--border-soft)', margin: '18px 0 16px' }} />
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      {KIND_OPTIONS.filter((o) => o.kind !== 'prompt' && o.kind !== 'write-own').map((opt) => (
                        <OptionCard key={opt.kind} opt={opt} onClick={() => setOverlayKind(opt.kind)} />
                      ))}
                    </div>
                  </div>
                )}
                <div style={{ height: 1, background: 'var(--border-soft)', margin: '16px 0' }} />
                {(() => {
                  const writeOwn = KIND_OPTIONS.find((o) => o.kind === 'write-own')!
                  return <OptionCard opt={writeOwn} onClick={() => setOverlayKind('write-own')} />
                })()}
              </>
            )}
      </div>
      </div>
    </div>
    {reqOpen && repoPrep && (
      <RepoRequirementsModal
        repoName={repoPrep.name}
        requirements={repoPrep.requirements}
        checking={reqChecking}
        onRecheck={() => void recheckRequirements()}
        onCancel={backFromRepo}
        onContinue={() => setReqOpen(false)}
      />
    )}
    {overlayKind && (
      <CreateCanvasModal
        kind={overlayKind}
        onBack={() => setOverlayKind(null)}
        onCreated={onCreated}
        onClose={onClose}
        onDesignInBackground={onDesignInBackground}
        onOpenAiSettings={onOpenAiSettings}
        aiPrefsEpoch={aiPrefsEpoch}
        designBusy={designBusy}
      />
    )}
    </>
  )
}

function OptionCard({ opt, onClick }: { opt: (typeof KIND_OPTIONS)[number]; onClick: () => void }): JSX.Element {
  return (
    <button
      className="focus-ring"
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 8,
        padding: 14,
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border-soft)',
        background: 'var(--bg-elevated)',
        textAlign: 'left'
      }}
    >
      <Icon name={opt.icon} size={20} style={{ color: 'var(--cyan)' }} />
      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{opt.label}</span>
      <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>{opt.body}</span>
    </button>
  )
}

