import { promises as fs } from 'fs'
import path from 'path'
import { ALL_CAPABILITIES, HOST_API_VERSION, RETIRED_CAPABILITIES, type CanvasFeature, type CanvasManifest } from '../../../shared/types'
import { sanitizePages } from './pages'

/** Coerce a manifest's `features` into a clean `CanvasFeature[]`: objects only,
 *  a non-empty string `id` and `label`, ids kebab-ish and unique, sane lengths,
 *  capped count. Anything malformed is dropped rather than failing the whole
 *  canvas — a bad feature tag shouldn't make a canvas unloadable. */
function sanitizeFeatures(raw: unknown): CanvasFeature[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: CanvasFeature[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') : ''
    const label = typeof r.label === 'string' ? r.label.trim() : ''
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    const description = typeof r.description === 'string' && r.description.trim() ? r.description.trim().slice(0, 200) : undefined
    out.push({ id: id.slice(0, 60), label: label.slice(0, 80), description })
    if (out.length >= 24) break
  }
  return out
}

export class ManifestError extends Error {}

function assertString(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new ManifestError(`Manifest field "${field}" must be a non-empty string.`)
  return v
}

export function validateManifest(raw: unknown, sourceDir: string): CanvasManifest {
  if (typeof raw !== 'object' || raw === null) {
    throw new ManifestError(`canvas.json in ${sourceDir} is not a JSON object.`)
  }
  const m = raw as Record<string, unknown>

  const id = assertString(m.id, 'id')
  const name = assertString(m.name, 'name')
  const version = assertString(m.version, 'version')
  const author = assertString(m.author, 'author')
  const apiVersion = assertString(m.apiVersion, 'apiVersion')
  const renderer = assertString(m.renderer, 'renderer')

  if (apiVersion !== HOST_API_VERSION) {
    throw new ManifestError(
      `Project "${id}" declares apiVersion "${apiVersion}" but this host implements "${HOST_API_VERSION}". It needs an update.`
    )
  }

  const schema = (m.schema ?? {}) as CanvasManifest['schema']
  if (typeof schema !== 'object' || schema === null) {
    throw new ManifestError(`Project "${id}" has an invalid schema.`)
  }

  // Older projects still list the removed notes capabilities — drop them instead of failing to load.
  const capabilities = (Array.isArray(m.capabilities) ? m.capabilities : []).filter((c) => !RETIRED_CAPABILITIES.includes(c))
  for (const c of capabilities) {
    if (!ALL_CAPABILITIES.includes(c)) {
      throw new ManifestError(`Project "${id}" requests unknown capability "${String(c)}".`)
    }
  }

  const features = sanitizeFeatures(m.features)
  const pages = sanitizePages(m.pages, renderer, name)

  return {
    id,
    name,
    version,
    author,
    apiVersion,
    renderer,
    description: typeof m.description === 'string' ? m.description : undefined,
    schema,
    capabilities: capabilities as CanvasManifest['capabilities'],
    ...(features.length ? { features } : {}),
    ...(pages ? { pages } : {}),
    ...(m.publishedSidecar === 'split' ? { publishedSidecar: 'split' as const } : {})
  }
}

export interface ManifestEntry {
  manifest: CanvasManifest
  /** Absolute path to the canvas's own folder (containing canvas.json and dist/). */
  dir: string
}

export async function loadManifestsFromDir(canvasesRoot: string): Promise<ManifestEntry[]> {
  let entries: import('fs').Dirent[]
  try {
    entries = await fs.readdir(canvasesRoot, { withFileTypes: true })
  } catch {
    return []
  }

  const manifests: ManifestEntry[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_')) continue
    const dir = path.join(canvasesRoot, entry.name)
    const manifestPath = path.join(dir, 'canvas.json')
    try {
      const raw = JSON.parse(await fs.readFile(manifestPath, 'utf-8'))
      manifests.push({ manifest: validateManifest(raw, dir), dir })
    } catch (err) {
      console.warn(`[caspian] skipping canvas at ${dir}:`, err instanceof Error ? err.message : err)
    }
  }
  return manifests
}
