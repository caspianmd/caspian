import { promises as fs } from 'fs'
import path from 'path'
import type { CanvasManifest } from '../../../shared/types'
import type { CanvasVersionsInfo } from '../../../shared/ipc'

/**
 * Linear version history for an AI-generated canvas, stored beside its files:
 *
 *   <typeDir>/
 *     canvas.json          <- the currently-shown version (what CanvasManager reads)
 *     dist/renderer.html   <- ditto
 *     versions/
 *       versions.json      <- the metadata below
 *       1.html  1.json     <- v1 (html + full manifest)
 *       1.pages.json       <- v1's other pages, { "<file>": "<html>" } (multi-page canvases only)
 *       1.assets.json      <- v1's text assets in dist/ (.js/.css/.json), { "<file>": "<text>" } — see below
 *       2.html  2.json     <- v2 …
 *       candidate.html/json <- a revision awaiting accept/reject (optional)
 *
 * Assets: a hand-written project keeps its scripts and styles as separate dist/ files, which
 * the project agent can edit, so each version snapshots them too (files up to
 * ASSET_MAX_BYTES; bigger ones, like a bundled canvas's library, are never tracked or
 * touched). Versions from before snapshots existed have no assets.json: they couldn't
 * change assets, so they all share the first snapshot ever taken (`readAssets`).
 *
 * Versions are a strict stack: entries are always 1..count. Branching from a non-tip
 * version (accepting a candidate that came from an older version, or deleting from a
 * version) truncates everything above it.
 */

const DIR = 'versions'
const META = 'versions.json'

interface VersionsMeta {
  count: number
  current: number
  candidate: { from: number; createdAt: string; instruction: string } | null
  entries: { n: number; createdAt: string; label: string }[]
}

const metaPath = (dir: string): string => path.join(dir, DIR, META)
const htmlPath = (dir: string, n: number | 'candidate'): string => path.join(dir, DIR, `${n}.html`)
const manifestPath = (dir: string, n: number | 'candidate'): string => path.join(dir, DIR, `${n}.json`)
const pagesPath = (dir: string, n: number | 'candidate'): string => path.join(dir, DIR, `${n}.pages.json`)
const assetsPath = (dir: string, n: number | 'candidate'): string => path.join(dir, DIR, `${n}.assets.json`)

/** A version's pages other than renderer.html, keyed by file name (see CanvasManifest.pages). */
export type ExtraPages = Record<string, string>

async function readPages(dir: string, n: number | 'candidate'): Promise<ExtraPages> {
  try {
    const raw = JSON.parse(await fs.readFile(pagesPath(dir, n), 'utf-8')) as unknown
    return raw && typeof raw === 'object' ? (raw as ExtraPages) : {}
  } catch {
    return {}
  }
}

async function writePages(dir: string, n: number | 'candidate', pages: ExtraPages): Promise<void> {
  if (Object.keys(pages).length) await fs.writeFile(pagesPath(dir, n), JSON.stringify(pages), 'utf-8')
  else await fs.rm(pagesPath(dir, n), { force: true })
}

/** Only plain page file names ever get written into dist/. */
const SAFE_PAGE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.html$/

/** A version's text assets in dist/ (scripts, styles, data), keyed by file name. */
export type DistAssets = Record<string, string>

/** Text assets a version tracks: plain names, not canvas.json (written from the manifest). */
export const SAFE_ASSET_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(js|mjs|css|json)$/
export const ASSET_MAX_BYTES = 256 * 1024

export function isTrackedAsset(file: string): boolean {
  return SAFE_ASSET_FILE.test(file) && file !== 'canvas.json'
}

/** The tracked text assets currently in dist/. */
export async function readShownAssets(dir: string): Promise<DistAssets> {
  const out: DistAssets = {}
  const entries = await fs.readdir(path.join(dir, 'dist'), { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (!e.isFile() || !isTrackedAsset(e.name)) continue
    const abs = path.join(dir, 'dist', e.name)
    const stat = await fs.stat(abs).catch(() => null)
    if (stat && stat.size <= ASSET_MAX_BYTES) out[e.name] = await fs.readFile(abs, 'utf-8')
  }
  return out
}

async function readAssetsFile(dir: string, n: number | 'candidate'): Promise<DistAssets | null> {
  try {
    const raw = JSON.parse(await fs.readFile(assetsPath(dir, n), 'utf-8')) as unknown
    return raw && typeof raw === 'object' ? (raw as DistAssets) : null
  } catch {
    return null
  }
}

/** Version `n`'s assets: its own snapshot, else (a version from before snapshots) the
 *  earliest snapshot there is, else null — nothing tracked, leave dist/ as it is. */
async function readAssets(dir: string, n: number | 'candidate', count: number): Promise<DistAssets | null> {
  const own = await readAssetsFile(dir, n)
  if (own) return own
  for (let k = 1; k <= count; k++) {
    const snap = await readAssetsFile(dir, k)
    if (snap) return snap
  }
  return null
}

async function writeAssets(dir: string, n: number | 'candidate', assets: DistAssets | null): Promise<void> {
  if (assets) await fs.writeFile(assetsPath(dir, n), JSON.stringify(assets), 'utf-8')
  else await fs.rm(assetsPath(dir, n), { force: true })
}

async function readMeta(dir: string): Promise<VersionsMeta | null> {
  try {
    return JSON.parse(await fs.readFile(metaPath(dir), 'utf-8')) as VersionsMeta
  } catch {
    return null
  }
}

async function writeMeta(dir: string, m: VersionsMeta): Promise<void> {
  await fs.mkdir(path.join(dir, DIR), { recursive: true })
  await fs.writeFile(metaPath(dir), JSON.stringify(m, null, 2), 'utf-8')
}

async function rmVersion(dir: string, n: number | 'candidate'): Promise<void> {
  await fs.rm(htmlPath(dir, n), { force: true })
  await fs.rm(manifestPath(dir, n), { force: true })
  await fs.rm(pagesPath(dir, n), { force: true })
  await fs.rm(assetsPath(dir, n), { force: true })
}

/** Makes dist/'s tracked assets exactly `assets`: writes each, and removes tracked-size files
 *  it doesn't list. Untracked (oversized) files are never touched. */
async function writeShownAssets(dir: string, assets: DistAssets): Promise<void> {
  for (const [file, body] of Object.entries(assets)) {
    if (isTrackedAsset(file)) await fs.writeFile(path.join(dir, 'dist', file), body, 'utf-8')
  }
  const entries = await fs.readdir(path.join(dir, 'dist'), { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (!e.isFile() || !isTrackedAsset(e.name) || e.name in assets) continue
    const abs = path.join(dir, 'dist', e.name)
    const stat = await fs.stat(abs).catch(() => null)
    if (stat && stat.size <= ASSET_MAX_BYTES) await fs.rm(abs, { force: true })
  }
}

/** Write `manifest` + `html` as the canvas's live files (canvas.json at the type-dir root
 *  is what CanvasManager.load() reads; dist/ is what the iframe loads). */
export async function writeShownCanvas(dir: string, manifest: CanvasManifest, html: string, pages: ExtraPages = {}): Promise<void> {
  await fs.mkdir(path.join(dir, 'dist'), { recursive: true })
  // Pages the currently-shown version had but this one doesn't are removed from dist/.
  let previous: CanvasManifest | null = null
  try {
    previous = JSON.parse(await fs.readFile(path.join(dir, 'canvas.json'), 'utf-8')) as CanvasManifest
  } catch {
    previous = null
  }
  const mj = JSON.stringify(manifest, null, 2)
  await fs.writeFile(path.join(dir, 'canvas.json'), mj, 'utf-8')
  await fs.writeFile(path.join(dir, 'dist', 'canvas.json'), mj, 'utf-8')
  await fs.writeFile(path.join(dir, 'dist', 'renderer.html'), html, 'utf-8')
  for (const [file, body] of Object.entries(pages)) {
    if (SAFE_PAGE_FILE.test(file) && file !== 'renderer.html') await fs.writeFile(path.join(dir, 'dist', file), body, 'utf-8')
  }
  for (const old of previous?.pages ?? []) {
    if (old.file === 'renderer.html' || old.file in pages || !SAFE_PAGE_FILE.test(old.file)) continue
    await fs.rm(path.join(dir, 'dist', old.file), { force: true })
  }
}

async function show(dir: string, n: number | 'candidate'): Promise<void> {
  const html = await fs.readFile(htmlPath(dir, n), 'utf-8')
  const manifest = JSON.parse(await fs.readFile(manifestPath(dir, n), 'utf-8')) as CanvasManifest
  await writeShownCanvas(dir, manifest, html, await readPages(dir, n))
  const assets = await readAssets(dir, n, (await readMeta(dir))?.count ?? 0)
  if (assets) await writeShownAssets(dir, assets)
}

/** The currently-shown version's other pages, read back from dist/. */
export async function readShownPages(dir: string, manifest: CanvasManifest): Promise<ExtraPages> {
  const out: ExtraPages = {}
  for (const p of manifest.pages ?? []) {
    if (p.file === manifest.renderer || !SAFE_PAGE_FILE.test(p.file)) continue
    try {
      out[p.file] = await fs.readFile(path.join(dir, 'dist', p.file), 'utf-8')
    } catch {
      /* listed but missing — the build that wrote it failed half way; leave it out */
    }
  }
  return out
}

/** First version of a freshly generated canvas — or, from `ensureVersioned`, an existing
 *  canvas's current files. Without `assets`, dist/'s current assets are snapshotted as they are. */
export async function initVersions(
  dir: string,
  manifest: CanvasManifest,
  html: string,
  pages: ExtraPages = {},
  assets?: DistAssets
): Promise<void> {
  await fs.mkdir(path.join(dir, DIR), { recursive: true })
  await fs.writeFile(htmlPath(dir, 1), html, 'utf-8')
  await fs.writeFile(manifestPath(dir, 1), JSON.stringify(manifest, null, 2), 'utf-8')
  await writePages(dir, 1, pages)
  await writeAssets(dir, 1, assets ?? (await readShownAssets(dir)))
  await writeMeta(dir, {
    count: 1,
    current: 1,
    candidate: null,
    entries: [{ n: 1, createdAt: new Date().toISOString(), label: 'Initial version' }]
  })
  await show(dir, 1)
}

/** A canvas generated before version history existed — adopt its current dist/ as v1. One
 *  versioned before asset snapshots existed gets its assets snapshotted now, before any
 *  change can touch them (see `readAssets`). */
export async function ensureVersioned(dir: string, manifest: CanvasManifest, html: string, pages: ExtraPages = {}): Promise<void> {
  const meta = await readMeta(dir)
  if (!meta) return initVersions(dir, manifest, html, pages)
  if (!(await readAssets(dir, meta.current, meta.count))) await writeAssets(dir, meta.current, await readShownAssets(dir))
}

/** Stage a revision as the pending candidate and show it in dist/ so the user can try it
 *  before accepting. `fromN` is the version they were viewing when they asked. */
export async function stageCandidate(
  dir: string,
  fromN: number,
  instruction: string,
  manifest: CanvasManifest,
  html: string,
  pages: ExtraPages = {},
  assets?: DistAssets
): Promise<void> {
  const meta = await readMeta(dir)
  if (!meta) throw new Error('This project has no version history.')
  await fs.writeFile(htmlPath(dir, 'candidate'), html, 'utf-8')
  await fs.writeFile(manifestPath(dir, 'candidate'), JSON.stringify(manifest, null, 2), 'utf-8')
  await writePages(dir, 'candidate', pages)
  // A change that didn't touch assets keeps the ones of the version it came from.
  await writeAssets(dir, 'candidate', assets ?? (await readAssets(dir, fromN, meta.count)))
  meta.candidate = { from: fromN, createdAt: new Date().toISOString(), instruction }
  await writeMeta(dir, meta)
  await show(dir, 'candidate')
}

/** Accept commits the candidate as version (from + 1), discarding any versions above
 *  `from`. Reject deletes it and restores the previously-live version. Returns whether
 *  it was accepted and, if so, the instruction that produced it (so the caller can add
 *  it to the canvas's change history). */
export async function resolveCandidate(
  dir: string,
  accept: boolean
): Promise<{ accepted: boolean; instruction: string | null }> {
  const meta = await readMeta(dir)
  if (!meta?.candidate) throw new Error('There is no pending change to review.')
  const { from, createdAt, instruction } = meta.candidate

  if (!accept) {
    await rmVersion(dir, 'candidate')
    meta.candidate = null
    await writeMeta(dir, meta)
    await show(dir, meta.current)
    return { accepted: false, instruction: null }
  }

  for (let k = from + 1; k <= meta.count; k++) await rmVersion(dir, k)
  const newN = from + 1
  await fs.rename(htmlPath(dir, 'candidate'), htmlPath(dir, newN))
  await fs.rename(manifestPath(dir, 'candidate'), manifestPath(dir, newN))
  await writePages(dir, newN, await readPages(dir, 'candidate'))
  await fs.rm(pagesPath(dir, 'candidate'), { force: true })
  await writeAssets(dir, newN, await readAssetsFile(dir, 'candidate'))
  await fs.rm(assetsPath(dir, 'candidate'), { force: true })
  meta.entries = meta.entries.filter((e) => e.n <= from)
  meta.entries.push({ n: newN, createdAt, label: instruction.slice(0, 120) })
  meta.count = newN
  meta.current = newN
  meta.candidate = null
  await writeMeta(dir, meta)
  await show(dir, newN)
  return { accepted: true, instruction }
}

/** Switch which committed version is live. Abandons any pending candidate. */
export async function setCurrentVersion(dir: string, n: number): Promise<void> {
  const meta = await readMeta(dir)
  if (!meta) throw new Error('This project has no version history.')
  if (n < 1 || n > meta.count) throw new Error('That version no longer exists.')
  if (meta.candidate) {
    await rmVersion(dir, 'candidate')
    meta.candidate = null
  }
  meta.current = n
  await writeMeta(dir, meta)
  await show(dir, n)
}

/** Delete version `n` and everything after it. */
export async function deleteVersionsFrom(dir: string, n: number): Promise<void> {
  const meta = await readMeta(dir)
  if (!meta) throw new Error('This project has no version history.')
  if (n <= 1) throw new Error('The original version can’t be deleted.')
  if (n > meta.count) return
  for (let k = n; k <= meta.count; k++) await rmVersion(dir, k)
  if (meta.candidate) {
    await rmVersion(dir, 'candidate')
    meta.candidate = null
  }
  meta.entries = meta.entries.filter((e) => e.n < n)
  meta.count = n - 1
  if (meta.current >= n) meta.current = meta.count
  await writeMeta(dir, meta)
  await show(dir, meta.current)
}

export async function getVersionsInfo(dir: string): Promise<CanvasVersionsInfo> {
  const meta = await readMeta(dir)
  if (!meta) return { count: 0, current: 0, candidate: null, entries: [] }
  return { count: meta.count, current: meta.current, candidate: meta.candidate, entries: meta.entries }
}
