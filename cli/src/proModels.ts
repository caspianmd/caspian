import type { AddedProModel, ModelAccess } from './modelAccessTypes.js'

/**
 * The hosted models: OpenRouter ids ("<vendor>/<model>"), run through OpenRouter on your own
 * key. Shared by the desktop app (shared/ipc.ts re-exports it) and the CLI's
 * built-in agent. No Node imports: the app's renderer reads it too.
 *
 * Three kinds: text (chat, builds, the CLI's agent), images and videos. Each kind is the list
 * shipped here plus whatever the person added from OpenRouter's catalog in the AI models drawer
 * (or `caspian models add`) — those live in ~/.caspian/models.json (`ModelAccess.addedModels`).
 */

export type { AddedProModel, ProModelKind } from './modelAccessTypes.js'

export interface ProModel {
  id: string
  label: string
  /** Accepts image input. */
  acceptsImages?: boolean
  /** Added from OpenRouter's catalog, not shipped with Caspian. */
  added?: boolean
}

export interface ProMediaModel extends ProModel {
  /** Videos: what one second costs, roughly (US dollars) — for the estimate shown before
   *  making one. Unknown → no estimate. */
  usdPerSecond?: number
  /** Videos: the lengths it can make, in seconds. */
  durations?: number[]
}

export const CASPIAN_MODELS: readonly ProModel[] = [
  { id: 'openai/gpt-6-astra', label: 'GPT-6 Astra (OpenAI · Sep 3, 2026)', acceptsImages: true },
  { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash (Google · Sep 2, 2026)', acceptsImages: true },
  { id: 'anthropic/claude-fable-5.1', label: 'Claude Fable 5.1 (Anthropic · Sep 1, 2026)', acceptsImages: true },
  { id: 'openai/gpt-5.6-sol', label: 'GPT-5.6 Sol (OpenAI · Jul 9, 2026)', acceptsImages: true },
  { id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5 (Anthropic · Jun 30, 2026)', acceptsImages: true },
  { id: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash (Google · May 19, 2026)', acceptsImages: true },
  { id: 'openai/gpt-5.5', label: 'GPT-5.5 (OpenAI · Apr 2026)', acceptsImages: true },
  { id: 'anthropic/claude-opus-5', label: 'Claude Opus 5 (Anthropic · Mid 2026)', acceptsImages: true },
  { id: 'google/gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Google · Feb 19, 2026)', acceptsImages: true },
  { id: 'x-ai/grok-4.6', label: 'Grok 4.6 (xAI · Aug 12, 2026)', acceptsImages: false },
  // DeepSeek's V4 series replaced the R-series for production use; text-only.
  { id: 'deepseek/deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro (DeepSeek · Aug 13, 2026)', acceptsImages: false },
  { id: 'meta-llama/llama-4-maverick', label: 'Llama 4 Maverick (Meta)', acceptsImages: true }
]

/** Image models (OpenRouter's image API). The first one turned on is the default. */
export const CASPIAN_IMAGE_MODELS: readonly ProMediaModel[] = [
  { id: 'google/gemini-3.1-flash-image', label: 'Nano Banana 2 (Google · Gemini 3.1 Flash Image)' },
  { id: 'openai/gpt-image-2', label: 'GPT Image 2 (OpenAI)' },
  { id: 'black-forest-labs/flux-3-image', label: 'FLUX 3 (Black Forest Labs)' }
]

/** Video models (OpenRouter's video API) — billed per second of video. */
export const CASPIAN_VIDEO_MODELS: readonly ProMediaModel[] = [
  { id: 'google/veo-3.1-fast', label: 'Veo 3.1 Fast (Google)', usdPerSecond: 0.12, durations: [4, 6, 8] },
  { id: 'google/gemini-omni-1.2-flash', label: 'Gemini Omni 1.2 Flash (Google)', usdPerSecond: 0.07, durations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
  { id: 'kwaivgi/kling-v3.0-std', label: 'Kling 3.0 Standard (Kuaishou)', usdPerSecond: 0.084, durations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] }
]

export const PRO_DEFAULT_MODEL = 'anthropic/claude-sonnet-5'
/** The cheapest/fastest one: refine passes and small changes. */
export const PRO_CHEAP_MODEL = 'google/gemini-3.5-flash'

function withAdded<T extends ProModel>(shipped: readonly T[], access: ModelAccess | undefined, kind: AddedProModel['kind']): T[] {
  const extra = (access?.addedModels ?? []).filter((m) => m.kind === kind && !shipped.some((s) => s.id === m.id))
  return [...shipped, ...extra.map((m) => ({ ...m, added: true }) as unknown as T)]
}

/** Every OpenRouter text model: shipped, then added. */
export const proTextModels = (access?: ModelAccess): ProModel[] => withAdded(CASPIAN_MODELS, access, 'text')
export const proImageModels = (access?: ModelAccess): ProMediaModel[] => withAdded(CASPIAN_IMAGE_MODELS, access, 'image')
export const proVideoModels = (access?: ModelAccess): ProMediaModel[] => withAdded(CASPIAN_VIDEO_MODELS, access, 'video')

/** A video's rough cost, in dollars — null when the model's price per second isn't known. */
export function videoCostUsd(model: ProMediaModel | undefined, seconds: number): number | null {
  return model?.usdPerSecond ? Math.round(model.usdPerSecond * seconds * 100) / 100 : null
}

/** The nearest length the model can make to `seconds`. */
export function videoSeconds(model: ProMediaModel | undefined, seconds: number): number {
  const d = model?.durations
  if (!d?.length) return Math.max(1, Math.min(15, Math.round(seconds)))
  return d.reduce((best, x) => (Math.abs(x - seconds) < Math.abs(best - seconds) ? x : best), d[0])
}
