import { readFileSync, promises as fs } from 'fs'
import { modelTableCachePath, writeJson } from './config.js'
import type { AgentId } from './agents.js'
import type { RepoInfo } from './repo.js'
import type { Triage } from './triage.js'

/**
 * The pre-flight check for bigger changes: roughly how many agent turns and tokens a change
 * will take, what that would cost at API list prices, and how long. Same model table as the
 * desktop app — the live `model-table.json` on `caspianmd/caspian` main, cached in
 * `~/.caspian`, with the copy shipped in this package as the offline fallback.
 *
 * Local tools bill on their own plan (a subscription, usually), so the dollar figure is an
 * API-price equivalent — a gauge of how much of the plan it uses, not a charge.
 */

export interface ModelPricing {
  inputPerM: number
  outputPerM: number
  tokensPerSec: number
}
export interface ModelCapability {
  contextWindow: number
  maxOutputTokens: number
}
type ProviderTable<T> = Record<string, Record<string, T>>
export interface ModelTable {
  pricing: ProviderTable<ModelPricing>
  capability: ProviderTable<ModelCapability>
  /** A tool's own model aliases → "vendor/model" (`flash` on Gemini CLI, `opus` on Devin). */
  toolModels: Record<string, Record<string, string>>
  defaultPricing: ModelPricing
  defaultCapability: ModelCapability
}

const REMOTE_TABLE_URL =
  process.env.CASPIAN_MODEL_TABLE_URL ?? 'https://raw.githubusercontent.com/caspianmd/caspian/main/model-table.json'
const TABLE_TTL_MS = 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 3000

const isPositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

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

function parseProviderTable<T>(raw: unknown, parseEntry: (v: unknown) => T | null): ProviderTable<T> {
  const out: ProviderTable<T> = {}
  if (!raw || typeof raw !== 'object') return out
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

function parseToolModels(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [tool, aliases] of Object.entries(raw as Record<string, unknown>)) {
    if (!aliases || typeof aliases !== 'object') continue
    out[tool] = {}
    for (const [alias, target] of Object.entries(aliases as Record<string, unknown>)) {
      if (typeof target === 'string' && /^[\w.-]+\/[\w.:-]+$/.test(target)) out[tool][alias] = target
    }
  }
  return out
}

/** Untrusted JSON → a table, dropping malformed entries. Null when it isn't a table at all. */
export function parseModelTable(json: unknown): ModelTable | null {
  if (!json || typeof json !== 'object') return null
  const j = json as Record<string, unknown>
  if (!j.pricing && !j.capability) return null
  const defaults = (j.defaults ?? {}) as Record<string, unknown>
  return {
    pricing: parseProviderTable(j.pricing, parsePricing),
    capability: parseProviderTable(j.capability, parseCapability),
    toolModels: parseToolModels(j.toolModels),
    defaultPricing: parsePricing(defaults.pricing) ?? { inputPerM: 3, outputPerM: 15, tokensPerSec: 60 },
    defaultCapability: parseCapability(defaults.capability) ?? { contextWindow: 128_000, maxOutputTokens: 8000 }
  }
}

function bundledTable(): ModelTable {
  try {
    const raw: unknown = JSON.parse(readFileSync(new URL('../../model-table.json', import.meta.url), 'utf-8'))
    const t = parseModelTable(raw)
    if (t) return t
  } catch {
    /* packaged without it — fall through */
  }
  return parseModelTable({ pricing: {} })!
}

/** Live table (refetched hourly), else the last cached copy, else the bundled one. Never
 *  throws, never waits longer than FETCH_TIMEOUT_MS. */
export async function getModelTable(): Promise<ModelTable> {
  const cache = modelTableCachePath()
  let cached: ModelTable | null = null
  try {
    const st = await fs.stat(cache)
    cached = parseModelTable(JSON.parse(await fs.readFile(cache, 'utf-8')))
    if (cached && Date.now() - st.mtimeMs < TABLE_TTL_MS) return cached
  } catch {
    /* no cache yet */
  }
  try {
    const res = await fetch(REMOTE_TABLE_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const raw: unknown = await res.json()
    const table = parseModelTable(raw)
    if (!table) throw new Error('not a model table')
    await writeJson(cache, raw).catch(() => undefined)
    return table
  } catch {
    return cached ?? bundledTable()
  }
}

/** The table's sections are per vendor; each tool's models come from its maker. Cursor and
 *  Devin run several makers' models: only their aliases in the table's `toolModels` resolve. */
const VENDOR_OF: Partial<Record<AgentId, string>> = { 'claude-code': 'anthropic', codex: 'openai', gemini: 'gemini', grok: 'xai' }

/** `agent`'s `model` as the table knows it: an alias the tool resolves (`flash` → Gemini 3.8
 *  Flash), else the model under the tool's vendor. Null when the table can't place it. */
export function resolveModel(table: Pick<ModelTable, 'toolModels'>, agent: AgentId, model: string | undefined): { vendor: string; model: string } | null {
  if (!model) return null
  const alias = table.toolModels[agent]?.[model]
  if (alias) {
    const slash = alias.indexOf('/')
    return { vendor: alias.slice(0, slash), model: alias.slice(slash + 1) }
  }
  if (agent === 'cursor' || agent === 'devin') {
    // Dynamic catalogues can expose native model ids, in addition to tool aliases.
    const slash = model.indexOf('/')
    if (slash > 0) {
      const vendor = ({ google: 'gemini', 'x-ai': 'xai' } as Record<string, string>)[model.slice(0, slash)] || model.slice(0, slash)
      if (['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'meta-llama'].includes(vendor)) return { vendor, model: model.slice(slash + 1) }
    }
    const vendor = model.startsWith('claude-') ? 'anthropic' : model.startsWith('gpt-') || /^o\d/.test(model) ? 'openai' : model.startsWith('gemini-') ? 'gemini' : model.startsWith('grok-') ? 'xai' : null
    if (vendor) return { vendor, model }
  }
  const vendor = VENDOR_OF[agent]
  return vendor ? { vendor, model } : null
}

/** Exact id, else the longest table id the model id starts with (`claude-opus-5-5` is priced
 *  as `claude-opus-5`). Null when nothing fits — the caller falls back to the defaults. */
export function lookupKey<T>(section: Record<string, T> | undefined, model: string): string | null {
  if (!section) return null
  if (section[model]) return model
  let best: string | null = null
  for (const key of Object.keys(section)) {
    if (model.startsWith(key) && (!best || key.length > best.length)) best = key
  }
  return best
}

export interface PricedModel {
  pricing: ModelPricing
  capability: ModelCapability
  /** The table entry used, or null when it's priced at the table's defaults. */
  pricedAs: string | null
}

export function priceModel(table: ModelTable, agent: AgentId, model: string | undefined): PricedModel {
  const r = resolveModel(table, agent, model)
  const pk = r ? lookupKey(table.pricing[r.vendor], r.model) : null
  const ck = r ? lookupKey(table.capability[r.vendor], r.model) : null
  // Scores are per exact model: a prefix match would hand Opus 5's score to Opus 5.5.
  return {
    pricing: (pk && r && table.pricing[r.vendor][pk]) || table.defaultPricing,
    capability: (ck && r && table.capability[r.vendor][ck]) || table.defaultCapability,
    pricedAs: pk
  }
}

/** Rough size of the tool's own system prompt and tool definitions, resent every turn. */
const AGENT_FIXED_TOKENS = 15_000
/** Agents compact their history once it reaches about this share of the context window. */
const COMPACT_AT = 0.5
/** Tokens per changed line, edit-tool framing included. */
const TOKENS_PER_LINE = 12
/** Seconds of tool/round-trip latency per turn, on top of generation time. */
const SECONDS_PER_TURN = 4

export interface Estimate {
  turns: number
  inputTokens: number
  outputTokens: number
  /** API list-price equivalent, before prompt caching (which usually cuts the input share a lot). */
  costUsd: number
  seconds: number
}

/** What a change will roughly take — the desktop app's `estimateAgentRun`, sized from the
 *  triage's files/lines guess and the repo's real file sizes. */
export function estimateChange(t: Pick<Triage, 'files' | 'lines'>, repo: Pick<RepoInfo, 'avgFileTokens' | 'totalTokens'>, m: PricedModel): Estimate {
  const files = Math.max(1, t.files)
  const lines = Math.max(10, t.lines)
  const writeTokens = lines * TOKENS_PER_LINE
  // It reads the files it edits plus about as many again for context.
  const readTokens = Math.min(repo.totalTokens || Infinity, files * 2 * Math.max(500, repo.avgFileTokens))
  const turns = 5 + Math.ceil(files * 1.5) + Math.ceil(writeTokens / 1500)
  const growth = (readTokens + writeTokens) / turns + 150
  const cap = m.capability.contextWindow * COMPACT_AT
  let input = 0
  let history = 0
  for (let i = 0; i < turns; i++) {
    input += AGENT_FIXED_TOKENS + Math.min(history, cap)
    history += growth
  }
  const outputTokens = Math.round(writeTokens + turns * 120)
  const inputTokens = Math.round(input)
  const costUsd = (inputTokens * m.pricing.inputPerM + outputTokens * m.pricing.outputPerM) / 1_000_000
  const seconds = Math.round(outputTokens / m.pricing.tokensPerSec + turns * SECONDS_PER_TURN)
  return { turns, inputTokens, outputTokens, costUsd, seconds }
}
