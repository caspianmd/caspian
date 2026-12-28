import type { ImportArchiveEntry, ImportPreview, ImportResult } from '../cli/src/imports/types.js'
import type { ModelAccess, ModelToolId, OpenRouterModel } from '../cli/src/modelAccessTypes.js'
export type { AddedProModel, ModelAccess, ModelToolId, OpenRouterModel, ProModelKind } from '../cli/src/modelAccessTypes.js'
import { CASPIAN_MODELS, PRO_CHEAP_MODEL, PRO_DEFAULT_MODEL, proTextModels } from '../cli/src/proModels.js'
export { CASPIAN_IMAGE_MODELS, CASPIAN_VIDEO_MODELS, proImageModels, proTextModels, proVideoModels, videoCostUsd, videoSeconds } from '../cli/src/proModels.js'
export type { ProMediaModel, ProModel } from '../cli/src/proModels.js'
export { ISSUES_URL, REPO_URL } from '../cli/src/links.js'
import type { OssCheckResult, OssModelState } from '../cli/src/openSourceCatalog.js'
export { OPEN_SOURCE_MODELS } from '../cli/src/openSourceCatalog.js'
export type { OpenSourceModel, OssCheck, OssCheckResult, OssModelState } from '../cli/src/openSourceCatalog.js'
export type { ImportArchiveEntry, ImportPreview, ImportResult } from '../cli/src/imports/types.js'
import type { UserFieldDef } from './database'
import type { SkillWorkflow } from './skillWorkflow'
import type {
  BridgeMethod,
  BridgeMethodMap,
  CanvasManifest,
  PageSummary,
  PublicUser,
  CodeFileContent,
  CodeFileRecord,
  InstalledCanvas,
  VaultInfo
} from './types'

/** Channel names used between the trusted renderer (host UI) and the main process. */
export const IPC = {
  vaultPickAndOpen: 'vault:pickAndOpen',
  vaultCreateNew: 'vault:createNew',
  vaultOpenLast: 'vault:openLast',
  vaultOpenPath: 'vault:openPath',
  vaultGetCurrent: 'vault:getCurrent',
  vaultListRecent: 'vault:listRecent',
  vaultClose: 'vault:close',
  vaultListFolders: 'vault:listFolders',
  vaultListCodeFiles: 'vault:listCodeFiles',
  vaultReadCodeFile: 'vault:readCodeFile',
  vaultWriteCodeFile: 'vault:writeCodeFile',
  vaultGetSettings: 'vault:getSettings',
  vaultSetSettings: 'vault:setSettings',

  vaultCreateFolder: 'vault:createFolder',
  vaultMovePath: 'vault:movePath',
  vaultDeleteFolder: 'vault:deleteFolder',

  canvasList: 'canvas:list',
  canvasApprove: 'canvas:approve',
  canvasRevoke: 'canvas:revoke',
  canvasBridgeCall: 'canvas:bridgeCall',
  canvasInstanceList: 'canvas:instanceList',
  canvasInstanceCreate: 'canvas:instanceCreate',
  canvasProjectCreateBlank: 'canvas:projectCreateBlank',
  canvasInstanceRename: 'canvas:instanceRename',
  canvasInstanceDelete: 'canvas:instanceDelete',
  canvasInstanceDuplicate: 'canvas:instanceDuplicate',
  canvasTypeInstallFromFolder: 'canvas:typeInstallFromFolder',
  canvasCaptureThumbnail: 'canvas:captureThumbnail',
  canvasEnhancePrompt: 'canvas:enhancePrompt',
  canvasEstimateDesignFromPrompt: 'canvas:estimateDesignFromPrompt',
  canvasDesignFromPrompt: 'canvas:designFromPrompt',
  canvasCancelDesign: 'canvas:cancelDesign',
  canvasEstimateReviseFromPrompt: 'canvas:estimateReviseFromPrompt',
  canvasBuildRouteOptions: 'canvas:buildRouteOptions',
  canvasArtefactPreview: 'canvas:artefactPreview',
  canvasArtefactOpen: 'canvas:artefactOpen',
  canvasReviseFromPrompt: 'canvas:reviseFromPrompt',
  canvasCopilotChatGet: 'canvas:copilotChatGet',
  canvasCopilotRefine: 'canvas:copilotRefine',
  canvasCopilotAsk: 'canvas:copilotAsk',
  canvasCopilotEstimateDataAnswer: 'canvas:copilotEstimateDataAnswer',
  canvasCopilotAnswerFromData: 'canvas:copilotAnswerFromData',
  canvasCopilotApplyDataChange: 'canvas:copilotApplyDataChange',
  canvasDataHistoryGet: 'canvas:dataHistoryGet',
  canvasDataHistoryRestore: 'canvas:dataHistoryRestore',
  canvasCopilotCancel: 'canvas:copilotCancel',
  canvasCopilotDismissProposal: 'canvas:copilotDismissProposal',
  canvasCopilotFinalizeProposal: 'canvas:copilotFinalizeProposal',
  canvasPrepareRepo: 'canvas:prepareRepo',
  canvasDiscardRepo: 'canvas:discardRepo',
  canvasRecheckRepo: 'canvas:recheckRepo',
  canvasBackendStatus: 'canvas:backendStatus',
  canvasBackendStart: 'canvas:backendStart',
  canvasBackendStop: 'canvas:backendStop',
  projectSettingsGet: 'project:settingsGet',
  projectSettingsSet: 'project:settingsSet',
  canvasDatabaseGet: 'canvas:databaseGet',
  canvasCurrentPage: 'canvas:currentPage',
  canvasDatabaseDeleteUser: 'canvas:databaseDeleteUser',
  canvasDatabaseSignOut: 'canvas:databaseSignOut',
  canvasDatabaseDeleteSpace: 'canvas:databaseDeleteSpace',
  aiDetectLocalAgents: 'ai:detectLocalAgents',
  aiModelCatalog: 'ai:modelCatalog',
  aiModelAccessSet: 'ai:modelAccessSet',
  aiKeyStatus: 'ai:keyStatus',
  aiKeySet: 'ai:keySet',
  aiModelAccessGet: 'ai:modelAccessGet',
  aiOpenRouterSearch: 'ai:openRouterSearch',
  ossCheck: 'oss:check',
  ossSetup: 'oss:setup',
  ossCancel: 'oss:cancel',
  ossDelete: 'oss:delete',
  ossStates: 'oss:states',
  onOssStates: 'push:ossStates',
  googleStatus: 'google:status',
  googleConnect: 'google:connect',
  googleDisconnect: 'google:disconnect',
  googleSetClient: 'google:setClient',
  aiLocalToolUsage: 'ai:localToolUsage',
  canvasContextGet: 'canvas:contextGet',
  canvasContextSave: 'canvas:contextSave',
  canvasContextStatus: 'canvas:contextStatus',
  canvasVersionsGet: 'canvas:versionsGet',
  canvasVersionSetCurrent: 'canvas:versionSetCurrent',
  canvasVersionDeleteFrom: 'canvas:versionDeleteFrom',
  canvasCandidateResolve: 'canvas:candidateResolve',

  gitBackupNow: 'gitBackup:now',
  gitBackupList: 'gitBackup:list',
  gitBackupRestore: 'gitBackup:restore',
  gitBackupTest: 'gitBackup:test',



  windowOpenNew: 'window:openNew',

  appGetPrefs: 'app:getPrefs',
  appSetPrefs: 'app:setPrefs',
  pluginsChromeConnect: 'plugins:chromeConnect',
  pluginsChromeContext: 'plugins:chromeContext',
  importPrepare: 'imports:prepare',
  importCommit: 'imports:commit',
  importList: 'imports:list',
  importRead: 'imports:read',
  skillsList: 'skills:list',
  skillsSave: 'skills:save',
  skillsDelete: 'skills:delete',
  appGetVersion: 'app:getVersion',
  appCheckForUpdates: 'app:checkForUpdates',
  appInstallUpdate: 'app:installUpdate',
  appGetTokenUsage: 'app:getTokenUsage',
  appGetCliStatus: 'app:getCliStatus',
  cliDraftsList: 'cliDrafts:list',
  cliDraftRemove: 'cliDrafts:remove',
  cliDraftBrief: 'cliDrafts:brief',
  cliTasksList: 'cliTasks:list',
  cliTaskAction: 'cliTasks:action',
  cliTaskLog: 'cliTasks:log',
  cliTaskAdd: 'cliTasks:add',
  cliDraftPromoted: 'cliDrafts:promoted',
  canvasCopilotApplyTask: 'canvas:copilotApplyTask',
  canvasCopilotMakeVideo: 'canvas:copilotMakeVideo',

  onVaultChanged: 'push:vaultChanged',
  onUpdateStatus: 'push:updateStatus',
  onCliDraftsChanged: 'push:cliDraftsChanged',
  onCliTasksChanged: 'push:cliTasksChanged',
  onCanvasDesignProgress: 'push:canvasDesignProgress',
  onCanvasBackendStatus: 'push:canvasBackendStatus',
  onTokenUsageChanged: 'push:tokenUsageChanged',
  onCopilotChatChanged: 'push:copilotChatChanged',
  onCanvasContextBusy: 'push:canvasContextBusy',
  onCanvasAuthChanged: 'push:canvasAuthChanged',
} as const

/** Settings the person chooses for one project (see main/canvas/projectSettings.ts). */
export interface ProjectSettings {
  /** "User registration": people can create an account and sign in to the project
   *  (database.json), and it can have pages that require sign-in. Copilot may ask to turn it on. */
  userRegistration: boolean
}

/** What the Database panel shows for the active project. */
export interface DatabaseInfo {
  /** False when this project can't have users right now; `reason` says why. */
  available: boolean
  reason?: string
  /** Whether database.json exists yet (it's created by the first registration). */
  exists: boolean
  /** Set when database.json exists but can't be read. */
  error?: string
  /** The custom user fields declared in database.json. */
  fields: UserFieldDef[]
  /** Registered users, newest first — never with password hashes. */
  users: PublicUser[]
  /** Who is signed in to this project inside Caspian right now. */
  signedInUserId: string | null
  pages: PageSummary[]
  /** Spaces people created in this project inside Caspian (spaces.json), for a canvas that
   *  uses them. */
  spaces: SpaceOverview[]
}

/** A space as the project's owner sees it in the Database tab — never its data. */
export interface SpaceOverview {
  id: string
  slug: string
  name: string
  admins: string[]
  /** How many people have a byEmail entry. */
  members: number
  createdAt: string
}

/** One structural problem the Context checker found in a project's `context.md`. */
export interface ContextProblem {
  /** 1-based line, when the problem is tied to one. */
  line?: number
  message: string
}

/** A project's `context.md` as the Context tab sees it. */
export interface CanvasContextInfo {
  /** False when this project can't hold a context (a bundled type nobody has changed with AI yet). */
  available: boolean
  text: string
  /** Hash of `text` — sent back with a save so a stale edit is refused, not overwritten. */
  hash: string
  /** A model call (or the write-back of its result) is in flight: the file is read-only. */
  busy: boolean
  problems: ContextProblem[]
}

export interface VaultSettings {
  [key: string]: unknown
  /** 'no-code' and 'code' are what older versions saved — both now open as 'canvas'. */
  workspaceMode?: 'chat' | 'canvas' | 'no-code' | 'code'
}

/** Where a restore should put the backup's contents. */
export type RestoreMode = 'overwrite' | 'new-vault'

/** Backups into the user's own git repository. Stored on this computer (the token
 *  encrypted, see gitToken.ts) and never sent anywhere but to the repo host. */
export interface GitBackupSettings {
  /** HTTPS URL of the destination repository, e.g. https://github.com/you/backups.git.
   *  Include a username here (https://user@host/...) if the host needs one distinct
   *  from the token (Bitbucket app passwords need this; GitHub/GitLab/Gitea don't). */
  repoUrl: string
  /** Branch backups are committed to. Created on first push if it doesn't exist yet. */
  branch: string
  /** Personal access token / app password with write access to the repo. */
  token: string
  /** Once-a-day automatic backup at `hour` local time (Settings → Backups). Manual
   *  "Back up now" ignores this. Defaults to false. */
  enabled: boolean
  /** 0-23, local time — the hour the automatic backup runs. */
  hour: number
}

/** One commit in the git-backup repo, as listed in Settings → Backups for restoring
 *  from an earlier point. */
export interface GitBackupCommit {
  sha: string
  message: string
  /** ISO timestamp of the commit. */
  createdAt: string
}

/** Something a repository needs from the user's computer — a program (Go, a C++ compiler...) or hardware
 *  (an NVIDIA GPU, lots of RAM, one operating system). Checked before any model work starts. */
export interface RepoRequirement {
  id: string
  kind: 'tool' | 'hardware'
  name: string
  /** One sentence: why the repository needs it (or what doesn't match). */
  why: string
  /** True when this computer has it. */
  met: boolean
  /** A missing program blocks the build; hardware findings are warnings the user can override. */
  blocking: boolean
  installUrl?: string
  /** Install commands for the user's OS, best first. */
  installCommands?: string[]
}

/** One line of a repository's fit rating. */
export interface RepoFitReason {
  text: string
  tone: 'good' | 'caution' | 'risk'
}

/** "How likely is this to work?" — see main/canvas/repoFit.ts. A heuristic, not a guarantee. */
export interface RepoFit {
  level: 'good' | 'fair' | 'risky'
  reasons: RepoFitReason[]
}

/** A public repository that has been cloned (no code run) and analyzed, waiting for the user to
 *  review it and decide to trust it — the input to a "From a public repo" build. */
export interface RepoPrep {
  /** Opaque handle for the temp clone; pass it back as `DesignStartOpts.repo` or to discard. */
  tempId: string
  name: string
  /** Canonical web URL (no .git / branch). */
  url: string
  host: string
  branch: string
  commit: string
  /** The repository's main language. Python and Node.js run as they are; Go, Rust and Java are compiled first
   *  (the adapter is always Python or Node.js). */
  kind: 'python' | 'node' | 'go' | 'rust' | 'java'
  fileCount: number
  sizeBytes: number
  readmeExcerpt: string
  /** Used when the user left "what should the UI do?" empty. */
  defaultGoal: string
  /** What the repository needs from this computer, and whether it has it (see `RepoRequirement`). */
  requirements: RepoRequirement[]
  /** A rule-of-thumb rating of how likely this repository is to work as a project. */
  fit: RepoFit
}

/** Points a build at a prepared repo (see `RepoPrep`). */
export interface RepoRef {
  tempId: string
}

/** Everything a "start a design build" call can carry beyond title/description/attachments. */
export interface DesignStartOpts {
  alreadyEnhanced?: boolean
  /** "User registration" (checked by default in Create a new project): the build may add
   *  sign-up / sign-in and pages that need a signed-in user. Saved as the project's setting. */
  userRegistration?: boolean
  /** "From a public repo": build a UI and adapter around this cloned repository. */
  repo?: RepoRef
}

/** A program Caspian needs on the user's machine but can't install itself. */
export type MissingTool = 'git' | 'python' | 'node'

const MISSING_TOOL_TAG = /^\[\[tool:(git|python|node)\]\]\s*/

/** An error message the UI recognises as "this tool isn't installed" — it then shows install help
 *  (commands + download link for the user's OS) instead of a bare sentence. */
export function missingToolError(tool: MissingTool, message: string): string {
  return `[[tool:${tool}]] ${message}`
}

/** Splits a tagged message back into the tool and the plain text; `tool` is null for any other error. */
export function parseMissingTool(message: string): { tool: MissingTool | null; message: string } {
  const m = message.match(MISSING_TOOL_TAG)
  return m ? { tool: m[1] as MissingTool, message: message.slice(m[0].length) } : { tool: null, message }
}

/** Pushed on `onCanvasDesignProgress` while "Design my canvas" / "Change this canvas" is
 *  running, so the UI can show a live phase + streamed size instead of a static spinner. */
export interface CanvasDesignProgress {
  stage: 'contacting' | 'enhancing' | 'generating' | 'installing'
  /** Characters streamed from the model so far (only set during 'generating'). */
  chars?: number
  /** A brand-new "From a Prompt" build runs as a fixed sequence of smaller model calls
   *  instead of one huge one (see `designCanvasFromPrompt`'s doc comment) — this is that
   *  checklist, in order, so the UI can show it as a list with a spinner on the active
   *  step. Absent for every other kind of call (enhance/revise/ask), which still run as
   *  a single step. */
  parts?: {
    label: string
    status: 'pending' | 'active' | 'done'
    /** Rough expected output size for this step (chars, ~4/token) — lets the UI turn
     *  the active step's streamed `chars` into a 0-1 fraction for an overall progress
     *  bar. Same heuristic as `CanvasBuildEstimate`, not a hard cap. */
    targetChars?: number
    /** Rough expected wall-clock time for this step, seconds — same heuristic
     *  (assumed tokens/sec for this model) `CanvasBuildEstimate.estimatedSeconds` uses.
     *  Lets the UI show "~Ns estimated" per step and sum these for the overall
     *  estimate, alongside the actual elapsed time it tracks itself from when each
     *  step went active. */
    targetSeconds?: number
  }[]
}

/** A "Design my project" build's promise rejects with a message containing this exact
 *  string when it was stopped via `canvasCancelDesign` (the build checklist's red Stop
 *  button) — the renderer checks for it to show a quiet stop instead of an error screen
 *  with Retry. Shared so the main-process build loop and the renderer check the exact
 *  same string. */
export const CANCELLED_MESSAGE = 'Build cancelled.'

/** Picks a different model than the saved default for one build or change — the confirm
 *  cards' model dropdown. (`provider` is always 'caspian'.) */
export interface AiModelOverride {
  provider: AiProvider
  model: string
  /** One run on this local AI tool instead of the saved pick (a pre-flight option column);
   *  null = this run on OpenRouter even if a local tool is picked. Absent = the saved pick. */
  localAgent?: LocalAgentId | null
  /** With `localAgent`: the model it runs; absent = the tool's own default. */
  localModel?: string
  /** One run on this downloaded open-source model (its Ollama tag) — a pre-flight column. */
  openSource?: string
}

/** A file Copilot saved from a chat turn, under the project's `Artefacts/` folder. */
export interface CopilotArtefact {
  /** Posix path relative to the project's Artefacts/ folder: "scripts/clean.py". */
  path: string
  bytes: number
  /** It replaced a file already there (an update to an earlier artefact). */
  updated: boolean
}

/** What the chat shows of an artefact: an image inline, the start of a text file, or nothing
 *  previewable (binary, too big) — 'missing' when it was moved or deleted since. */
export type ArtefactPreview =
  | { kind: 'image'; dataUrl: string }
  /** A video: its bytes, which the panel plays from a blob: URL. */
  | { kind: 'video'; bytes: Uint8Array; mime: string }
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'none' }
  | { kind: 'missing' }

/** How hard a request is — picks the model tier (same tiers as the caspian CLI's triage). */
export type RouteTier = 'fast' | 'balanced' | 'capable'

/** One column of the Chat-mode pre-flight: a tool + model routed for one or more tiers, the
 *  way the caspian CLI's pre-flight offers them, with its own estimate. */
export interface BuildRouteOption {
  /** The tiers that landed on this route — "Fast / Balanced" when two share a model. */
  tiers: RouteTier[]
  /** The triage's tier is one of `tiers` — this column starts selected. */
  suggested: boolean
  /** Runs this option for one build, without touching the saved pick. */
  override: AiModelOverride
  /** "Claude", "Codex", "OpenRouter". */
  toolLabel: string
  /** The model's id, or "Default model". */
  modelLabel: string
  /** "subscription", "API key", "your OpenRouter credit", "can't tell". */
  billing: string
  /** Why routing picked it: "cheapest on your subscriptions", … (may be empty). */
  reason: string
  /** API-key billing: list-price cost of this run; otherwise unset (on the tool's plan). */
  costUsd?: number
  estimate: CanvasBuildEstimate
}

/** A rough, pre-flight estimate of what a "Design my project" build will cost and take,
 *  shown in a confirm card (see `CreateProjectBuildConfirm`) before any model call
 *  actually fires. Sizes are heuristic — roughly chars/4 ≈ tokens, same rule of thumb
 *  `estimateReviseTokens` uses for Copilot's own pre-change estimate — and pricing is an
 *  approximate list-price table, not a live quote. Never used for real billing, just to
 *  let the user sanity-check spend before it happens. */
export interface CanvasBuildEstimate {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  /** Approximate USD cost across the whole multi-step build, from a static pricing
   *  table keyed by provider/model. 0 for a model/provider this build has no pricing
   *  entry for (the UI then shows tokens only, no $ figure). */
  costUsd: number
  /** Set for runs that can take more or fewer steps: the estimate is this range. */
  costLowUsd?: number
  costHighUsd?: number
  estimatedSeconds: number
  /** How many model calls the build is planned to run as — varies by model (a lower
   *  output-token cap needs more, smaller steps; see `planBuildSteps` in designCanvas.ts). */
  steps: number
  provider: AiProvider
  model: string
  /** Set when this build runs on a local AI tool instead of OpenRouter — the card then
   *  names the tool instead of offering OpenRouter's models, and shows no $ cost (it's
   *  on that tool's own plan). */
  localAgent?: LocalAgentId
  /** Local tool only: the card's Plan limit row — "week 62% used", "needs ~12% of 5h, 8% left",
   *  "not reported" (main/canvas/planLimits.ts). */
  planLimit?: string
  /** The picked tool was low on its plan: "Claude skipped: 5h 97% used" (`localAgent` is the
   *  tool that runs instead), or "Claude may hit its plan limit: …" when no tool had room. */
  planNote?: string
}

/** One image the user attached to a "From a Prompt" / "From an API" build — carried to
 *  the model as base64 so it can build around a sketch, screenshot, or diagram. */
export interface CanvasDesignImage {
  /** base64 payload (no data: URL prefix). */
  data: string
  /** e.g. 'image/png', 'image/jpeg'. */
  mediaType: string
  /** Original filename, for context only. */
  name?: string
}

export interface CanvasChatFile {
  name: string
  text: string
}

export interface CanvasVersionEntry {
  /** 1-based, contiguous. v1 is the original; each accepted revision is the next number. */
  n: number
  createdAt: string
  /** Short label — "Initial version" for v1, else the change instruction. */
  label: string
}

/** Version history for one AI-generated canvas. `candidate` is a revision awaiting the
 *  user's accept/reject (its files are live in dist/ so the user can try it). */
export interface CanvasVersionsInfo {
  /** Number of committed versions (entries are 1..count). 0 = no history yet. */
  count: number
  /** Which committed version is live in dist/ (ignored while a candidate is pending). */
  current: number
  candidate: { from: number; createdAt: string; instruction: string } | null
  entries: CanvasVersionEntry[]
}

/** One turn in Copilot's chat transcript for a canvas — persisted at
 *  `<canvasDir>/versions/copilot-chat.json` (see `main/canvas/copilotChat.ts`), so it
 *  travels with that canvas's own folder. Covers every turn, not just ones that changed
 *  the canvas — a question and its answer are a turn here too, they just never touch
 *  version history. */
export interface CopilotChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: string
  /** Set on messages brought in from another AI tool's chat export (the import item's id), so
   *  importing the same conversation into the project again doesn't duplicate it. */
  importedFrom?: string
  /** Image and text files attached to a user turn. Kept with a pending proposal so a
   *  confirmed build can use the same references. */
  images?: CanvasDesignImage[]
  files?: CanvasChatFile[]
  attachmentNames?: string[]
  /** Only set on an assistant message. 'proposal' awaits the user's confirm/dismiss in
   *  the UI before anything is built; it's mutated in place to 'applied' | 'rejected' |
   *  'dismissed' | 'error' once resolved, so the same bubble tells the whole story
   *  rather than a second message being appended. 'summary' is Copilot's own note on what
   *  was just built — posted after the project is created and after each accepted change.
   *  'dataQuery' is a question about the project's data whose query results are big enough
   *  that answering costs real tokens: it waits for the person's OK (a cost/time card) and
   *  becomes 'answer' once answered, or 'dismissed'. 'dataChange' is a proposed change to the
   *  project's data (not its code): it waits for the person's OK and becomes 'applied' (with
   *  `dataVersion`), 'dismissed' or 'error'. 'task' is something to do to the project's
   *  background tasks (`taskAction`): it waits for the person's OK and becomes 'applied',
   *  'dismissed' or 'error'. */
  kind?: 'answer' | 'proposal' | 'applied' | 'rejected' | 'dismissed' | 'error' | 'summary' | 'dataQuery' | 'dataChange' | 'task' | 'media'
  /** On a 'proposal': the instruction to actually run if the user confirms it (the
   *  message text is the plan/summary shown to them, not this). */
  instruction?: string
  /** On an 'applied' proposal: which version it became. */
  version?: number
  /** On a 'proposal': a rough, host-computed estimate (prompt + expected output, at
   *  ~4 chars/token) of the token cost of actually building this change — shown in
   *  the confirm card so the user can judge before spending it. Not an exact count;
   *  the real usage (once known) lands in Token Usage instead. */
  estimatedTokens?: number
  /** On a 'proposal': the specific model id (within the active provider) picked to
   *  build it — the provider's cheap model for a small/mechanical change, else the
   *  user's configured model. Carried on the message so confirming it later builds
   *  with the same model the estimate above was based on. Absent when "Refine
   *  prompt" was off for this turn (the user's configured model is used as-is). */
  suggestedModel?: string
  /** On an 'answer': files Copilot saved for this turn in the project's Artefacts/ folder. */
  artefacts?: CopilotArtefact[]
  /** Only on answers where Chat identified a reusable workflow worth saving as a skill. */
  workflow?: SkillWorkflow
  /** On an assistant message: plugins the user's message needed that weren't on or connected
   *  (they asked about their calendar with Google Calendar off). The chat shows a card under the
   *  reply to turn each one on — or sign in — right there, then ask again. */
  pluginRequests?: ChatPluginId[]
  /** On a 'media' message: a video Copilot offered to make on your OpenRouter key — it waits for the
   *  person's OK (the price is shown), then runs in the background. Images are made at once and
   *  land in `artefacts` instead. Once made, the message becomes an 'answer' with the video in
   *  `artefacts`; if it fails, 'error'. */
  media?: CopilotMediaJob
  /** On a 'proposal': the tier the triage gave this change — the Chat-mode pre-flight's
   *  suggested column. */
  suggestedTier?: RouteTier
  /** On a 'proposal': the change needs accounts (sign-up, sign-in, signed-in-only pages) but the
   *  project has "User registration" off. The proposal card asks the person's permission to turn
   *  it on before building — Copilot never turns it on by itself. */
  needsUserRegistration?: boolean
  /** On a 'user' message: labels of everything the user marked on the canvas with
   *  Copilot's pencil before sending this message (see `CanvasPick`) — shown as small
   *  chips above the message text. Absent/empty when nothing was marked. */
  pickedLabels?: string[]
  /** On an 'answer' or 'dataQuery': the read-only queries Copilot ran (or will run, once the
   *  person OKs it) against the project's data to answer — shown under the reply. */
  dataQueries?: CopilotDataQuery[]
  /** On a 'dataQuery': the question as sent to the model, answered once confirmed. */
  question?: string
  /** On a 'dataQuery': how many characters of query results the answer would read — what its
   *  cost estimate is sized from (the queries are re-run on confirm, so the data is current). */
  dataResultChars?: number
  /** On a 'dataChange': the UPDATE / INSERT / DELETE statements to run once confirmed. */
  dataWrites?: CopilotDataQuery[]
  /** On a 'dataChange': what it does, worked out on a copy of the data (one line each, with a
   *  few example values) — shown in the confirm card. */
  dataPreview?: string[]
  /** On an applied 'dataChange': its entry in the History tab's data changes (D<n>). */
  dataVersion?: number
  /** On a 'task': what it does to the project's background tasks once confirmed. */
  taskAction?: CopilotTaskAction
}

/** One entry in a project's data history (History tab → Data changes): a change Copilot made
 *  to the data, or a restore. See main/canvas/dataHistory.ts. */
export interface DataHistoryEntry {
  /** 1-based, shown as "D<n>". */
  n: number
  createdAt: string
  label: string
  kind: 'change' | 'restore'
  /** On a 'restore': the entry whose before-state it put back. */
  restoredFrom?: number
  /** Files it changed, relative to the project folder (.caspian/sidecar.json, backend/…). */
  files: string[]
  /** Its snapshots are still kept, so it can be restored. */
  restorable: boolean
}

/** One read-only SQL query Copilot runs against a project's data (see main/canvas/canvasData.ts):
 *  `source` is "app" (sidecar, accounts, backend JSON/CSV files) or one backend SQLite file. */
export interface CopilotDataQuery {
  source: string
  sql: string
}

/** One thing the user marked on the canvas with Copilot's pencil, kept until they send
 *  (or individually remove it) — see `PickReportParams`, which this mirrors. */
export interface CanvasPick {
  label: string
}

// --------------------------------------------------------------------------- #
// AI models
// --------------------------------------------------------------------------- #

/** Hosted models run on your own OpenRouter key (cli/src/openrouter.ts). The provider id stays
 *  'caspian', so settings saved by older versions load unchanged. */
export type AiProvider = 'caspian'

/** One selectable model: `id` is what goes on the wire, `label` is what the dropdown shows. */
export interface AiModel {
  id: string
  label: string
  /** The model accepts image input — enables the "Reference images" attachments in
   *  the create-canvas prompt flow. Absent/false = text-only. */
  acceptsImages?: boolean
}

/** Static, code-shipped catalog: which models are offered. */
export interface AiProviderCatalogEntry {
  id: AiProvider
  label: string
  /** Selectable models, newest/most-capable first. */
  models: readonly AiModel[]
  defaultModel: string
  /** The cheapest/fastest model — used for Copilot's "Refine prompt" pass (clarify the
   *  message and gauge how big the change is) and as the model a "small change" builds
   *  with, instead of spending the chosen (often pricier) model on a one-line tweak.
   *  Never used to silently upgrade past what the user picked. */
  cheapModel: string
}

export const AI_PROVIDERS: readonly AiProviderCatalogEntry[] = [
  {
    id: 'caspian',
    label: 'OpenRouter (your key)',
    models: CASPIAN_MODELS,
    defaultModel: PRO_DEFAULT_MODEL,
    cheapModel: PRO_CHEAP_MODEL
  }
] as const

/** A video Copilot offered to make (`CopilotChatMessage.media`). */
export interface CopilotMediaJob {
  kind: 'video'
  /** The description sent to the video model. */
  prompt: string
  seconds: number
  aspectRatio?: string
  /** Where it'll be saved, under Artefacts/ ("videos/waves-at-sunset.mp4"). */
  file: string
  /** 'waiting': for the person's OK. 'working': being made (`jobId` is the server's job). */
  status: 'waiting' | 'working'
  /** The model picked (set once it's started). */
  model?: string
  jobId?: string
}

/** The OpenRouter catalog entry (the only one). */
export const CASPIAN_PRO = AI_PROVIDERS[0]

/** Whether the catalog marks this model as accepting image input. Unknown ids default to
 *  false — only models explicitly flagged get attachments. */
export function modelAcceptsImages(provider: AiProvider, modelId: string, access?: ModelAccess): boolean {
  if (provider !== 'caspian') return false
  return proTextModels(access).find((m) => m.id === modelId)?.acceptsImages === true
}

// --------------------------------------------------------------------------- #
// Local AI tools — for people without an OpenRouter key
// --------------------------------------------------------------------------- #

/** An AI coding CLI the person already has installed and logged in to. Picked in Copilot, every
 *  AI call runs through it instead of OpenRouter, on that tool's own login and plan — see
 *  main/canvas/localAgents.ts. */
export type LocalAgentId = 'claude-code' | 'codex' | 'gemini' | 'cursor' | 'devin' | 'grok'

export interface LocalAgentCatalogEntry {
  id: LocalAgentId
  label: string
  /** How to install it, shown when it isn't found. */
  installHint: string
  /** How to log in once installed, shown when a call fails for lack of a login. */
  loginHint: string
}

export const LOCAL_AGENTS: readonly LocalAgentCatalogEntry[] = [
  { id: 'claude-code', label: 'Claude', installHint: 'Install from claude.com/claude-code', loginHint: 'Run `claude` in a terminal and log in.' },
  { id: 'codex', label: 'Codex', installHint: 'npm install -g @openai/codex', loginHint: 'Run `codex login` in a terminal.' },
  { id: 'gemini', label: 'Gemini', installHint: 'npm install -g @google/gemini-cli', loginHint: 'Run `gemini` in a terminal and sign in.' },
  { id: 'cursor', label: 'Cursor', installHint: 'Install from cursor.com/cli', loginHint: 'Run `agent login` in a terminal.' },
  { id: 'devin', label: 'Devin', installHint: 'Install from docs.devin.ai/cli', loginHint: 'Run `devin auth login` in a terminal.' },
  { id: 'grok', label: 'Grok', installHint: 'Install from x.ai/cli', loginHint: 'Run `grok login` in a terminal.' }
] as const

export interface LocalAgentModel {
  id: string
  label: string
  /** OpenRouter: added from OpenRouter's catalog (the drawer can take it off again). */
  added?: boolean
  /** OpenRouter videos: dollars per second, roughly. */
  usdPerSecond?: number
}

/** The models offered in the dropdown next to each tool's tag, passed to the tool's own model
 *  flag (`--model` / `-m`). Not picking one leaves the tool on whatever its own settings choose.
 *  Cursor's models depend on the account, so its list is read from `cursor-agent --list-models`
 *  when the tool is detected (see main/canvas/localAgents.ts); this list is only its fallback.
 *  Codex/Gemini/Devin entries are the tools' documented ids and family aliases; Grok's are what
 *  `grok models` lists (which ones an account gets varies). */
export const LOCAL_AGENT_MODELS: Readonly<Record<LocalAgentId, readonly LocalAgentModel[]>> = {
  'claude-code': [
    { id: 'claude-fable-5-1', label: 'Fable 5.1' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' }
  ],
  codex: [
    { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { id: 'gpt-5.5', label: 'GPT-5.5' }
  ],
  gemini: [
    { id: 'pro', label: 'Gemini Pro' },
    { id: 'flash', label: 'Gemini Flash' },
    { id: 'flash-lite', label: 'Gemini Flash-Lite' }
  ],
  cursor: [{ id: 'auto', label: 'Auto' }],
  devin: [
    { id: 'opus', label: 'Opus (latest)' },
    { id: 'sonnet', label: 'Sonnet (latest)' },
    { id: 'swe', label: 'SWE (latest)' },
    { id: 'gpt', label: 'GPT (latest)' },
    { id: 'codex', label: 'Codex (latest)' },
    { id: 'gemini', label: 'Gemini (latest)' }
  ],
  grok: [
    { id: 'grok-4.7', label: 'Grok 4.7' },
    { id: 'grok-4.6', label: 'Grok 4.6' },
    { id: 'grok-4.5', label: 'Grok 4.5' }
  ]
}


/** One AI tool in the AI models drawer, with every model it offers. */
export interface AiModelTool {
  id: ModelToolId
  label: string
  /** Who makes it, shown small beside the name ("OpenAI" for Codex). */
  vendor: string
  /** Found on this computer. Always false for OpenRouter, which runs on its own servers. */
  installed: boolean
  models: LocalAgentModel[]
}

/** The AI models drawer's contents: every tool, and what's turned off. */
/** A search of OpenRouter's catalog: what matched, or why it couldn't search (offline). */
export interface OpenRouterSearchResult {
  results: OpenRouterModel[]
  error?: string
}

export interface AiModelCatalog {
  tools: AiModelTool[]
  access: ModelAccess
}

/** One local tool as found on this machine (`aiDetectLocalAgents`): a tool turned off in the AI
 *  models drawer is reported as not installed, and models turned off are left out. */
export interface LocalAgentStatus {
  id: LocalAgentId
  label: string
  installed: boolean
  /** What `--version` printed, when it ran. */
  version?: string
  installHint: string
  /** The models its dropdown offers (installed tools only). */
  models?: LocalAgentModel[]
}

/** The saved default model (what Copilot's model picker starts on). */
export interface AiProviderConfig {
  model: string
}

export interface AiSettings {
  activeProvider: AiProvider
  providers: Record<AiProvider, AiProviderConfig>
}

// --------------------------------------------------------------------------- #
// AI token usage (Token Usage drawer)
// --------------------------------------------------------------------------- #

/** Cumulative usage this machine has recorded for one model, from each real call's
 *  response (Design/Revise/Copilot/Enhance). The account-wide monthly total across every
 *  device comes from the Caspian server instead (`caspianAiStatus`). */
export interface TokenUsageEntry {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** Number of model calls recorded. */
  calls: number
  /** ISO timestamp of the most recent call. */
  lastUsedAt: string
}

/** Keyed by model id; absent = never used on this machine. */
export type TokenUsageState = Record<string, TokenUsageEntry>

/** One plan window of a local tool: "5h", "week", … */
export interface LocalToolLimitWindow {
  name: string
  /** 0–1; a window past its reset time counts as 0. */
  used: number
  /** Unix seconds; when the window starts over. */
  resetsAt?: number
}

/** An installed local tool's plan usage, as the caspian CLI's header bars show it — read from the
 *  usage file the app and the CLI share (`~/.caspian/usage.json`, main/canvas/planLimits.ts). */
export interface LocalToolUsage {
  id: LocalAgentId
  label: string
  /** Whether the tool reports its plan windows at all (Claude Code, Codex). */
  reportsLimits: boolean
  /** Fullest first; empty when there's no reading. */
  windows: LocalToolLimitWindow[]
  /** When the windows were last read (ms). */
  limitsAt?: number
  /** Tokens caspian's calls (app and CLI) used on this tool today. */
  tokensToday: number
}

export interface AppPrefs {
  autoCheckUpdates: boolean
  /** Model provider settings for "Design my canvas" (Settings → AI). Always
   *  fully populated by `readAppPrefs` — every provider has an entry. */
  ai: AiSettings
  /** Settings for the git-based backup fallback (Settings → Backups, shown instead
   *  of the above when the account isn't signed in or isn't on Pro). Always fully
   *  populated, same as `ai`. */
  gitBackup: GitBackupSettings
  /** Whether the first-run onboarding wizard (plan → AI models/git backups, or
   *  Managed → email) has been shown and finished/skipped. Set once and never
   *  unset — a Workbench created afterward never re-shows it. */
  onboardingCompleted: boolean
  /** "Change projects in small steps": new builds and Copilot changes go through the project
   *  agent (main/canvas/projectAgent.ts), which writes and edits a few lines at a time with
   *  tools and runs the pages to check them, instead of the model returning whole files.
   *  Defaults to false. */
  projectAgent: boolean
  /** The local AI tool picked in Copilot (the tags above its message box); every AI call runs
   *  through it while it's installed. null = none picked: OpenRouter when a key is set, else
   *  no AI until a tool is picked. */
  localAgent: LocalAgentId | null
  /** The model each local tool runs, picked in the dropdown next to its tag — remembered per
   *  tool, so switching tools and back keeps each one's pick. A tool with no entry runs its own
   *  default. Written as a patch: `{ localAgentModels: { codex: 'gpt-6-luna' } }` changes only
   *  Codex's pick, and a null value clears it. */
  localAgentModels: Partial<Record<LocalAgentId, string | null>>
  /** The open-source model picked above Copilot's message box (its Ollama tag), or null. Only
   *  used while no local tool is picked (`localAgent` null) — picking one clears the other. */
  openSourceModel: string | null
  /** Copilot's "Refine prompt" checkbox, remembered across sessions. Defaults to true. */
  copilotRefinePrompt: boolean
  plugins: PluginSettings
}

export interface PluginSettings {
  camera: boolean
  chrome: boolean
  chromeEndpoint: string
  /** Chat reads the next week of the connected Google account's calendar (main/google.ts). */
  googleCalendar: boolean
  /** Chat reads the connected Google account's recent inbox (main/google.ts). */
  gmail: boolean
}

/** Plugins Chat can ask the person to turn on, from inside the conversation. */
export type ChatPluginId = 'googleCalendar' | 'gmail' | 'chrome'

/** The plugins that need "Sign in with Google". */
export type GooglePluginId = 'googleCalendar' | 'gmail'

export interface GoogleStatus {
  /** This build has a Google sign-in client; false = the plugins can't connect. */
  configured: boolean
  /** Where your OAuth client comes from. */
  client: 'env' | 'file' | null
  /** The connected account, or null when not signed in. */
  email: string | null
  /** The plugins whose permission Google granted. */
  granted: GooglePluginId[]
  /** Google stopped accepting the sign-in (revoked or expired): connect again. */
  needsReconnect: boolean
}

export interface CaspianSkill {
  id: string
  description: string
  content: string
  updatedAt: string
}

export interface ChromePageContext {
  title: string
  url: string
  text: string
}

/** A session the `caspian` CLI left for the app (cli/src/desktop.ts, main/cliDrafts.ts): shown as
 *  a temporary project until it's made a real one or discarded. */
export interface CliDraft {
  /** The CLI's session id. */
  id: string
  createdAt: string
  /** The folder the session ran in, and its name. */
  cwd: string
  name: string
  requests: number
  /** The tools that ran (labels: "Claude Code", "Codex"…). */
  tools: string[]
  /** What was asked, decided and changed, and what's still open — the session's handoff. */
  goals: string[]
  decisions: string[]
  files: string[]
  openTasks: string[]
}

/** One finished run of a CLI background task (cli/src/tasks.ts `TaskRun`). */
export interface CliTaskRun {
  id: string
  trigger: 'schedule' | 'manual'
  start: string
  end: string
  status: 'ok' | 'failed' | 'timeout' | 'stopped'
  tool?: string
  model?: string
  files: string[]
  summary: string
  error?: string
  /** It has a full output log (background runs). */
  hasLog: boolean
}

/** A background task the `caspian` CLI runs on a schedule or from its backlog
 *  (cli/src/tasks.ts, main/cliTasks.ts). */
export interface CliTask {
  id: string
  title: string
  request: string
  cwd: string
  /** "daily 09:00", "every 2h", "backlog"… */
  scheduleText: string
  scheduled: boolean
  status: 'active' | 'paused' | 'done'
  edits: boolean
  shell: boolean
  /** Pinned tool or model, as given to the CLI. */
  agent?: string
  model?: string
  /** What it belongs to in the app: a project (`id` is its canvas id) or a CLI draft. */
  link?: { kind: 'canvas'; id: string; vault: string } | { kind: 'draft'; id: string }
  /** That project's or draft's name, when it's in this Workbench / the drafts inbox. */
  linkName?: string
  /** No project of its own: runs in a folder of its own, read-only. */
  scratch: boolean
  nextRunAt: string | null
  running: boolean
  /** Newest first, up to 10. */
  runs: CliTaskRun[]
}

export interface CliTasksState {
  tasks: CliTask[]
  /** When the OS runner last ran `caspian tasks tick`; null if never. */
  lastTick: string | null
  /** When the runner was (re)installed — so a runner that hasn't had its first minute yet
   *  isn't reported as stuck. Null when it isn't installed. */
  runnerSince: string | null
}

export type CliTaskAction = 'run' | 'stop' | 'pause' | 'resume' | 'done' | 'reopen' | 'remove'

/** A new task from the app (the Tasks drawer, or a confirmed Copilot suggestion). */
export interface CliTaskAddInput {
  request: string
  title?: string
  /** In words: "daily 09:00", "every 2h", "weekly mon 09:00", "at tomorrow 9am", "backlog"… */
  when: string
  /** canvas: runs in that project's folder, read-only. draft: in the draft's folder. none: a
   *  folder of its own, read-only. */
  for: { kind: 'canvas'; canvasId: string } | { kind: 'draft'; draftId: string } | { kind: 'none' }
  /** May change files — drafts only. */
  edits?: boolean
}

/** What a 'task' Copilot turn will do once confirmed — run through the `caspian` CLI. */
export interface CopilotTaskAction {
  action: 'add' | 'edit' | 'run' | 'stop' | 'pause' | 'resume' | 'done' | 'remove'
  /** The task it acts on (every action but 'add'). */
  id?: string
  /** For 'add' and 'edit': what's new. */
  title?: string
  request?: string
  when?: string
}

/** The bundled `caspian` command-line tool, as the Updates panel shows it. */
export interface CliStatus {
  /** This build ships the CLI (packaged builds only — not `npm run dev`). */
  bundled: boolean
  /** The launcher exists (Windows: always, it's part of the install). */
  installed: boolean
  /** Its folder is on the PATH a new terminal gets. */
  onPath: boolean
  /** Where the launcher is. */
  location?: string
  /** One line: what to do next. */
  hint?: string
}

export interface UpdateInfo {
  version: string
  releaseNotes?: string | null
}

/** Pushed to every window over `onUpdateStatus` as the updater's state machine moves —
 *  both the silent startup check and the "Check for updates" button drive the same
 *  events, so Settings and the app-wide "update available" modal can each render
 *  whatever slice of this they care about. */
export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'up-to-date' }
  | { state: 'available'; info: UpdateInfo }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; info: UpdateInfo }
  | { state: 'error'; message: string }

export interface CaspianApi {
  vaultPickAndOpen(): Promise<VaultInfo | null>
  vaultCreateNew(name: string): Promise<VaultInfo | null>
  vaultOpenLast(): Promise<VaultInfo | null>
  vaultOpenPath(vaultPath: string): Promise<VaultInfo | null>
  vaultGetCurrent(): Promise<VaultInfo | null>
  vaultListRecent(): Promise<VaultInfo[]>
  vaultClose(): Promise<void>
  vaultListFolders(): Promise<string[]>
  /** Text/code files (the explorer's Code switch). */
  vaultListCodeFiles(): Promise<CodeFileRecord[]>
  /** Read-only view of one code file; null if it's gone, outside the workbench, or binary. */
  vaultReadCodeFile(relPath: string): Promise<CodeFileContent | null>
  /** Saves the file editor's content. Throws for a read-only file (see `CodeFileContent.readOnly`). */
  vaultWriteCodeFile(relPath: string, content: string): Promise<void>
  vaultGetSettings(): Promise<VaultSettings>
  vaultSetSettings(patch: Partial<VaultSettings>): Promise<VaultSettings>

  vaultCreateFolder(relPath: string): Promise<void>
  vaultMovePath(fromRelPath: string, toRelPath: string, isFolder: boolean): Promise<void>
  vaultDeleteFolder(relPath: string): Promise<void>

  canvasList(): Promise<InstalledCanvas[]>
  canvasApprove(id: string): Promise<void>
  canvasRevoke(id: string): Promise<void>
  canvasBridgeCall<M extends BridgeMethod>(
    canvasId: string,
    method: M,
    params: BridgeMethodMap[M]['params']
  ): Promise<BridgeMethodMap[M]['result']>
  canvasInstanceList(): Promise<InstalledCanvas[]>
  canvasInstanceCreate(
    typeId: string,
    title: string,
    description: string,
    opts?: {
      url?: string
      cache?: boolean
      mapView?: { center: { lat: number; lng: number }; zoom: number }
      /** Saved as the new project's "User registration" setting. */
      userRegistration?: boolean
    }
  ): Promise<InstalledCanvas | null>
  /** Starts a new blank AI project immediately with the next "New Project N" title. */
  canvasProjectCreateBlank(excludeCanvasId?: string): Promise<InstalledCanvas>
  /** Renames a canvas instance — its folder and id
   *  are updated together. Returns the updated card (its id changes). */
  canvasInstanceRename(id: string, title: string): Promise<InstalledCanvas | null>
  /** Trashes a canvas instance's whole folder (sidecar, assets, data) and
   *  drops its instance record. */
  canvasInstanceDelete(id: string): Promise<void>
  /** "Make a copy" — a full, independent duplicate of a canvas instance: its own
   *  renderer (for an AI-generated/user-owned one; a shared bundled type keeps
   *  referencing that type), its own vault folder (sidecar,
   *  assets, backend files/data re-installed fresh), and its own backend process once
   *  it runs. Nothing in the copy is wired back to the original. Returns the new
   *  instance card, or `null` if the source canvas is no longer installed. */
  canvasInstanceDuplicate(id: string): Promise<InstalledCanvas | null>
  /** Opens a native folder picker, validates the chosen folder as a canvas type (a
   *  canvas.json manifest plus a built dist/ — the same format any canvas built with
   *  Caspian's canvas-building API produces), installs it, and returns its manifest so
   *  the caller can immediately create an instance from it via `canvasInstanceCreate`.
   *  Returns null if the picker was cancelled; throws if the folder is invalid. */
  canvasTypeInstallFromFolder(): Promise<CanvasManifest | null>
  /** Best-effort: rasterise the live canvas iframe region (screen rect in CSS px,
   *  relative to this window's web content) and cache it as the instance's card
   *  thumbnail. Returns the fresh thumbnail URL (mtime-busted) on success, or `null` if
   *  there's no open vault/window or the capture failed. */
  canvasCaptureThumbnail(
    canvasId: string,
    rect: { x: number; y: number; width: number; height: number }
  ): Promise<string | null>
  /** Asks the model to turn a rough canvas description into a detailed build brief —
   *  the intermediate step the create modal shows for review/edit before building.
   *  `images` are base64 attachments the model sees (sketches, screenshots). Throws
   *  with a user-facing message if there's no API key or the call fails. */
  canvasEnhancePrompt(
    title: string,
    description: string,
    apiUrl?: string,
    images?: CanvasDesignImage[]
  ): Promise<{ prompt: string }>
  /** Rough cost/time estimate for a "Design my project" build with this title/description/
   *  apiUrl — no model call, just the same chars/4-tokens heuristic and a static pricing
   *  table (see `CanvasBuildEstimate`), and the same model-aware step plan the real build
   *  uses (see `planBuildSteps`). `description` is taken as the already-final build brief
   *  (post-enhancement, if any), matching what `canvasDesignFromPrompt` will actually
   *  send once confirmed. Uses the globally-configured model unless `modelOverride` picks
   *  a different one — the confirm card's provider+model picker re-calls this on every
   *  change so the shown numbers track the current selection live. */
  canvasEstimateDesignFromPrompt(
    title: string,
    description: string,
    apiUrl?: string,
    modelOverride?: AiModelOverride,
    /** For a "From a public repo" build: the repo's analysis is part of the prompt, so it's part of the estimate. */
    repoTempId?: string
  ): Promise<CanvasBuildEstimate>
  /** "From a public repo", step 1: validates the URL (https, GitHub / GitLab / Bitbucket / Codeberg),
   *  shallow-clones it into a temp folder — nothing in it is run — and analyzes it. Throws a
   *  user-facing message for a bad/private repo, no Git, an oversized repo, or a language Caspian can't
   *  set up (only Python and Node.js repos are supported). */
  canvasPrepareRepo(url: string): Promise<RepoPrep>
  /** Re-checks a prepared repo's requirements (after the user installed something). */
  canvasRecheckRepo(tempId: string): Promise<RepoRequirement[]>
  /** Deletes a prepared repo's temp clone (the user backed out, or dismissed the build). */
  canvasDiscardRepo(tempId: string): Promise<void>
  /** Sends the prompt to the model, which writes a whole self-contained canvas (manifest +
   *  renderer.html); installs it, creates an instance of it in the current vault, and
   *  returns that instance — ready to open, no folder picker. `apiUrl`, if given, is an
   *  HTTP endpoint the generated canvas should be built around (its data source).
   *  `images` are attached references the model builds around. Unless
   *  `opts.alreadyEnhanced` is set, `description` first goes through the enhancer (see
   *  `canvasEnhancePrompt`) so a vague one-liner becomes a real spec before the build.
   *  `opts.modelOverride`, if set, is what the confirm card's provider+model picker
   *  chose — otherwise runs against the globally-configured model. Throws with a
   *  user-facing message if there's no API key, the model call fails, or the output
   *  isn't a usable canvas; throws `CANCELLED_MESSAGE` if `canvasCancelDesign` was
   *  called while this was running (the caller should treat that as a quiet stop, not
   *  a failure — see `CanvasDock`'s Stop button). */
  canvasDesignFromPrompt(
    title: string,
    description: string,
    apiUrl?: string,
    images?: CanvasDesignImage[],
    opts?: DesignStartOpts & { modelOverride?: AiModelOverride }
  ): Promise<InstalledCanvas>
  /** Stops the "Design my project" build currently in flight (there's only ever one at a
   *  time) as soon as it next checks in — between steps, or the next streamed chunk of
   *  the active one — and deletes whatever partial project it had already written.
   *  Resolves once asked; the actual stop is reported through the build's own promise
   *  rejecting with `CANCELLED_MESSAGE`. A no-op if nothing is running. */
  canvasCancelDesign(): Promise<void>
  /** Rough cost/time/steps estimate for a "Change this project" revise — the Copilot
   *  proposal card's richer sibling of the `estimatedTokens` number already on its chat
   *  message. Same model-aware step plan `canvasReviseFromPrompt` will actually run (see
   *  `planReviseSteps`); re-call this on every provider/model picker change so the card's
   *  numbers stay live, exactly like `canvasEstimateDesignFromPrompt`. */
  canvasEstimateReviseFromPrompt(canvasId: string, instruction: string, modelOverride?: AiModelOverride): Promise<CanvasBuildEstimate>
  /** The Chat-mode pre-flight's columns: up to three routes (Fast / Balanced / Capable across the
   *  installed tools, like the caspian CLI's pre-flight), each estimated. `suggestedTier` is the
   *  triage's pick, marked and selected. Empty when there's nothing to choose between. */
  canvasBuildRouteOptions(canvasId: string, instruction: string, suggestedTier?: RouteTier): Promise<BuildRouteOption[]>
  /** A chat artefact's preview — `path` relative to the project's Artefacts/ folder. */
  canvasArtefactPreview(canvasId: string, path: string): Promise<ArtefactPreview>
  /** Opens a chat artefact in the system's default app ('open') or shows it in the file manager ('reveal'). */
  canvasArtefactOpen(canvasId: string, path: string, how: 'open' | 'reveal'): Promise<void>
  /** Applies a plain-language change to an AI-generated canvas: re-reads its source, asks
   *  the model for a revised version, and re-bundles it in place. By default the raw
   *  instruction first goes through the prompt enhancer so a vague request becomes a
   *  precise edit; pass `opts.refinePrompt: false` to use the instruction as-is. Rolls
   *  back if the revision doesn't compile. Reload the canvas iframe once this resolves.
   *  `opts.modelOverride`, if set, is what the proposal card's provider+model picker
   *  chose. Throws (with a user-facing message) for a canvas that wasn't made by
   *  `canvasDesignFromPrompt`; throws `CANCELLED_MESSAGE` if `canvasCancelDesign` was
   *  called while this was running (same Stop button, same quiet-stop handling as a
   *  fresh build — see that function's doc comment). */
  canvasReviseFromPrompt(
    canvasId: string,
    instruction: string,
    opts?: { refinePrompt?: boolean; modelOverride?: AiModelOverride; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }
  ): Promise<void>
  /** Copilot's full persisted chat transcript for this canvas, oldest first. */
  canvasCopilotChatGet(canvasId: string): Promise<CopilotChatMessage[]>
  /** The "Refine prompt" checkbox's own step, surfaced for review instead of running
   *  invisibly inside `canvasCopilotAsk`: a quick, cheap-model pass that cleans up the
   *  raw message (fixes typos/shorthand, resolves "it"/"that" using the canvas's own
   *  context) without changing its intent. Returns the rewritten text for the user to
   *  accept, edit, or discard in favor of what they originally typed — nothing is
   *  persisted to the chat transcript until they do. */
  canvasCopilotRefine(canvasId: string, message: string, picks?: CanvasPick[], images?: CanvasDesignImage[], files?: CanvasChatFile[]): Promise<{ refined: string }>
  /** Copilot's Stop: ends the refine or ask turn running on `canvasId` (it rejects); nothing
   *  from it is saved. A no-op when nothing is running. */
  canvasCopilotCancel(canvasId: string): Promise<void>
  /** One Copilot chat turn. Classifies the message as a QUESTION (answered directly —
   *  nothing is built, no candidate, no version bump) or a CHANGE (the assistant reply
   *  is a short plan; nothing is built yet either — the caller shows it for the user to
   *  confirm, then separately calls `canvasReviseFromPrompt` with the returned
   *  `assistantMessage.instruction` to actually build it). Both messages are persisted
   *  before this resolves. Throws (with a user-facing message) if there's no API key or
   *  the call fails. */
  /** `opts.refinePrompt` (default true, the "Refine prompt" checkbox above the chat
   *  input) runs a quick, cheap-model pass first — with the canvas's own context —
   *  to clean up the message and judge how big a described change is, so a tiny
   *  tweak doesn't spend a full turn of the user's chosen (often pricier) model.
   *  Off sends the message exactly as typed and always builds with the user's
   *  configured model. `opts.picks` is everything the user marked on the canvas with
   *  the pencil before sending (see `CanvasPick`) — given to the model as extra
   *  context on what "this" / "that" refers to, and shown as chips on the message. */
  canvasCopilotAsk(
    canvasId: string,
    message: string,
    opts?: { refinePrompt?: boolean; picks?: CanvasPick[]; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }
  ): Promise<{ userMessage: CopilotChatMessage; assistantMessage: CopilotChatMessage }>
  /** Cost/time card for a 'dataQuery' turn: what answering from its query results would take
   *  on `modelOverride` (or the turn's suggested model). No model call. */
  canvasCopilotEstimateDataAnswer(canvasId: string, turnId: string, modelOverride?: AiModelOverride): Promise<CanvasBuildEstimate>
  /** The person OK'd a 'dataQuery' turn: re-runs its queries on the data as it is now, answers
   *  from the results, and turns the message into an 'answer' in place (returned). Stoppable
   *  with `canvasCopilotCancel`. */
  canvasCopilotAnswerFromData(canvasId: string, turnId: string, modelOverride?: AiModelOverride): Promise<CopilotChatMessage>
  /** The person confirmed a 'dataChange' turn: runs it on the data as it is now (snapshotting
   *  every file it changes first) and marks the message 'applied' with its History entry, or
   *  'error'. Reload the canvas afterwards — its data changed underneath it. */
  canvasCopilotApplyDataChange(canvasId: string, turnId: string): Promise<CopilotChatMessage>
  /** The project's data history (History tab → Data changes), oldest first. */
  canvasDataHistoryGet(canvasId: string): Promise<DataHistoryEntry[]>
  /** Puts the data back the way it was just before entry `n` — recorded as a new entry. */
  canvasDataHistoryRestore(canvasId: string, n: number): Promise<void>
  /** The user declined a proposed change (or a data lookup or data change) without running
   *  it — marks that chat message 'dismissed' in place. */
  canvasCopilotDismissProposal(canvasId: string, turnId: string): Promise<void>
  /** Marks a confirmed proposal's outcome once its build settles: 'applied' looks up the
   *  version it just became; 'rejected' is the user rejecting the built candidate;
   *  'error' carries `detail` as the failure message. */
  canvasCopilotFinalizeProposal(
    canvasId: string,
    turnId: string,
    outcome: 'applied' | 'rejected' | 'error',
    detail?: string
  ): Promise<void>
  /** Whether a project's backend process is up now, and whether the user has switched it off (see `canvasBackendStop`). */
  canvasBackendStatus(canvasId: string): Promise<{ running: boolean; stoppedByUser: boolean }>
  /** Starts a project's backend now — installing its dependencies first if needed — and clears a user stop.
   *  Only for a project whose backend the user has approved. Progress arrives on `onCanvasBackendStatus`. */
  canvasBackendStart(canvasId: string): Promise<void>
  /** Stops a project's backend and keeps it stopped: calls from the project's page fail with a clear message
   *  instead of restarting it, until `canvasBackendStart`. */
  canvasBackendStop(canvasId: string): Promise<void>
  projectSettingsGet(canvasId: string): Promise<ProjectSettings>
  projectSettingsSet(canvasId: string, patch: Partial<ProjectSettings>): Promise<ProjectSettings>
  /** The project's local users (database.json) for the Database panel. */
  canvasDatabaseGet(canvasId: string): Promise<DatabaseInfo>
  /** The id of the page the project's iframe last loaded ("sign-in" for Caspian's own
   *  sign-in page), or null before any page has loaded. Drives the dock's page picker. */
  canvasCurrentPage(canvasId: string): Promise<string | null>
  /** Removes a user from database.json (and signs them out if they're signed in). */
  canvasDatabaseDeleteUser(canvasId: string, userId: string): Promise<void>
  /** Signs out whoever is signed in to this project inside Caspian. */
  canvasDatabaseSignOut(canvasId: string): Promise<void>
  /** The owner deleting a space from the Database tab (synced to the live site). */
  canvasDatabaseDeleteSpace(canvasId: string, spaceId: string): Promise<void>

  /** Which local AI tools (Claude, Codex, Gemini, Cursor, Devin, Grok) are installed here —
   *  what AI can run on without OpenRouter. */
  aiDetectLocalAgents(): Promise<LocalAgentStatus[]>
  /** Every AI tool and model for the AI models drawer, installed or not, on or off. */
  aiModelCatalog(): Promise<AiModelCatalog>
  /** Saves which tools and models Caspian may use (`~/.caspian/models.json`, shared with the CLI). */
  aiModelAccessSet(access: ModelAccess): Promise<ModelAccess>
  /** Whether an OpenRouter key is set, and where it comes from. Never the key itself. */
  aiKeyStatus(): Promise<OpenRouterKeyStatus>
  /** Saves your OpenRouter key on this computer; '' clears it. */
  aiKeySet(key: string): Promise<OpenRouterKeyStatus>
  /** What's turned off — cheap (one small file), unlike `aiModelCatalog`, which looks for tools. */
  aiModelAccessGet(): Promise<ModelAccess>
  /** Models on OpenRouter matching `query` (text, image and video), for adding to the OpenRouter list. */
  aiOpenRouterSearch(query: string): Promise<OpenRouterSearchResult>
  /** Disk, memory, GPU and Ollama checks for one open-source model. */
  ossCheck(id: string): Promise<OssCheckResult>
  /** Starts (or resumes) downloading and setting up an open-source model; runs on with the window closed. */
  ossSetup(id: string): Promise<void>
  /** Stops a download; what's downloaded is kept, so it resumes later. */
  ossCancel(id: string): Promise<void>
  /** Removes a downloaded model from this computer. */
  ossDelete(id: string): Promise<void>
  ossStates(): Promise<OssModelState[]>
  onOssStates(cb: (states: OssModelState[]) => void): () => void
  /** The Google account the Calendar and Gmail plugins use. */
  googleStatus(): Promise<GoogleStatus>
  /** "Sign in with Google" in the browser, asking for `plugin`'s permission; resolves when done. */
  googleConnect(plugin: GooglePluginId): Promise<GoogleStatus>
  googleDisconnect(): Promise<GoogleStatus>
  /** Saves your own Google OAuth client; an empty id clears it. */
  googleSetClient(id: string, secret: string): Promise<GoogleStatus>
  /** Plan usage of each installed local tool (the Token Usage drawer's bars). */
  aiLocalToolUsage(): Promise<LocalToolUsage[]>

  /** The project's context.md (created on first read for a user-owned project that has none;
   *  an old context.json is migrated here). */
  canvasContextGet(canvasId: string): Promise<CanvasContextInfo>
  /** The user's own edit. Refused while `busy`, and when `baseHash` isn't the file's current
   *  hash. Resolves with the new hash and any problems the checker now sees. */
  canvasContextSave(canvasId: string, text: string, baseHash: string): Promise<{ hash: string; problems: ContextProblem[] }>
  /** Cheap health check for the right sidebar's red "!" — no file is created. */
  canvasContextStatus(canvasId: string): Promise<{ busy: boolean; problems: ContextProblem[] }>
  /** Version history for an AI-generated canvas (empty info for any other canvas). */
  canvasVersionsGet(canvasId: string): Promise<CanvasVersionsInfo>
  /** Make version `n` the live one (copies it into dist/); abandons any pending candidate.
   *  Reload the canvas iframe afterwards. */
  canvasVersionSetCurrent(canvasId: string, n: number): Promise<void>
  /** Delete version `n` and every version after it (n must be ≥ 2). Reload afterwards. */
  canvasVersionDeleteFrom(canvasId: string, n: number): Promise<void>
  /** Resolve the pending candidate revision: accept commits it as the next version
   *  (discarding any versions after the one it branched from); reject restores the
   *  previously-live version. Reload afterwards. */
  canvasCandidateResolve(canvasId: string, accept: boolean): Promise<void>

  /** Commits the open vault (same contents/exclusions as `backupNow`) to the git
   *  repository configured in Settings → Backups, and pushes it. Throws a
   *  user-facing message — including `missingToolError('git', ...)` if Git isn't
   *  installed, or if the repo URL/token aren't set or don't work. Returns
   *  `unchanged: true` instead of a new commit if nothing changed since the last
   *  backup. */
  gitBackupNow(): Promise<GitBackupCommit & { unchanged?: boolean }>
  /** Up to 50 most recent commits in the git-backup repo, newest first. Empty
   *  array if nothing's been backed up there yet. */
  gitBackupList(): Promise<GitBackupCommit[]>
  /** Checks out commit `sha` from the git-backup repo and restores it — same
   *  `mode` semantics as `backupRestore`. */
  gitBackupRestore(sha: string, mode: RestoreMode): Promise<VaultInfo>
  /** Verifies the saved repo URL + token can be reached and authenticated,
   *  without backing anything up. Throws a user-facing message on failure. */
  gitBackupTest(): Promise<{ ok: true }>

  windowOpenNew(): Promise<void>

  appGetPrefs(): Promise<AppPrefs>
  appSetPrefs(patch: Partial<AppPrefs>): Promise<AppPrefs>
  pluginsChromeConnect(endpoint: string): Promise<ChromePageContext | null>
  pluginsChromeContext(): Promise<ChromePageContext | null>
  importPrepare(kind: 'file' | 'folder' | 'library', source?: LocalAgentId): Promise<ImportPreview | null>
  importCommit(canvasId: string | null, token: string, ids: string[]): Promise<ImportResult>
  importList(canvasId: string): Promise<ImportArchiveEntry[]>
  importRead(canvasId: string, id: string): Promise<string>
  skillsList(): Promise<CaspianSkill[]>
  skillsSave(id: string, content: string): Promise<CaspianSkill[]>
  skillsDelete(id: string): Promise<CaspianSkill[]>
  appGetVersion(): Promise<string>
  /** Fires the check; the result arrives asynchronously via `onUpdateStatus`, not the
   *  resolved value here (the same check may be triggered by startup, not this call). */
  appCheckForUpdates(): Promise<void>
  /** Downloads (if not already) and installs the update found by the last check, then
   *  quits and relaunches the app. Resolves only if it fails before that point. */
  appInstallUpdate(): Promise<void>
  /** This machine's cumulative recorded token usage, per provider — see
   *  `TokenUsageState`'s doc comment for what "usage" means here. */
  appGetTokenUsage(): Promise<TokenUsageState>
  /** Whether the bundled `caspian` command-line tool is on PATH (see main/cliInstall.ts). */
  appGetCliStatus(): Promise<CliStatus>
  /** Sessions the CLI left as temporary projects, newest first. */
  cliDraftsList(): Promise<CliDraft[]>
  /** Discards a draft (also done by the app once its project is built). */
  cliDraftRemove(id: string): Promise<void>
  /** Writes a build brief from a draft's summary (the same enhancer as the create modal's
   *  prompt step) — reviewed and editable before the usual pre-flight. Throws with a
   *  user-facing message when there's no model set up. */
  cliDraftBrief(id: string): Promise<{ title: string; prompt: string }>
  /** The CLI's background tasks and their recent runs. */
  cliTasksList(): Promise<CliTasksState>
  /** Runs a task now (in the background), or changes it — through the CLI itself, so it stays
   *  the one writer. Throws with the CLI's own message. */
  cliTaskAction(id: string, action: CliTaskAction): Promise<void>
  /** A run's full output (its log, else its reply). */
  cliTaskLog(taskId: string, runId: string): Promise<string>
  /** Adds a task (through the CLI). Resolves with what the CLI said. */
  cliTaskAdd(input: CliTaskAddInput): Promise<string>
  /** A draft became `canvasId` in the open Workbench: its tasks follow it, then the draft goes. */
  cliDraftPromoted(draftId: string, canvasId: string): Promise<void>
  /** "Do it" on a 'task' turn: runs its action through the CLI and settles the message
   *  ('applied' or 'error'), returned. */
  canvasCopilotApplyTask(canvasId: string, turnId: string): Promise<CopilotChatMessage>
  /** Starts the video a 'media' turn offered, on `model`. It's made in the background; the
   *  chat hears `onCopilotChatChanged` when it's saved (or fails). */
  canvasCopilotMakeVideo(canvasId: string, turnId: string, model: string): Promise<CopilotChatMessage>

  /** The open folder changed on disk — re-list folders and files. */
  onVaultChanged(cb: () => void): () => void
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void
  onCliDraftsChanged(cb: () => void): () => void
  onCliTasksChanged(cb: () => void): () => void
  onCanvasDesignProgress(cb: (progress: CanvasDesignProgress) => void): () => void
  /** Fired when a canvas's backend process status changes (installing/running/crashed/error). */
  onCanvasBackendStatus(cb: (status: { canvasId: string; status: 'installing' | 'running' | 'stopped' | 'crashed' | 'error'; message?: string }) => void): () => void
  /** Fired right after any real model call records usage (see `appGetTokenUsage`) —
   *  the full updated state, so the Token Usage panel can update live during a
   *  streaming build instead of only on next mount. */
  onTokenUsageChanged(cb: (usage: TokenUsageState) => void): () => void
  /** A project's Copilot chat gained a message the panel didn't send itself — the summary
   *  posted after the project is created or a change to it is accepted. */
  onCopilotChatChanged(cb: (e: { canvasId: string }) => void): () => void
  /** A project's context file became busy (a model call started) or free again. */
  onCanvasContextBusy(cb: (e: { canvasId: string; busy: boolean }) => void): () => void
  /** Someone signed in to / out of a project inside Caspian (or was removed). */
  onCanvasAuthChanged(cb: (e: { canvasId: string; user: PublicUser | null; source: 'page' | 'host' }) => void): () => void
}

export interface OpenRouterKeyStatus {
  /** 'env': OPENROUTER_API_KEY (it wins). 'file': saved on this computer. null: no key. */
  source: 'env' | 'file' | null
}
