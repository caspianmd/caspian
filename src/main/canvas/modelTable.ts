import shippedTable from '../../../cli/model-table.json'
import { app } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { OPEN_SOURCE_MODELS } from '../../../shared/ipc'
import { readModelAccess } from '../../../cli/src/modelAccess.js'
/** The model maker a table section is for — OpenRouter's "<vendor>/<model>" ids map onto
 *  these through `openRouterVendors` (e.g. "google" → "gemini"). */
type Vendor = string

// The tables the pre-flight cost/time estimate (and the build planner it mirrors) reads:
// per-model $/M-token pricing + throughput, and per-model context/output ceilings.
//
// The LIVE copy is `model-table.json` on the `main` branch of the public
// `caspianmd/caspian` repo — fetched at runtime (see `getModelTable`) so pricing and
// limits can be corrected without shipping a new installer. The copy shipped with the build
// (cli/model-table.json, kept equal to the repository's) covers never having been online; the
// tables below only fill in a section a damaged file is missing.

/** Provider's real ceiling on a single response's output tokens, and total context
 *  window — used only to plan how many steps a build needs (`planBuildSteps` below), not
 *  for the model call itself. Figures are approximate; update as real limits change.
 *  Keyed like `MODEL_PRICING` (provider, then model id; OpenRouter reuses the matching
 *  native provider's table via `lookupCapability`). A model not listed here falls back to
 *  `DEFAULT_CAPABILITY`, which assumes a modest output cap — safer to over-split a
 *  capable model's build into a few extra steps than to under-split a limited one into a
 *  request it'll cut off. */
export interface ModelCapability {
  contextWindow: number
  maxOutputTokens: number
}
const DEFAULT_CAPABILITY: ModelCapability = { contextWindow: 128000, maxOutputTokens: 8000 }

// Verified 2026-11 against each provider's own published docs (platform.claude.com,
// developers.openai.com, ai.google.dev) — the previous numbers here were stale guesses,
// off by as much as 8x on max output. That mattered for more than cost/time estimates:
// `planBuildSteps` sizes every step off `maxOutputTokens`, so an undersized figure forced
// a model into steps far smaller than it can actually handle, which is what was causing
// real "too large to finish in one response" truncation on builds that should easily fit.
//
// Anthropic (platform.claude.com/docs/en/models/overview + .../about-claude/pricing):
// every current/legacy model from Claude Opus 4.7 onward shares 1M context / 128K max
// output; only Claude Haiku 4.5 is the smaller-ceiling outlier at 200K / 64K.
const ANTHROPIC_STANDARD_CAPABILITY: ModelCapability = { contextWindow: 1_000_000, maxOutputTokens: 128_000 }
const ANTHROPIC_HAIKU_CAPABILITY: ModelCapability = { contextWindow: 200_000, maxOutputTokens: 64_000 }
const MODEL_CAPABILITY: Partial<Record<Vendor, Record<string, ModelCapability>>> = {
  anthropic: {
    'claude-opus-5-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-opus-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-opus-4-8': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-opus-4-7': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-sonnet-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-sonnet-5-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-haiku-5-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-sonnet-4-6': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-fable-5-1': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-fable-5': ANTHROPIC_STANDARD_CAPABILITY,
    'claude-haiku-4-5-20251001': ANTHROPIC_HAIKU_CAPABILITY
  },
  // developers.openai.com/api/docs/models: GPT-6 Astra and every GPT-5.6 variant are
  // confirmed at 1.05M / 128K; GPT-5.5 confirmed 1.05M / 128K; GPT-5.4 mini and GPT-5
  // confirmed 400K / 128K. "gpt-5.5-instant" and "gpt-5.4-thinking" aren't listed under
  // those exact names in the current docs — sized to the same-generation pattern above
  // rather than left at the old, much-too-small guess.
  openai: {
    'gpt-6-astra': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-6.1-sol': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-6.1-terra': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-6-luna': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.6-sol': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.6-terra': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.6-luna': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.5-instant': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.5': { contextWindow: 1_050_000, maxOutputTokens: 128_000 },
    'gpt-5.4-mini': { contextWindow: 400_000, maxOutputTokens: 128_000 },
    'gpt-5.4-thinking': { contextWindow: 400_000, maxOutputTokens: 128_000 },
    'gpt-5': { contextWindow: 400_000, maxOutputTokens: 128_000 }
  },
  // ai.google.dev/gemini-api/docs/models: Gemini 3.5 Flash and Gemini 2.5 Pro both
  // confirmed at 1,048,576 input / 65,536 output tokens — applied to every model in the
  // family below (Google has kept this ceiling consistent across the whole 2.5/3.x line).
  gemini: {
    'gemini-4-argon': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.8-flash': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.7-flash': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.6-flash': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.1-flash-lite': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.5-flash-lite': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.5-flash': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.1-pro-preview': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-3.1-pro': { contextWindow: 1_048_576, maxOutputTokens: 65_536 },
    'gemini-2.5-pro': { contextWindow: 1_048_576, maxOutputTokens: 65_536 }
  },
  xai: {
    'grok-4.7': { contextWindow: 500_000, maxOutputTokens: 128_000 },
    'grok-4.6': { contextWindow: 500_000, maxOutputTokens: 128_000 },
    'grok-4.5': { contextWindow: 500_000, maxOutputTokens: 128_000 }
  }
}

/** Rough $/M-token list pricing and throughput, used only for the pre-build cost/time
 *  estimate — never for real billing or the model call
 *  itself. Figures are approximate; update as real pricing changes. Keyed by provider,
 *  then model id (OpenRouter ids are "<vendor>/<model>" — see `lookupPricing` below).
 *  A model/tier not listed here falls back to `DEFAULT_PRICING`. */
export interface ModelPricing {
  inputPerM: number
  outputPerM: number
  /** Assumed output throughput, tokens/sec — drives the estimated build time. */
  tokensPerSec: number
}
const DEFAULT_PRICING: ModelPricing = { inputPerM: 3, outputPerM: 15, tokensPerSec: 60 }
// Verified 2026-11 against each provider's own pricing pages (platform.claude.com/docs/
// en/about-claude/pricing, developers.openai.com/api/docs/pricing, ai.google.dev/
// gemini-api/docs/pricing) — see the matching note on `MODEL_CAPABILITY` above for why
// these were wrong before. `tokensPerSec` has no official source (throughput isn't
// published); those stay heuristic, sized relative to each model's tier.
const MODEL_PRICING: Partial<Record<Vendor, Record<string, ModelPricing>>> = {
  anthropic: {
    'claude-opus-5-5': { inputPerM: 4, outputPerM: 20, tokensPerSec: 40 },
    'claude-opus-5': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 },
    'claude-opus-4-8': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 },
    'claude-opus-4-7': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 },
    'claude-sonnet-5': { inputPerM: 2, outputPerM: 10, tokensPerSec: 60 },
    'claude-sonnet-5-5': { inputPerM: 2, outputPerM: 10, tokensPerSec: 60 },
    'claude-haiku-5-5': { inputPerM: 0.1, outputPerM: 0.5, tokensPerSec: 140 },
    'claude-sonnet-4-6': { inputPerM: 3, outputPerM: 15, tokensPerSec: 60 },
    'claude-fable-5-1': { inputPerM: 10, outputPerM: 50, tokensPerSec: 35 },
    'claude-fable-5': { inputPerM: 10, outputPerM: 50, tokensPerSec: 35 },
    'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 }
  },
  openai: {
    'gpt-6-astra': { inputPerM: 10, outputPerM: 50, tokensPerSec: 40 },
    'gpt-6.1-sol': { inputPerM: 2, outputPerM: 10, tokensPerSec: 105 },
    'gpt-6.1-terra': { inputPerM: 1, outputPerM: 5, tokensPerSec: 90 },
    'gpt-6-luna': { inputPerM: 0.1, outputPerM: 0.5, tokensPerSec: 140 },
    'gpt-5.6-sol': { inputPerM: 4, outputPerM: 20, tokensPerSec: 55 },
    'gpt-5.6-terra': { inputPerM: 2, outputPerM: 12, tokensPerSec: 65 },
    'gpt-5.6-luna': { inputPerM: 0.2, outputPerM: 1.2, tokensPerSec: 130 },
    // Not listed under this exact name in current docs — estimated in line with the
    // 5.6 generation's fast/cheap "Luna" tier rather than left at the old guess.
    'gpt-5.5-instant': { inputPerM: 0.25, outputPerM: 1.5, tokensPerSec: 125 },
    'gpt-5.5': { inputPerM: 5, outputPerM: 30, tokensPerSec: 50 },
    'gpt-5.4-mini': { inputPerM: 0.75, outputPerM: 4.5, tokensPerSec: 110 },
    // Not listed under this exact name either — estimated above gpt-5's rate for a
    // reasoning/"thinking" variant of the same generation.
    'gpt-5.4-thinking': { inputPerM: 2, outputPerM: 16, tokensPerSec: 45 },
    'gpt-5': { inputPerM: 1.25, outputPerM: 10, tokensPerSec: 60 }
  },
  gemini: {
    'gemini-4-argon': { inputPerM: 2, outputPerM: 10, tokensPerSec: 45 },
    'gemini-3.8-flash': { inputPerM: 0.75, outputPerM: 3.75, tokensPerSec: 110 },
    'gemini-3.7-flash': { inputPerM: 0.75, outputPerM: 3.75, tokensPerSec: 110 },
    'gemini-3.6-flash': { inputPerM: 0.75, outputPerM: 3.75, tokensPerSec: 110 },
    'gemini-3.1-flash-lite': { inputPerM: 0.25, outputPerM: 1.5, tokensPerSec: 140 },
    'gemini-3.5-flash-lite': { inputPerM: 0.3, outputPerM: 2.5, tokensPerSec: 140 },
    'gemini-3.5-flash': { inputPerM: 1.5, outputPerM: 9, tokensPerSec: 100 },
    'gemini-3.1-pro-preview': { inputPerM: 2, outputPerM: 12, tokensPerSec: 55 },
    'gemini-3.1-pro': { inputPerM: 2, outputPerM: 12, tokensPerSec: 55 },
    'gemini-2.5-pro': { inputPerM: 1.25, outputPerM: 10, tokensPerSec: 55 }
  },
  xai: {
    'grok-4.7': { inputPerM: 2, outputPerM: 6, tokensPerSec: 60 },
    'grok-4.6': { inputPerM: 2, outputPerM: 6, tokensPerSec: 60 },
    'grok-4.5': { inputPerM: 2, outputPerM: 6, tokensPerSec: 60 }
  }
}
/** OpenRouter ids are "<vendor>/<model>" — reuse the matching native provider's table
 *  (stripping the vendor prefix) so we don't have to duplicate every entry above. */
const OPENROUTER_VENDOR_PROVIDER: Record<string, Vendor> = {
  anthropic: 'anthropic',
  openai: 'openai',
  google: 'gemini',
  'x-ai': 'xai'
}

// ---- Live table ---------------------------------------------------------------------

type ProviderTable<T> = Partial<Record<Vendor, Record<string, T>>>

/** One complete snapshot of everything the estimate needs — the shape of the remote
 *  `model-table.json` too (plus its `schemaVersion`/`updated` bookkeeping fields). */
export interface ModelTable {
  pricing: ProviderTable<ModelPricing>
  capability: ProviderTable<ModelCapability>
  /** What a model the table doesn't list falls back to. */
  defaultPricing: ModelPricing
  defaultCapability: ModelCapability
  /** OpenRouter "<vendor>/<model>" ids resolve through the matching native provider's
   *  entries — vendor prefix -> provider. */
  openRouterVendors: Record<string, Vendor>
}

const BUNDLED_TABLE: ModelTable = {
  pricing: MODEL_PRICING,
  capability: MODEL_CAPABILITY,
  defaultPricing: DEFAULT_PRICING,
  defaultCapability: DEFAULT_CAPABILITY,
  openRouterVendors: OPENROUTER_VENDOR_PROVIDER
}

const REMOTE_TABLE_URL =
  process.env.CASPIAN_MODEL_TABLE_URL ?? 'https://raw.githubusercontent.com/caspianmd/caspian/main/model-table.json'
/** How long a fetched table is reused before the next estimate re-checks the remote. */
const TABLE_TTL_MS = 10 * 60 * 1000
/** After a failed fetch (offline, GitHub down), don't retry — and don't make an estimate
 *  wait on the timeout again — for this long. */
const FETCH_BACKOFF_MS = 60 * 1000
const FETCH_TIMEOUT_MS = 4000

let current: { table: ModelTable; fetchedAt: number } | null = null
let cacheLoaded = false
let lastFailAt = 0
let inflight: Promise<void> | null = null

function cachePath(): string {
  return path.join(app.getPath('userData'), 'caspian-model-table.json')
}

function isPositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

function parsePricing(v: unknown): ModelPricing | null {
  const p = v as Partial<ModelPricing> | null
  return p && isPositive(p.inputPerM) && isPositive(p.outputPerM) && isPositive(p.tokensPerSec)
    ? { inputPerM: p.inputPerM, outputPerM: p.outputPerM, tokensPerSec: p.tokensPerSec }
    : null
}

function parseCapability(v: unknown): ModelCapability | null {
  const c = v as Partial<ModelCapability> | null
  return c && isPositive(c.contextWindow) && isPositive(c.maxOutputTokens)
    ? { contextWindow: c.contextWindow, maxOutputTokens: c.maxOutputTokens }
    : null
}

function parseProviderTable<T>(raw: unknown, parseEntry: (v: unknown) => T | null): ProviderTable<T> | null {
  if (!raw || typeof raw !== 'object') return null
  const out: ProviderTable<T> = {}
  for (const [provider, models] of Object.entries(raw as Record<string, unknown>)) {
    if (!models || typeof models !== 'object') continue
    const entries: Record<string, T> = {}
    for (const [id, entry] of Object.entries(models as Record<string, unknown>)) {
      const parsed = parseEntry(entry)
      if (parsed) entries[id] = parsed
    }
    out[provider] = entries
  }
  return out
}

/** Turns untrusted JSON (the network response or the on-disk copy of it) into a table,
 *  dropping any malformed entry rather than trusting it. A section that is missing
 *  entirely falls back to the bundled one, so a partial file can't leave the estimate
 *  with no numbers at all. Returns null when the payload isn't a table at all. */
function parseModelTable(json: unknown): ModelTable | null {
  if (!json || typeof json !== 'object') return null
  const j = json as Record<string, unknown>
  const pricing = parseProviderTable(j.pricing, parsePricing)
  const capability = parseProviderTable(j.capability, parseCapability)
  if (!pricing && !capability) return null
  const defaults = (j.defaults ?? {}) as Record<string, unknown>
  const vendors: Record<string, Vendor> = {}
  if (j.openRouterVendors && typeof j.openRouterVendors === 'object') {
    for (const [vendor, provider] of Object.entries(j.openRouterVendors as Record<string, unknown>)) {
      if (typeof provider === 'string') vendors[vendor] = provider
    }
  }
  return {
    pricing: pricing ?? BUNDLED_TABLE.pricing,
    capability: capability ?? BUNDLED_TABLE.capability,
    defaultPricing: parsePricing(defaults.pricing) ?? BUNDLED_TABLE.defaultPricing,
    defaultCapability: parseCapability(defaults.capability) ?? BUNDLED_TABLE.defaultCapability,
    openRouterVendors: Object.keys(vendors).length > 0 ? vendors : BUNDLED_TABLE.openRouterVendors
  }
}

const SHIPPED_TABLE = parseModelTable(shippedTable) ?? BUNDLED_TABLE

async function loadDiskCache(): Promise<void> {
  cacheLoaded = true
  try {
    const table = parseModelTable(JSON.parse(await fs.readFile(cachePath(), 'utf-8')))
    // fetchedAt 0 = "usable, but already stale" — the next estimate still tries the remote.
    if (table && !current) current = { table, fetchedAt: 0 }
  } catch {
    /* no cached copy yet, or it's unreadable — bundled defaults cover it */
  }
}

async function refreshFromRemote(): Promise<void> {
  try {
    const res = await fetch(REMOTE_TABLE_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const raw: unknown = await res.json()
    const table = parseModelTable(raw)
    if (!table) throw new Error('not a model table')
    current = { table, fetchedAt: Date.now() }
    lastFailAt = 0
    // Write-then-rename so quitting mid-write can never leave a truncated cache behind.
    const tmp = `${cachePath()}.tmp`
    void fs
      .writeFile(tmp, JSON.stringify(raw), 'utf-8')
      .then(() => fs.rename(tmp, cachePath()))
      .catch(() => undefined)
  } catch {
    lastFailAt = Date.now()
  }
}

/** The table to price/plan with right now: the live one from the repository (reused
 *  for `TABLE_TTL_MS`), else the last copy that was fetched on this machine, else the
 *  bundled fallback. Never throws and never waits longer than `FETCH_TIMEOUT_MS`, so an
 *  offline user's estimate is just slightly out of date rather than broken. */
export async function getModelTable(): Promise<ModelTable> {
  if (!cacheLoaded) await loadDiskCache()
  const fresh = current !== null && Date.now() - current.fetchedAt < TABLE_TTL_MS
  if (!fresh && Date.now() - lastFailAt > FETCH_BACKOFF_MS) {
    inflight ??= refreshFromRemote().finally(() => {
      inflight = null
    })
    await inflight
  }
  return current?.table ?? SHIPPED_TABLE
}

/** Fire-and-forget at startup so the first estimate of the session doesn't wait on the
 *  network. */
export function warmModelTable(): void {
  void getModelTable()
}

/** Hosted model ids are OpenRouter's "<vendor>/<model>": look them up in the
 *  vendor's own section with the prefix stripped. */
function resolveVendor(table: ModelTable, modelId: string): { provider: Vendor; id: string } | null {
  const slash = modelId.indexOf('/')
  if (slash === -1) return null
  const vendorProvider = table.openRouterVendors[modelId.slice(0, slash)]
  if (!vendorProvider) return null
  const id = modelId.slice(slash + 1)
  // OpenRouter writes some versions with a dot ("claude-fable-5.1") where the table has a dash.
  const dashed = id.replace(/\./g, '-')
  const known = table.pricing[vendorProvider]?.[id] || table.capability[vendorProvider]?.[id]
  return { provider: vendorProvider, id: !known && (table.pricing[vendorProvider]?.[dashed] || table.capability[vendorProvider]?.[dashed]) ? dashed : id }
}

/** A local AI tool ("local/<tool>" — see localAgents.ts) runs whatever model its own settings
 *  pick, so its real ceilings aren't known here: plan steps for a conservative 32K-token
 *  reply (Claude Code is told this ceiling; the others default above it). No price — the
 *  usage is on that tool's own plan, not billed through Caspian. */
const LOCAL_AGENT_CAPABILITY: ModelCapability = { contextWindow: 200_000, maxOutputTokens: 32_000 }
const LOCAL_AGENT_PRICING: ModelPricing = { inputPerM: 0, outputPerM: 0, tokensPerSec: 50 }
const isLocalAgentModel = (modelId: string): boolean => modelId.startsWith('local/')
/** A downloaded open-source model (`oss/<ollama tag>`): free, its own context size, and slow
 *  next to a hosted model on most computers. */
const OSS_PRICING: ModelPricing = { inputPerM: 0, outputPerM: 0, tokensPerSec: 15 }
const ossCapability = (modelId: string): ModelCapability | null => {
  if (!modelId.startsWith('oss/')) return null
  const m = OPEN_SOURCE_MODELS.find((x) => x.id === modelId.slice(4))
  return { contextWindow: m?.contextTokens ?? 16384, maxOutputTokens: 8192 }
}

export function lookupCapability(table: ModelTable, _provider: string, modelId: string): ModelCapability {
  if (isLocalAgentModel(modelId)) return LOCAL_AGENT_CAPABILITY
  const oss = ossCapability(modelId)
  if (oss) return oss
  const key = resolveVendor(table, modelId)
  return (key && table.capability[key.provider]?.[key.id]) || table.defaultCapability
}

export function lookupPricing(table: ModelTable, _provider: string, modelId: string): ModelPricing {
  if (isLocalAgentModel(modelId)) return LOCAL_AGENT_PRICING
  if (modelId.startsWith('oss/')) return OSS_PRICING
  const key = resolveVendor(table, modelId)
  return (key && table.pricing[key.provider]?.[key.id]) || addedModelPricing(modelId) || table.defaultPricing
}

/** A model added from OpenRouter's catalog: the price OpenRouter listed when it was added. */
function addedModelPricing(modelId: string): ModelPricing | null {
  const m = (readModelAccess().addedModels ?? []).find((x) => x.id === modelId && x.kind === 'text')
  return m?.inputPerM !== undefined && m.outputPerM !== undefined
    ? { inputPerM: m.inputPerM, outputPerM: m.outputPerM, tokensPerSec: DEFAULT_PRICING.tokensPerSec }
    : null
}
