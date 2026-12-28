import { constants as fsConstants, promises as fs } from 'fs'
import path from 'path'
import type { ArtefactPreview, CopilotArtefact } from '../../../shared/ipc'
import type { VaultManager } from '../vault/vaultManager'
import { canvasFolderAbs } from './canvasPaths'

/**
 * Files Copilot makes in a chat — a script, a document, a CSV, an SVG image — saved under the
 * project's own `Artefacts/` folder (any subfolders below it), never anywhere else. The chat
 * turn lists what it saved (`CopilotChatMessage.artefacts`), and the panel previews each one
 * and opens it in the person's own apps.
 */

export const ARTEFACTS_DIR = 'Artefacts'

/** Per chat turn: how many files, and how big each may be. */
const MAX_FILES = 8
const MAX_FILE_CHARS = 2_000_000
/** What the ask prompt carries of the existing artefacts: the listing, plus text contents up
 *  to this many characters (newest first), so "update that script" has the script to work on. */
const PROMPT_LISTING_MAX = 200
const PROMPT_CONTENT_BUDGET = 40_000
const PROMPT_FILE_MAX = 12_000
/** Previews: an image up to this size inline, else the first part of a text file. */
const PREVIEW_IMAGE_MAX = 3_000_000
/** A video up to this size plays in the chat (it's sent to the panel whole). */
const PREVIEW_VIDEO_MAX = 80_000_000
/** A made picture or video can be this big. */
const MAX_MEDIA_BYTES = 200_000_000

const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
}
const PREVIEW_TEXT_CHARS = 2_000

const IMAGE_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp'
}

const ILLEGAL_SEGMENT = /[<>:"\\|?*\x00-\x1f]/

export function artefactsDirAbs(vault: VaultManager, canvasId: string): string {
  return path.join(canvasFolderAbs(vault, canvasId), ARTEFACTS_DIR)
}

/** `rel` (posix, relative to Artefacts/) as an absolute path inside it, or null when it would
 *  land outside it or isn't a usable file name. A leading "Artefacts/" is tolerated. */
export function artefactPathAbs(root: string, rel: string): string | null {
  const segments = rel
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.')
  if (segments[0]?.toLowerCase() === ARTEFACTS_DIR.toLowerCase()) segments.shift()
  if (!segments.length || segments.length > 8) return null
  if (segments.some((s) => s === '..' || ILLEGAL_SEGMENT.test(s) || s.length > 120 || /[. ]$/.test(s))) return null
  const abs = path.resolve(root, ...segments)
  return abs.startsWith(path.resolve(root) + path.sep) ? abs : null
}

const toRel = (root: string, abs: string): string => path.relative(root, abs).split(path.sep).join('/')

/** Saves a turn's files. Returns what was saved (with whether it replaced an existing file) and
 *  the paths that couldn't be — the caller tells the person about those. */
export async function writeArtefacts(
  vault: VaultManager,
  canvasId: string,
  files: { path: string; content: string }[]
): Promise<{ saved: CopilotArtefact[]; failed: string[] }> {
  const root = artefactsDirAbs(vault, canvasId)
  const saved: CopilotArtefact[] = []
  const failed: string[] = []
  for (const file of files.slice(0, MAX_FILES)) {
    const abs = artefactPathAbs(root, file.path)
    if (!abs || file.content.length > MAX_FILE_CHARS) {
      failed.push(file.path)
      continue
    }
    try {
      const updated = await fs.stat(abs).then((s) => s.isFile(), () => false)
      await fs.mkdir(path.dirname(abs), { recursive: true })
      // Written whole, then moved into place: the vault watcher never sees a half-written file.
      // (A dot-name, which the watcher and the vault walks skip.)
      const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.tmp`)
      await fs.writeFile(tmp, file.content, 'utf-8')
      await fs.rename(tmp, abs).catch(async (err: unknown) => {
        await fs.rm(tmp, { force: true })
        throw err
      })
      saved.push({ path: toRel(root, abs), bytes: Buffer.byteLength(file.content, 'utf-8'), updated })
    } catch {
      failed.push(file.path)
    }
  }
  failed.push(...files.slice(MAX_FILES).map((f) => f.path))
  return { saved, failed }
}

/** Saves a made picture or video (bytes) at `rel` inside Artefacts/ — its extension set to
 *  `ext`, and a free name found ("logo-2.png") rather than overwriting an earlier one. */
export async function writeArtefactBytes(vault: VaultManager, canvasId: string, rel: string, bytes: Buffer, ext: string): Promise<CopilotArtefact> {
  const root = artefactsDirAbs(vault, canvasId)
  const wanted = rel.trim() ? rel.replace(/\.[A-Za-z0-9]{1,5}$/, '') : 'generated'
  const base = artefactPathAbs(root, `${wanted}.${ext}`) ?? artefactPathAbs(root, `generated.${ext}`)
  if (!base || bytes.length > MAX_MEDIA_BYTES) throw new Error("The file couldn't be saved.")
  await fs.mkdir(path.dirname(base), { recursive: true })
  const stem = base.slice(0, -(ext.length + 1))
  for (let i = 1; i < 1000; i++) {
    const abs = i === 1 ? base : `${stem}-${i}.${ext}`
    const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.tmp`)
    await fs.writeFile(tmp, bytes)
    try {
      // link() fails if the name is taken — no overwriting, no race with another save. A drive
      // without hard links (FAT) gets an exclusive copy instead.
      await fs.link(tmp, abs).catch((err: NodeJS.ErrnoException) =>
        err.code === 'EEXIST' ? Promise.reject(err) : fs.copyFile(tmp, abs, fsConstants.COPYFILE_EXCL)
      )
      return { path: toRel(root, abs), bytes: bytes.length, updated: false }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    } finally {
      await fs.rm(tmp, { force: true })
    }
  }
  throw new Error("The file couldn't be saved.")
}

async function walk(dir: string, depth = 0, out: { abs: string; size: number; mtime: number }[] = []): Promise<typeof out> {
  if (depth > 8 || out.length >= PROMPT_LISTING_MAX) return out
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (out.length >= PROMPT_LISTING_MAX) break
    const abs = path.join(dir, e.name)
    if (e.isDirectory()) await walk(abs, depth + 1, out)
    else if (e.isFile()) {
      const st = await fs.stat(abs).catch(() => null)
      if (st) out.push({ abs, size: st.size, mtime: st.mtimeMs })
    }
  }
  return out
}

async function readText(abs: string, maxChars: number): Promise<string | null> {
  const fh = await fs.open(abs, 'r').catch(() => null)
  if (!fh) return null
  try {
    const buf = Buffer.alloc(Math.min(maxChars * 4, 1_000_000))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    const bytes = buf.subarray(0, bytesRead)
    if (bytes.includes(0)) return null // binary
    return bytes.toString('utf-8')
  } finally {
    await fh.close()
  }
}

/** The "## Artefacts" section of the ask prompt: every saved file, and the newest text ones'
 *  contents within budget. '' when there are none. */
export async function artefactsContextForPrompt(vault: VaultManager, canvasId: string, opts?: { forBuild?: boolean }): Promise<string> {
  const root = artefactsDirAbs(vault, canvasId)
  const files = (await walk(root)).sort((a, b) => b.mtime - a.mtime)
  if (!files.length) return ''
  let budget = PROMPT_CONTENT_BUDGET
  const blocks: string[] = []
  for (const f of files) {
    const ext = path.extname(f.abs).toLowerCase()
    // A build can show an SVG by inlining it, so it gets the SVG's text; a chat turn doesn't need it.
    if (budget <= 0 || f.size > PROMPT_FILE_MAX * 4 || VIDEO_TYPES[ext] || (IMAGE_TYPES[ext] && !(opts?.forBuild && ext === '.svg'))) continue
    const text = await readText(f.abs, Math.min(PROMPT_FILE_MAX, budget))
    if (text === null) continue
    const clipped = text.slice(0, Math.min(PROMPT_FILE_MAX, budget))
    budget -= clipped.length
    blocks.push(`### ${toRel(root, f.abs)}${clipped.length < text.length || f.size > clipped.length * 4 ? ' (first part)' : ''}\n\n${clipped}`)
  }
  const listing = files.map((f) => `- ${toRel(root, f.abs)} (${f.size} bytes)`).join('\n')
  const intro = opts?.forBuild
    ? `## Files saved in the project's ${ARTEFACTS_DIR}/ folder (newest first)\n\nWhen the request refers to these, use their actual content below — never placeholders. The app can't load files from ${ARTEFACTS_DIR}/ at runtime, so put any text or SVG it shows directly into the page.`
    : `## Artefacts already saved (in ${ARTEFACTS_DIR}/, newest first)`
  return `${intro}\n\n${listing}\n\n${blocks.join('\n\n')}`.trim()
}

export async function artefactPreview(vault: VaultManager, canvasId: string, rel: string): Promise<ArtefactPreview> {
  const abs = artefactPathAbs(artefactsDirAbs(vault, canvasId), rel)
  const st = abs ? await fs.stat(abs).catch(() => null) : null
  if (!abs || !st?.isFile()) return { kind: 'missing' }
  const video = VIDEO_TYPES[path.extname(abs).toLowerCase()]
  if (video) {
    if (st.size > PREVIEW_VIDEO_MAX) return { kind: 'none' }
    return { kind: 'video', bytes: new Uint8Array(await fs.readFile(abs)), mime: video }
  }
  const type = IMAGE_TYPES[path.extname(abs).toLowerCase()]
  if (type) {
    if (st.size > PREVIEW_IMAGE_MAX) return { kind: 'none' }
    return { kind: 'image', dataUrl: `data:${type};base64,${(await fs.readFile(abs)).toString('base64')}` }
  }
  const text = await readText(abs, PREVIEW_TEXT_CHARS + 1)
  if (text === null) return { kind: 'none' }
  return { kind: 'text', text: text.slice(0, PREVIEW_TEXT_CHARS), truncated: text.length > PREVIEW_TEXT_CHARS || st.size > PREVIEW_TEXT_CHARS * 4 }
}

/** The artefact's absolute path, for opening it or showing it in the system's file manager. */
export async function artefactAbsForOpen(vault: VaultManager, canvasId: string, rel: string): Promise<string> {
  const abs = artefactPathAbs(artefactsDirAbs(vault, canvasId), rel)
  if (!abs || !(await fs.stat(abs).then((s) => s.isFile(), () => false))) throw new Error('That file is no longer in the Artefacts folder.')
  return abs
}
