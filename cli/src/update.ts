import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { CASPIAN_HOME, writeJson } from './config.js'

/**
 * "A newer caspian is out": at most once a day, the npm registry's latest @caspianmd/caspian,
 * cached in ~/.caspian/update.json so a session never waits on it. The copy bundled inside
 * the desktop app is told to update the app instead — it moves with the app's releases.
 * `CASPIAN_NO_UPDATE_CHECK=1` turns it off.
 */

const LATEST_URL = process.env.CASPIAN_UPDATE_URL ?? 'https://registry.npmjs.org/@caspianmd/caspian/latest'
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000
const TIMEOUT_MS = 4000

interface UpdateCache {
  checkedAt: number
  latest: string
}

const cachePath = (): string => path.join(CASPIAN_HOME, 'update.json')

/** 1 when `a` is newer than `b`, -1 when older, 0 when the same (x.y.z; a pre-release part counts as older). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: boolean } => {
    const [main, pre] = v.trim().replace(/^v/, '').split('-', 2)
    return { nums: main.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre !== undefined }
  }
  const x = parse(a)
  const y = parse(b)
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  if (x.pre !== y.pre) return x.pre ? -1 : 1
  return 0
}

/** Running from inside the desktop app (its Electron runtime, or its resources/cli folder). */
export function isBundled(script = fileURLToPath(import.meta.url)): boolean {
  if (process.versions.electron) return true
  return /[\\/]resources[\\/]cli[\\/]/i.test(script)
}

/** What to tell the user about `latest`, or null when they're up to date. */
export function updateNotice(current: string, latest: string | null, bundled = isBundled()): string | null {
  if (!latest || compareVersions(latest, current) <= 0) return null
  return bundled ? `caspian ${latest} is out — update the Caspian app to get it` : `caspian ${latest} available — npm update -g @caspianmd/caspian`
}

/** Whether a cached answer is too old to trust. */
export const isStale = (cache: UpdateCache | null, now = Date.now()): boolean => !cache || now - cache.checkedAt > CHECK_EVERY_MS

async function readCache(): Promise<UpdateCache | null> {
  try {
    const c = JSON.parse(await fs.readFile(cachePath(), 'utf-8')) as UpdateCache
    return typeof c.latest === 'string' && typeof c.checkedAt === 'number' ? c : null
  } catch {
    return null
  }
}

async function fetchLatest(): Promise<string | null> {
  try {
    const res = await fetch(LATEST_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const v = ((await res.json()) as { version?: unknown }).version
    return typeof v === 'string' ? v : null
  } catch {
    return null
  }
}

/** The notice from the cache only — no network. For one-shot runs. */
export async function cachedUpdateNotice(current: string): Promise<string | null> {
  if (process.env.CASPIAN_NO_UPDATE_CHECK === '1') return null
  return updateNotice(current, (await readCache())?.latest ?? null)
}

/** The notice, asking npm first when the cached answer is over a day old — or always, with
 *  `fresh` (every new interactive session). Never throws; offline falls back to the cache. */
export async function checkForUpdate(current: string, opts: { fresh?: boolean } = {}): Promise<string | null> {
  if (process.env.CASPIAN_NO_UPDATE_CHECK === '1') return null
  const cache = await readCache()
  if (!opts.fresh && !isStale(cache)) return updateNotice(current, cache!.latest)
  const latest = await fetchLatest()
  if (latest) await writeJson(cachePath(), { checkedAt: Date.now(), latest }).catch(() => undefined)
  return updateNotice(current, latest ?? cache?.latest ?? null)
}
