import { renameWithRetry } from './vault/vaultManager'
import { randomUUID } from 'crypto'
import { readJsonFileSync } from '../../cli/src/jsonFile.js'
import { app, safeStorage } from 'electron'
import { openrouterKey } from '../../cli/src/openrouter.js'
import { openToken, tokenToSave } from './canvas/gitToken'
import { promises as fs } from 'fs'
import path from 'path'
import { readPluginSettings, writePluginSettings } from './caspianWorkspace'
import { enabledModels, modelEnabled, readModelAccess } from '../../cli/src/modelAccess.js'
import { proTextModels } from '../../cli/src/proModels.js'
import {
  CASPIAN_PRO,
  type AiModelOverride,
  type AiProvider,
  type AiSettings,
  type AppPrefs,
  type GitBackupSettings,
  LOCAL_AGENTS,
  LOCAL_AGENT_MODELS,
  OPEN_SOURCE_MODELS,
  type LocalAgentId,
  type TokenUsageEntry,
  type TokenUsageState
} from '../../shared/ipc'

export interface AppSettings {
  lastVaultPath?: string
  /** Most-recently-opened first, deduped, capped — backs the vault-switcher popup. */
  recentVaultPaths?: string[]
  /** Whether to silently check for app updates on startup. Defaults to on — see
   *  readAppPrefs, which is what everything outside this file should read instead of
   *  this raw (possibly-undefined) field. */
  autoCheckUpdates?: boolean
  /** Legacy: API keys from older versions. Never read, never removed. */
  anthropicApiKey?: string
  /** The saved default OpenRouter model. Older installs may still have other providers'
   *  settings (and keys) in here; `resolveAiSettings` ignores them and writes leave them be. */
  ai?: AiSettings
  /** Settings for the git-based backup fallback (Settings → Backups). Stored here
   *  rather than the vault, same reasoning as `ai`: the token shouldn't travel
   *  with a shared vault. Plaintext on this machine only, same posture as an AI
   *  provider's key above — see gitBackup.ts. */
  gitBackup?: GitBackupSettings
  /** Local (not UTC) calendar date, `YYYY-MM-DD`, of the last automatic git backup —
   *  lets the hourly scheduler fire at most once per day per `gitBackup.hour`
   *  without also needing a minimum-spacing window. */
  lastGitBackupDate?: string
  /** Whether the first-run onboarding wizard has been shown and finished/skipped.
   *  See AppPrefs.onboardingCompleted. */
  onboardingCompleted?: boolean
  /** Cumulative recorded token usage per model (Token Usage drawer) — see `recordTokenUsage`. */
  tokenUsage?: TokenUsageState
  /** See AppPrefs.projectAgent. */
  projectAgent?: boolean
  /** See AppPrefs.localAgent. */
  localAgent?: LocalAgentId | null
  /** See AppPrefs.localAgentModels. */
  localAgentModels?: Partial<Record<LocalAgentId, string>>
  /** See AppPrefs.openSourceModel. */
  openSourceModel?: string | null
  /** See AppPrefs.copilotRefinePrompt. */
  copilotRefinePrompt?: boolean
  plugins?: AppPrefs['plugins']
}

const MAX_RECENT_VAULTS = 8

function settingsPath(): string {
  return path.join(app.getPath('userData'), 'caspian-app-settings.json')
}

export async function readAppSettings(): Promise<AppSettings> {
  return readJsonFileSync<AppSettings>(settingsPath()) ?? {}
}

export async function writeAppSettings(settings: AppSettings): Promise<void> {
  await fs.mkdir(path.dirname(settingsPath()), { recursive: true })
  // Written aside and renamed: a half-written file must never be read back as a damaged one.
  const tmp = `${settingsPath()}.${randomUUID()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(settings, null, 2), 'utf-8')
  await renameWithRetry(tmp, settingsPath())
}

/** Records a vault as the last-opened one and bumps it to the front of the recents list. */
export async function recordVaultOpened(vaultPath: string): Promise<void> {
  const current = await readAppSettings()
  const recentVaultPaths = [vaultPath, ...(current.recentVaultPaths ?? []).filter((p) => p !== vaultPath)].slice(
    0,
    MAX_RECENT_VAULTS
  )
  await writeAppSettings({ ...current, lastVaultPath: vaultPath, recentVaultPaths })
}

/** Normalise whatever's on disk into a complete `AiSettings`: OpenRouter with a known
 *  model (else its default). Settings for providers the app no longer has are ignored. */
export function resolveAiSettings(s: AppSettings): AiSettings {
  const saved = (s.ai?.providers as Partial<AiSettings['providers']> | undefined)?.caspian?.model
  const known = saved && proTextModels(readModelAccess()).some((m) => m.id === saved) ? saved : CASPIAN_PRO.defaultModel
  return { activeProvider: 'caspian', providers: { caspian: { model: usableProModel(known) ?? known } } }
}

/** `model` if it's on in the AI models drawer, else the first OpenRouter model that is; null
 *  when OpenRouter is turned off (or every model of it is). */
export function usableProModel(model: string): string | null {
  if (modelEnabled('caspian-pro', model)) return model
  return enabledModels('caspian-pro', proTextModels(readModelAccess()))[0]?.id ?? null
}

/** The cheap OpenRouter model (refine passes, small changes, Fast) — or `fallback` (the model
 *  the call was going to use anyway) when the cheap one is turned off. */
export function proCheapModel(fallback: string): string {
  return modelEnabled('caspian-pro', CASPIAN_PRO.cheapModel) ? CASPIAN_PRO.cheapModel : fallback
}

/** A local tool's model pick, unless it's turned off — then the tool's first model still on.
 *  No pick normally means the tool's own default; once any of its models is turned off, that
 *  default might be one of them, so the first model still on is named instead. */
function usableLocalModel(agent: LocalAgentId, model: string | undefined): string | undefined {
  if (model ? modelEnabled(agent, model) : !readModelAccess().disabledModels[agent]?.length) return model
  return enabledModels(agent, LOCAL_AGENT_MODELS[agent])[0]?.id ?? model
}

/** Normalise whatever's on disk into a complete `GitBackupSettings` — mirrors
 *  `resolveAiSettings`: every field defaulted so callers never see `undefined`. */
export function resolveGitBackupSettings(s: AppSettings): GitBackupSettings {
  const saved = s.gitBackup
  const hour = typeof saved?.hour === 'number' && saved.hour >= 0 && saved.hour <= 23 ? Math.floor(saved.hour) : 3
  return {
    repoUrl: saved?.repoUrl ?? '',
    branch: saved?.branch?.trim() || 'main',
    token: openToken(saved?.token ?? '', safeStorage),
    enabled: saved?.enabled ?? false,
    hour
  }
}

/** A saved local-tool pick, if it's one the app still knows. */
function knownOpenSourceModel(id: unknown): string | null {
  return OPEN_SOURCE_MODELS.some((m) => m.id === id) ? (id as string) : null
}

function knownLocalAgent(id: unknown): LocalAgentId | null {
  return LOCAL_AGENTS.some((a) => a.id === id) ? (id as LocalAgentId) : null
}

/** A model id as passed to a tool's model flag. Cursor's ids come from the account, so they
 *  can't be checked against a fixed list — only that it's a plausible id (it lands in a
 *  command line, so no spaces or shell characters). */
function validModelId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w.:\/\[\]-]{1,100}$/.test(id)
}

/** The saved per-tool model picks, with unknown tools and malformed ids dropped. */
function knownLocalAgentModels(saved: unknown): Partial<Record<LocalAgentId, string>> {
  const out: Partial<Record<LocalAgentId, string>> = {}
  if (!saved || typeof saved !== 'object') return out
  for (const [id, model] of Object.entries(saved)) {
    const agent = knownLocalAgent(id)
    if (agent && validModelId(model)) out[agent] = model
  }
  return out
}

function toPrefs(s: AppSettings): AppPrefs {
  const ai = resolveAiSettings(s)
  return {
    autoCheckUpdates: s.autoCheckUpdates ?? true,
    ai,
    gitBackup: resolveGitBackupSettings(s),
    onboardingCompleted: s.onboardingCompleted ?? false,
    projectAgent: s.projectAgent ?? false,
    localAgent: knownLocalAgent(s.localAgent),
    localAgentModels: knownLocalAgentModels(s.localAgentModels),
    openSourceModel: knownOpenSourceModel(s.openSourceModel),
    copilotRefinePrompt: s.copilotRefinePrompt ?? true,
    plugins: {
      camera: s.plugins?.camera === true,
      chrome: s.plugins?.chrome === true,
      chromeEndpoint: typeof s.plugins?.chromeEndpoint === 'string' ? s.plugins.chromeEndpoint : 'http://127.0.0.1:9222',
      googleCalendar: s.plugins?.googleCalendar === true,
      gmail: s.plugins?.gmail === true
    }
  }
}

export async function readAppPrefs(): Promise<AppPrefs> {
  const prefs = toPrefs(await readAppSettings())
  return { ...prefs, plugins: await readPluginSettings(prefs.plugins) }
}

export async function writeAppPrefs(patch: Partial<AppPrefs>): Promise<AppPrefs> {
  const current = await readAppSettings()
  const { ai: aiPatch, gitBackup: gitBackupPatch, localAgentModels: modelsPatch, plugins: pluginsPatch, ...rest } = patch
  const next: AppSettings = { ...current, ...rest }
  if (pluginsPatch) {
    next.plugins = { ...toPrefs(current).plugins, ...pluginsPatch }
    await writePluginSettings(next.plugins)
  }
  if ('localAgent' in rest) next.localAgent = knownLocalAgent(rest.localAgent)
  if ('openSourceModel' in rest) next.openSourceModel = knownOpenSourceModel(rest.openSourceModel)
  // Merged per tool, so one dropdown's change never wipes another tool's pick; null clears.
  if (modelsPatch) {
    const merged: Record<string, unknown> = { ...knownLocalAgentModels(current.localAgentModels) }
    for (const [id, model] of Object.entries(modelsPatch)) {
      if (model === null) delete merged[id]
      else merged[id] = model
    }
    next.localAgentModels = knownLocalAgentModels(merged)
  }

  // Only the model this version uses is written. Anything older versions saved beside it (other
  // providers, their API keys) is ignored and left exactly as it was.
  if (aiPatch) {
    const resolved = resolveAiSettings({ ...next, ai: aiPatch })
    const old = current.ai as unknown as { providers?: Record<string, unknown> } | undefined
    next.ai = { ...old, ...resolved, providers: { ...old?.providers, ...resolved.providers } } as AiSettings
  }

  // Same full-block-replace convention as `ai` — the panel always sends the
  // whole settings object back on save, never a sparse patch.
  if (gitBackupPatch) {
    const saving = resolveGitBackupSettings({ ...next, gitBackup: gitBackupPatch })
    saving.token = tokenToSave(saving.token, current.gitBackup?.token ?? '', safeStorage)
    next.gitBackup = saving
  }

  await writeAppSettings(next)
  return { ...toPrefs(next), plugins: await readPluginSettings(toPrefs(next).plugins) }
}

/** This machine's cumulative recorded usage, per model (empty object if none yet). Entries
 *  from older versions (keyed by provider name, not a "<vendor>/<model>" id) are left out. */
export async function readTokenUsage(): Promise<TokenUsageState> {
  const all = (await readAppSettings()).tokenUsage ?? {}
  return Object.fromEntries(Object.entries(all).filter(([model]) => model.includes('/')))
}

/** Adds one call's usage onto `model`'s running total. Returns the full updated state so
 *  the caller can broadcast it. */
export async function recordTokenUsage(
  model: string,
  usage: { promptTokens: number; completionTokens: number }
): Promise<TokenUsageState> {
  const current = await readAppSettings()
  const existing = current.tokenUsage?.[model]
  const next: TokenUsageEntry = {
    promptTokens: (existing?.promptTokens ?? 0) + usage.promptTokens,
    completionTokens: (existing?.completionTokens ?? 0) + usage.completionTokens,
    totalTokens: (existing?.totalTokens ?? 0) + usage.promptTokens + usage.completionTokens,
    calls: (existing?.calls ?? 0) + 1,
    lastUsedAt: new Date().toISOString()
  }
  const tokenUsage: TokenUsageState = { ...current.tokenUsage, [model]: next }
  await writeAppSettings({ ...current, tokenUsage })
  return readTokenUsage()
}

export interface ResolvedModelConfig {
  provider: AiProvider
  /** An OpenRouter model id, or `local/<tool>` when `localAgent` is set. */
  model: string
  /** Your OpenRouter key; empty when none is set. */
  apiKey: string
  /** Set when this call runs on a local AI tool (Claude Code, Codex, …) instead of OpenRouter
   *  — see main/canvas/localAgents.ts. */
  localAgent?: LocalAgentId
  /** The model the local tool should run (its dropdown pick); unset = the tool's own default. */
  localModel?: string
  /** Set when this call runs on a downloaded open-source model (its Ollama tag) — see
   *  main/canvas/openSource.ts. `model` is then `oss/<tag>`. */
  openSource?: string
  /** The picked tool was low on its plan limits: "Claude skipped: 5h 97% used" when another
   *  tool runs this call instead, "Claude may hit its plan limit: …" when none had room. */
  planNote?: string
  /** Set with `planNote` when another tool runs this call instead of the picked one. */
  planSkipped?: boolean
}

/** Whether an AI call can run at all: on OpenRouter (a key), a local tool or an open-source model. */
export function aiReady(cfg: ResolvedModelConfig): boolean {
  return !!cfg.localAgent || !!cfg.openSource || !!cfg.apiKey
}

/** What every AI call runs against: the local AI tool picked in Copilot, when one is picked and
 *  still installed; otherwise OpenRouter — the saved default model (or `override`'s model for
 *  this one call — the confirm cards' model dropdown) and your own key.
 *
 *  A picked tool whose plan is nearly out, or too low for `needTokens` (a confirm card's
 *  estimate), is skipped for this call — as the caspian CLI's autopilot does — in favour of
 *  another installed tool with room that has run before (so it's logged in). The pick itself
 *  stays. No tool with room: the picked one runs anyway, with a warning in `planNote`. Never
 *  falls back to OpenRouter, which would spend your credit unasked. */
export async function resolveModelConfig(
  override?: AiModelOverride,
  opts?: { needTokens?: number }
): Promise<ResolvedModelConfig> {
  const settings = await readAppSettings()
  const ai = resolveAiSettings(settings)
  // A pre-flight option column routes this one run (a tool and model, or null for OpenRouter)
  // without changing the saved pick.
  const { isOpenSourceUsable } = await import('./canvas/openSource')
  const oss = (id: string): ResolvedModelConfig => ({ provider: 'caspian', model: `oss/${id}`, apiKey: '', openSource: id })
  // A pre-flight column on an open-source model.
  if (override?.openSource && isOpenSourceUsable(override.openSource)) return oss(override.openSource)
  const routed = override !== undefined && override.localAgent !== undefined
  const local = routed ? knownLocalAgent(override.localAgent) : knownLocalAgent(settings.localAgent)
  if (local) {
    const { isLocalAgentUsable } = await import('./canvas/localAgents')
    if (isLocalAgentUsable(local)) {
      const models = knownLocalAgentModels(settings.localAgentModels)
      const localModel = usableLocalModel(local, routed ? override.localModel : models[local])
      const picked: ResolvedModelConfig = { provider: 'caspian', model: `local/${local}`, apiKey: '', localAgent: local, localModel }
      const { headroom, labelOf, usageOf } = await import('./canvas/planLimits')
      const need = opts?.needTokens ?? 0
      const room = headroom(await usageOf(local), need)
      if (room.ok) return picked
      const ranBefore = (id: LocalAgentId, u: Awaited<ReturnType<typeof usageOf>>): boolean =>
        !!u.limits || !!u.tokensByDay || !!settings.tokenUsage?.[`local/${id}`]
      const others = await Promise.all(
        LOCAL_AGENTS.filter((a) => a.id !== local && isLocalAgentUsable(a.id)).map(async (a) => ({ id: a.id, usage: await usageOf(a.id) }))
      )
      // Tools with a limit reading first: their room is known, not just assumed.
      const alt = others
        .filter((o) => ranBefore(o.id, o.usage) && headroom(o.usage, need).ok)
        .sort((a, b) => Number(!!b.usage.limits) - Number(!!a.usage.limits))[0]
      if (!alt) return { ...picked, planNote: `${labelOf(local)} may hit its plan limit: ${room.why}` }
      return { ...picked, model: `local/${alt.id}`, localAgent: alt.id, localModel: usableLocalModel(alt.id, models[alt.id]), planNote: `${labelOf(local)} skipped: ${room.why}`, planSkipped: true }
    }
  }
  if (!routed && !local && settings.openSourceModel && isOpenSourceUsable(settings.openSourceModel)) return oss(settings.openSourceModel)
  // OpenRouter turned off in the AI models drawer: no credential, so the call isn't ready (aiReady).
  const wanted = override?.model ?? ai.providers.caspian.model
  const proModel = usableProModel(wanted)
  return { provider: 'caspian', model: proModel ?? wanted, apiKey: proModel ? openrouterKey() ?? '' : '' }
}
