import { NO_KEY_MESSAGE, OPENROUTER_API, openrouterKey } from './openrouter.js'
import { readModelAccess, enabledModels } from './modelAccess.js'
import { PRO_CHEAP_MODEL, proImageModels, proVideoModels, videoSeconds, type ProMediaModel } from './proModels.js'

/**
 * Making images and videos with OpenRouter's image and video models, on your own key. Shared by
 * desktop Chat (saved to the project's Artefacts/ folder) and the CLI (`caspian image`,
 * `caspian video`, and requests that ask for one).
 *
 * An image comes straight back. A video is a job: started, polled until it's done (usually a
 * minute or two), then downloaded.
 */

export type MediaKind = 'image' | 'video'

/** What a request asked to have made. */
export interface MediaRequest {
  kind: MediaKind
  /** The full description sent to the model. */
  prompt: string
  /** "16:9", "1:1", "9:16"… — unset: the model's default. */
  aspectRatio?: string
  /** Videos: how long, in seconds. */
  seconds?: number
  /** A short file name for it, without extension ("fox-in-snow"). */
  name?: string
}

export interface MadeFile {
  bytes: Buffer
  /** "png", "jpg", "webp", "mp4"… */
  ext: string
  mime: string
}

export type VideoStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'expired'

const ASPECTS = new Set(['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '9:21'])
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }

async function failure(res: Response, what: string): Promise<Error> {
  if (res.status === 401) return new Error('OpenRouter rejected your key. Check it under AI models, or with caspian settings.')
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | null
  const err = body?.error
  const msg = typeof err === 'string' ? err : err?.message
  if (res.status === 402) return new Error(msg || 'Your OpenRouter account is out of credit.')
  if (!msg && res.status >= 500) return new Error(`OpenRouter isn't available right now (it answered ${res.status}). Try again in a moment.`)
  return new Error(msg || `Couldn't make the ${what} (OpenRouter answered ${res.status}).`)
}

async function api(path: string, init: RequestInit & { signal?: AbortSignal } = {}): Promise<Response> {
  const key = openrouterKey()
  if (!key) throw new Error(NO_KEY_MESSAGE)
  try {
    return await fetch(`${OPENROUTER_API}/${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${key}`, ...(init.headers ?? {}) }
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    throw new Error("Couldn't reach OpenRouter. Check your connection and try again.")
  }
}

/** The image / video models turned on, in order — the first is the default. */
export const imageModelsOn = (): ProMediaModel[] => enabledModels('caspian-image', proImageModels(readModelAccess()))
export const videoModelsOn = (): ProMediaModel[] => enabledModels('caspian-video', proVideoModels(readModelAccess()))

/** The model to use: `wanted` if it's on, else the first one on. Throws when none are. */
export function pickMediaModel(kind: MediaKind, wanted?: string): ProMediaModel {
  const on = kind === 'image' ? imageModelsOn() : videoModelsOn()
  const hit = wanted ? on.find((m) => m.id === wanted) : undefined
  if (wanted && !hit) {
    const known = (kind === 'image' ? proImageModels(readModelAccess()) : proVideoModels(readModelAccess())).some((m) => m.id === wanted)
    throw new Error(known ? `${wanted} is turned off. Turn it on in AI models (or caspian models on ${wanted}).` : `No ${kind} model "${wanted}". caspian models lists them; caspian models search finds more.`)
  }
  const model = hit ?? on[0]
  if (!model) throw new Error(`No ${kind} model is turned on. Turn one on in AI models (or caspian models on caspian-${kind}).`)
  return model
}

/** Makes `n` images. */
export async function makeImage(req: { model: string; prompt: string; aspectRatio?: string; n?: number; signal?: AbortSignal }): Promise<MadeFile[]> {
  const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n: Math.max(1, Math.min(4, req.n ?? 1)) }
  if (req.aspectRatio && ASPECTS.has(req.aspectRatio)) body.aspect_ratio = req.aspectRatio
  const res = await api('images', { method: 'POST', body: JSON.stringify(body), signal: req.signal })
  if (!res.ok) throw await failure(res, 'image')
  const data = (await res.json()) as { data?: { b64_json?: string; url?: string; media_type?: string }[] }
  const files: MadeFile[] = []
  for (const d of data.data ?? []) {
    let b64 = d.b64_json
    let mime = d.media_type || 'image/png'
    // Some models answer with a data URL instead.
    if (!b64 && d.url?.startsWith('data:')) {
      const m = /^data:([^;]+);base64,(.*)$/s.exec(d.url)
      if (m) [mime, b64] = [m[1], m[2]]
    }
    if (!b64) continue
    files.push({ bytes: Buffer.from(b64, 'base64'), ext: EXT[mime] ?? 'png', mime })
  }
  if (!files.length) throw new Error('The model answered without an image. Try rewording it, or another image model.')
  return files
}

/** Starts a video; returns its job id. */
export async function startVideo(req: { model: string; prompt: string; seconds?: number; aspectRatio?: string; resolution?: string; signal?: AbortSignal }): Promise<string> {
  const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, resolution: req.resolution ?? '720p' }
  if (req.seconds) body.duration = req.seconds
  if (req.aspectRatio && ASPECTS.has(req.aspectRatio)) body.aspect_ratio = req.aspectRatio
  const res = await api('videos', { method: 'POST', body: JSON.stringify(body), signal: req.signal })
  if (!res.ok) throw await failure(res, 'video')
  const data = (await res.json()) as { id?: string }
  if (!data.id) throw new Error('The server answered without a video job.')
  return data.id
}

export async function videoStatus(jobId: string, signal?: AbortSignal): Promise<{ status: VideoStatus; files: number; error?: string }> {
  const res = await api(`videos/${encodeURIComponent(jobId)}`, { signal })
  if (!res.ok) throw await failure(res, 'video')
  const data = (await res.json()) as { status: VideoStatus; unsigned_urls?: unknown[]; error?: string | { message?: string } }
  const error = typeof data.error === 'string' ? data.error : data.error?.message
  return { status: data.status, files: data.unsigned_urls?.length ?? 0, error }
}

export async function downloadVideo(jobId: string, index = 0, signal?: AbortSignal): Promise<MadeFile> {
  const res = await api(`videos/${encodeURIComponent(jobId)}/content?index=${index}`, { signal })
  if (!res.ok) throw await failure(res, 'video')
  const mime = (res.headers.get('content-type') ?? 'video/mp4').split(';')[0].trim()
  return { bytes: Buffer.from(await res.arrayBuffer()), ext: EXT[mime] ?? 'mp4', mime }
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' }))
    }, { once: true })
  })

/** Polls a video job until it's done, then downloads it. `onStatus` hears each change. */
export async function waitForVideo(
  jobId: string,
  opts: { onStatus?: (s: VideoStatus) => void; signal?: AbortSignal; timeoutMs?: number; intervalMs?: number } = {}
): Promise<MadeFile[]> {
  const until = Date.now() + (opts.timeoutMs ?? 20 * 60_000)
  let last: VideoStatus | null = null
  let misses = 0
  for (;;) {
    let st: Awaited<ReturnType<typeof videoStatus>>
    try {
      st = await videoStatus(jobId, opts.signal)
      misses = 0
    } catch (err) {
      // A dropped connection mid-wait isn't the video failing: keep trying for a while.
      if ((err as Error)?.name === 'AbortError' || ++misses > 5) throw err
      await sleep(opts.intervalMs ?? 8000, opts.signal)
      continue
    }
    if (st.status !== last) opts.onStatus?.((last = st.status))
    if (st.status === 'completed') {
      const files: MadeFile[] = []
      for (let i = 0; i < Math.max(1, st.files); i++) files.push(await downloadVideo(jobId, i, opts.signal))
      return files
    }
    if (st.status === 'failed' || st.status === 'cancelled' || st.status === 'expired') {
      throw new Error(st.error ? `The video couldn't be made: ${st.error}` : `The video ${st.status === 'failed' ? "couldn't be made" : `was ${st.status}`}.`)
    }
    if (Date.now() > until) throw new Error('The video is taking too long. It may still finish — try again later.')
    await sleep(opts.intervalMs ?? 8000, opts.signal)
  }
}

/** A file-name-safe slug from a description: "A fox in the snow!" → "fox-in-the-snow". */
export function mediaSlug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/^(an?|the)\s+/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return s || 'generated'
}

// ---- Telling a request for an image or video apart ---------------------------------------------

const MAKE = /\b(make|generate|create|draw|design|render|paint|produce|animate|sketch|illustrate|give me|i want|i need|can you do)\b/i
const IMAGE_WORDS = /\b(image|images|picture|pictures|photo|photos|illustration|logo|icon|drawing|painting|wallpaper|banner|poster|artwork|thumbnail|avatar|sticker|mockup|render)\b/i
const VIDEO_WORDS = /\b(video|videos|clip|clips|animation|animated|footage|movie|trailer|reel)\b/i

/** A cheap first check: could this be asking for an image or a video to be made? (Many that
 *  pass aren't — "create a video player" — so `classifyMediaRequest` decides.) */
export function mightAskForMedia(text: string): boolean {
  return MAKE.test(text) && (IMAGE_WORDS.test(text) || VIDEO_WORDS.test(text))
}

const CLASSIFY_PROMPT = `Decide whether the user's message asks you to MAKE a picture or a video (generate new visual media) — as opposed to writing code, building an app or a feature (a "video player", an "image gallery", an "upload photo button"), or talking about media.

Answer with one JSON object and nothing else:
{"kind": "image" | "video" | "none", "prompt": "<a full, vivid description for the image/video model: subject, style, composition, lighting, colours, any text to show>", "aspect": "1:1" | "16:9" | "9:16" | "4:3" | "3:4", "seconds": <video length 3-15, default 6>, "name": "<2-4 word file name, lowercase, hyphens>"}

Use "none" whenever it's unclear.`

/** Whether `text` asks for an image or video to be made, and what exactly — decided by the
 *  cheapest OpenRouter model. null when it doesn't (or that can't be told). */
export async function classifyMediaRequest(text: string, signal?: AbortSignal): Promise<MediaRequest | null> {
  if (!mightAskForMedia(text)) return null
  let res: Response
  try {
    res = await api('chat/completions', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        model: PRO_CHEAP_MODEL,
        messages: [
          { role: 'system', content: CLASSIFY_PROMPT },
          { role: 'user', content: text }
        ],
        max_tokens: 600,
        temperature: 0
      })
    })
  } catch {
    return null
  }
  if (!res.ok) return null
  const data = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[] } | null
  return parseMediaJson(data?.choices?.[0]?.message?.content ?? '')
}

export function parseMediaJson(raw: string): MediaRequest | null {
  const m = /\{[\s\S]*\}/.exec(raw)
  if (!m) return null
  let j: Record<string, unknown>
  try {
    j = JSON.parse(m[0])
  } catch {
    return null
  }
  if ((j.kind !== 'image' && j.kind !== 'video') || typeof j.prompt !== 'string' || !j.prompt.trim()) return null
  const aspect = typeof j.aspect === 'string' && ASPECTS.has(j.aspect) ? j.aspect : undefined
  const seconds = j.kind === 'video' ? Math.max(3, Math.min(15, Math.round(Number(j.seconds) || 6))) : undefined
  return { kind: j.kind, prompt: j.prompt.trim(), aspectRatio: aspect, seconds, name: typeof j.name === 'string' ? mediaSlug(j.name) : undefined }
}

/** The video length to ask `model` for, near what was wanted. */
export const secondsFor = (model: ProMediaModel, wanted = 6): number => videoSeconds(model, wanted)
