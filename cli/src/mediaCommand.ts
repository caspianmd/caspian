import { promises as fs } from 'fs'
import path from 'path'
import { NO_KEY_MESSAGE, openrouterKey } from './openrouter.js'
import {
  classifyMediaRequest,
  makeImage,
  mediaSlug,
  mightAskForMedia,
  pickMediaModel,
  secondsFor,
  startVideo,
  waitForVideo,
  type MadeFile,
  type MediaRequest
} from './mediaGen.js'
import { toolEnabled } from './modelAccess.js'
import { videoCostUsd } from './proModels.js'
import { bold, cyan, dim, green, info, interactive, red, select, withSpinner, yellow } from './ui.js'

/**
 * `caspian image "…"` / `caspian video "…"` (and `/image`, `/video` in a session), plus requests
 * that ask for one ("make a logo for this app") — OpenRouter's image and video models on your own key, the same
 * ones desktop Chat uses. Files go to `generated/` in the current folder.
 */

export const MEDIA_HELP = `${bold('caspian image')} / ${bold('caspian video')} — make pictures and videos on your OpenRouter key

  caspian image "a fox in the snow, watercolour"      saved to ./generated/
  caspian video "waves at sunset, slow pan" --seconds 6

  --model <id>       which model (caspian models lists them; the first one on is used)
  --aspect <ratio>   1:1, 16:9, 9:16, 4:3, 3:4
  --n <1-4>          images: how many
  --seconds <n>      videos: how long (each model has its own lengths)
  --out <folder>     where to save (default: ./generated)
  --yes              videos: don't ask before spending

Videos cost more than images, so caspian shows the price and asks first.`

const OUT_DIR = 'generated'

/** Saves the files as <name>.<ext>, <name>-2.<ext>… without overwriting anything. */
export async function saveMedia(dir: string, name: string, files: MadeFile[]): Promise<string[]> {
  await fs.mkdir(dir, { recursive: true })
  const saved: string[] = []
  for (const f of files) {
    for (let i = 1; ; i++) {
      const p = path.join(dir, `${name}${i > 1 ? `-${i}` : ''}.${f.ext}`)
      try {
        await fs.writeFile(p, f.bytes, { flag: 'wx' })
        saved.push(p)
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
    }
  }
  return saved
}

interface MediaOpts {
  model?: string
  aspect?: string
  n?: number
  seconds?: number
  out?: string
  yes?: boolean
}

function parseArgs(args: string[]): { prompt: string; opts: MediaOpts } | null {
  const words: string[] = []
  const opts: MediaOpts = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const next = (): string | undefined => args[++i]
    if (a === '--model') opts.model = next()
    else if (a === '--aspect') opts.aspect = next()
    else if (a === '--n') opts.n = Number(next())
    else if (a === '--seconds') opts.seconds = Number(next())
    else if (a === '--out') opts.out = next()
    else if (a === '--yes' || a === '-y') opts.yes = true
    else if (a === '--help' || a === '-h') return null
    else words.push(a)
  }
  const prompt = words.join(' ').trim()
  return prompt ? { prompt, opts } : null
}

const rel = (cwd: string, p: string): string => path.relative(cwd, p) || p

async function makeImages(req: MediaRequest, opts: MediaOpts, cwd: string): Promise<number> {
  const model = pickMediaModel('image', opts.model)
  const files = await withSpinner(`Making ${opts.n && opts.n > 1 ? `${opts.n} images` : 'the image'} on ${model.label}`, () =>
    makeImage({ model: model.id, prompt: req.prompt, aspectRatio: opts.aspect ?? req.aspectRatio, n: opts.n })
  )
  const saved = await saveMedia(path.resolve(cwd, opts.out ?? OUT_DIR), req.name ?? mediaSlug(req.prompt), files)
  for (const p of saved) info(`${green('✓')} Saved ${cyan(rel(cwd, p))}`)
  return 0
}

async function makeVideo(req: MediaRequest, opts: MediaOpts, cwd: string, canAsk: boolean): Promise<number> {
  const model = pickMediaModel('video', opts.model)
  const seconds = secondsFor(model, opts.seconds ?? req.seconds ?? 6)
  const cost = videoCostUsd(model, seconds)
  const what = `a ${seconds}-second video on ${model.label}${cost !== null ? `, about $${cost.toFixed(2)} on your OpenRouter key` : ''}`
  if (!opts.yes) {
    if (!canAsk) {
      info(yellow(`! Making ${what} needs your OK. Run it yourself, or add --yes.`))
      return 1
    }
    const go = await select(`Make ${what}? It usually takes a minute or two.`, [
      { value: 'yes', label: 'Make it' },
      { value: 'no', label: 'Cancel' }
    ], 0, { erase: true })
    if (go !== 'yes') return 1
  }
  const ac = new AbortController()
  const onSigint = (): void => ac.abort()
  process.on('SIGINT', onSigint)
  try {
    const job = await startVideo({ model: model.id, prompt: req.prompt, seconds, aspectRatio: opts.aspect ?? req.aspectRatio, signal: ac.signal })
    const files = await withSpinner('Making the video, usually a minute or two (Ctrl+C stops waiting)', () => waitForVideo(job, { signal: ac.signal }))
    const saved = await saveMedia(path.resolve(cwd, opts.out ?? OUT_DIR), req.name ?? mediaSlug(req.prompt), files)
    for (const p of saved) info(`${green('✓')} Saved ${cyan(rel(cwd, p))}`)
    return 0
  } catch (err) {
    if (ac.signal.aborted) {
      info(yellow('Stopped waiting. The video may still finish on the server, but it won’t be saved here.'))
      return 1
    }
    throw err
  } finally {
    process.off('SIGINT', onSigint)
  }
}

/** `caspian image …` / `caspian video …` → exit code. */
export async function mediaCommand(kind: 'image' | 'video', args: string[], cwd = process.cwd()): Promise<number> {
  const parsed = parseArgs(args)
  if (!parsed) {
    info(MEDIA_HELP)
    return args.length ? 0 : 1
  }
  try {
    if (!openrouterKey()) throw new Error(NO_KEY_MESSAGE)
    const req: MediaRequest = { kind, prompt: parsed.prompt, name: mediaSlug(parsed.prompt) }
    return kind === 'image' ? await makeImages(req, parsed.opts, cwd) : await makeVideo(req, parsed.opts, cwd, interactive())
  } catch (err) {
    info(red(err instanceof Error ? err.message : String(err)))
    return 1
  }
}

/**
 * A request that asks for a picture or a video ("make a logo for this app", "a 5-second clip of
 * rain"): made on your OpenRouter key and saved in ./generated, instead of going to a coding tool.
 * True when it was handled here; false sends it on as usual (not a media request, no key,
 * or image/video models turned off).
 */
export async function mediaForRequest(text: string, o: { cwd: string; canAsk: boolean; yes?: boolean; signal?: AbortSignal }): Promise<boolean> {
  if (!mightAskForMedia(text)) return false
  if (!openrouterKey()) {
    info(dim('Tip: with an OpenRouter key (caspian settings), caspian makes pictures and videos too.'))
    return false
  }
  const req = await withSpinner('Reading the request', () => classifyMediaRequest(text, o.signal))
  if (!req) return false
  if (!toolEnabled(req.kind === 'image' ? 'caspian-image' : 'caspian-video')) {
    info(dim(`OpenRouter ${req.kind}s are turned off (AI models in the app, or caspian models on caspian-${req.kind}).`))
    return false
  }
  info(dim(`Making ${req.kind === 'image' ? 'an image' : 'a video'}: ${req.prompt.length > 140 ? `${req.prompt.slice(0, 137)}…` : req.prompt}`))
  try {
    if (req.kind === 'image') await makeImages(req, {}, o.cwd)
    else await makeVideo(req, { yes: o.yes }, o.cwd, o.canAsk)
  } catch (err) {
    info(red(err instanceof Error ? err.message : String(err)))
  }
  return true
}
