import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { AddedProModel, OpenRouterModel, ProModelKind } from './modelAccessTypes.js'

export type { OpenRouterModel } from './modelAccessTypes.js'

/**
 * Searching OpenRouter's model catalog — the AI models drawer's search box and `caspian models
 * search`. Reads OpenRouter's three public lists (text, image and video models; no key, nothing
 * about the person is sent) and keeps a copy in ~/.caspian for a day, so a search is instant
 * and works offline after the first.
 *
 * A model found here still only works if Caspian's OpenRouter workspace allows it.
 */


const BASE = 'https://openrouter.ai/api/v1'
const DAY_MS = 24 * 60 * 60 * 1000
const cacheFile = (): string => path.join(process.env.CASPIAN_HOME ?? path.join(os.homedir(), '.caspian'), 'openrouter-models.json')

let memory: { at: number; models: OpenRouterModel[] } | null = null
let loading: Promise<OpenRouterModel[]> | null = null

const short = (s: unknown): string => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return t.length > 160 ? `${t.slice(0, 157)}…` : t
}
const label = (name: unknown, id: string): string => (typeof name === 'string' && name.trim() ? name.trim() : id)
const perM = (v: unknown): number | undefined => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1000) / 1000 : undefined
}

/** A video model's price for one second, from OpenRouter's price list — the plainest 720p or
 *  general rate it gives. Rough: it's for a "this costs about" line, not billing. */
function perSecond(skus: unknown): number | undefined {
  if (!skus || typeof skus !== 'object') return undefined
  const entries = Object.entries(skus as Record<string, unknown>)
  const pick = (re: RegExp): number | undefined => {
    const hit = entries.find(([k]) => re.test(k))
    if (!hit) return undefined
    const n = Number(hit[1])
    if (!Number.isFinite(n) || n <= 0) return undefined
    return hit[0].startsWith('cents') ? n / 100 : n
  }
  return (
    pick(/^duration_seconds_with_audio_720p$/) ??
    pick(/^duration_seconds_720p$/) ??
    pick(/^cents_per_video_output_second_720p$/) ??
    pick(/^duration_seconds(_with_audio)?$/) ??
    pick(/^cents_per_second_output$/) ??
    pick(/^duration_seconds/) ??
    pick(/^cents_per_video_output_second/)
  )
}

async function getJson(url: string): Promise<{ data?: unknown[] }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
  return (await res.json()) as { data?: unknown[] }
}

async function download(): Promise<OpenRouterModel[]> {
  const [text, images, videos] = await Promise.all([
    getJson(`${BASE}/models`),
    getJson(`${BASE}/images/models`).catch(() => ({ data: [] })),
    getJson(`${BASE}/videos/models`).catch(() => ({ data: [] }))
  ])
  const out: OpenRouterModel[] = []
  const seen = new Set<string>()
  const add = (m: OpenRouterModel): void => {
    if (seen.has(`${m.kind}:${m.id}`)) return
    seen.add(`${m.kind}:${m.id}`)
    out.push(m)
  }
  for (const raw of (text.data ?? []) as Record<string, any>[]) {
    const id = String(raw.id ?? '')
    const outputs: string[] = raw.architecture?.output_modalities ?? ['text']
    // OpenRouter's own routers and batch variants aren't models a person picks.
    if (!id.includes('/') || id.startsWith('openrouter/') || id.startsWith('~') || id.endsWith(':batch') || !outputs.includes('text')) continue
    add({
      id,
      label: label(raw.name, id),
      kind: 'text',
      description: short(raw.description),
      acceptsImages: (raw.architecture?.input_modalities ?? []).includes('image') || undefined,
      tools: Array.isArray(raw.supported_parameters) && raw.supported_parameters.includes('tools'),
      contextTokens: typeof raw.context_length === 'number' ? raw.context_length : undefined,
      inputPerM: perM(raw.pricing?.prompt),
      outputPerM: perM(raw.pricing?.completion)
    })
  }
  for (const raw of (images.data ?? []) as Record<string, any>[]) {
    const id = String(raw.id ?? '')
    if (id.includes('/')) add({ id, label: label(raw.name, id), kind: 'image', description: short(raw.description) })
  }
  for (const raw of (videos.data ?? []) as Record<string, any>[]) {
    const id = String(raw.id ?? '')
    if (!id.includes('/')) continue
    const durations = Array.isArray(raw.supported_durations) ? raw.supported_durations.filter((d: unknown): d is number => typeof d === 'number' && d > 0) : undefined
    // Upscalers and editors need a video to start from — not something Chat can use.
    if (!durations?.length) continue
    add({ id, label: label(raw.name, id), kind: 'video', description: short(raw.description), usdPerSecond: perSecond(raw.pricing_skus), durations })
  }
  return out
}

/** Every model OpenRouter lists (text, image, video) — from memory, the day-old copy on disk,
 *  or OpenRouter. An old copy is used when OpenRouter can't be reached. */
export async function openRouterModels(opts: { refresh?: boolean } = {}): Promise<OpenRouterModel[]> {
  if (!opts.refresh && memory && Date.now() - memory.at < DAY_MS) return memory.models
  if (loading) return loading
  loading = (async () => {
    let disk: { at: number; models: OpenRouterModel[] } | null = null
    try {
      disk = JSON.parse(await fs.readFile(cacheFile(), 'utf-8'))
    } catch {
      disk = null
    }
    if (!opts.refresh && disk && Array.isArray(disk.models) && Date.now() - disk.at < DAY_MS) {
      memory = disk
      return disk.models
    }
    try {
      const models = await download()
      memory = { at: Date.now(), models }
      await fs.mkdir(path.dirname(cacheFile()), { recursive: true }).catch(() => undefined)
      await fs.writeFile(cacheFile(), JSON.stringify(memory), 'utf-8').catch(() => undefined)
      return models
    } catch (err) {
      if (disk?.models?.length) return disk.models
      throw new Error(`Couldn't load OpenRouter's models: ${err instanceof Error ? err.message : String(err)}`)
    }
  })().finally(() => {
    loading = null
  })
  return loading
}

/** Models matching every word of `query` (in the id, name or description), best first:
 *  matches in the id or name ahead of description-only ones. */
export async function searchOpenRouter(query: string, opts: { kind?: ProModelKind; limit?: number } = {}): Promise<OpenRouterModel[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const all = await openRouterModels()
  const scored: { m: OpenRouterModel; score: number }[] = []
  for (const m of all) {
    if (opts.kind && m.kind !== opts.kind) continue
    const head = `${m.id} ${m.label} ${m.kind === 'text' ? '' : m.kind === 'image' ? 'image images picture' : 'video videos'}`.toLowerCase()
    const body = m.description.toLowerCase()
    let score = 0
    let all = true
    for (const w of words) {
      if (head.includes(w)) score += 2
      else if (body.includes(w)) score += 1
      else {
        all = false
        break
      }
    }
    if (all) scored.push({ m, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, opts.limit ?? 30).map((s) => s.m)
}

/** What gets saved when a search result is added (drops the search-only fields). */
export function toAdded(m: OpenRouterModel): AddedProModel {
  const { description: _d, tools: _t, contextTokens: _c, ...rest } = m
  return rest
}
