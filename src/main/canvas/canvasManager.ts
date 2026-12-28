import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { loadManifestsFromDir, validateManifest, type ManifestEntry } from './manifest'
import { buildCanvasUrl } from './canvasUrl'
import { activeCanvasTypesRoot, isUnderUserCanvases, userCanvasesRoot } from '../resourcePaths'
import type { Capability, CanvasManifest, InstalledCanvas } from '../../../shared/types'
import type { VaultManager } from '../vault/vaultManager'

const APPROVALS_FILE = 'canvas-approvals.json'

/** Per-instance renderer forks live here (one folder per forked instance, named
 *  by a hash of the instance id). `_`-prefixed so loadManifestsFromDir skips it
 *  when scanning userCanvasesRoot for real canvas types. Inside the vault, like the
 *  types themselves. */
export const FORKS_DIRNAME = '_forks'

export function canvasForksRoot(): string {
  return path.join(userCanvasesRoot(), FORKS_DIRNAME)
}

/** A fork's folder name under a forks root: a hash of the instance id. */
export function forkFolderName(instanceId: string): string {
  return createHash('sha256').update(instanceId).digest('hex').slice(0, 24)
}

export function forkDirForInstance(instanceId: string): string {
  return path.join(canvasForksRoot(), forkFolderName(instanceId))
}

export class CanvasManager {
  private manifests = new Map<string, ManifestEntry>()
  private approvals = new Map<string, Capability[]>()
  /** instanceId -> that instance's own forked renderer (see FORKS_DIRNAME). A fork
   *  shadows the underlying bundled/AI type for this one instance, so "Change this
   *  canvas" can edit a built-in canvas (Image, 3D model, Map, Webpage) without
   *  touching its read-only package or its siblings. */
  private forks = new Map<string, ManifestEntry>()

  /** Every directory that may contain canvas type folders (canvas.json + dist/), in
   *  load order. Later roots win on id collision — lets a user-installed canvas
   *  (see resourcePaths.ts#userCanvasesRoot) shadow a bundled one of the same id.
   *  A function, since the user root is the open vault's and changes with it. */
  constructor(private roots: () => string[]) {}

  async load(): Promise<void> {
    const merged = new Map<string, ManifestEntry>()
    for (const root of this.roots()) {
      const list = await loadManifestsFromDir(root)
      for (const entry of list) merged.set(entry.manifest.id, entry)
    }
    this.manifests = merged
    await this.loadForks()
  }

  private async loadForks(): Promise<void> {
    const next = new Map<string, ManifestEntry>()
    if (!activeCanvasTypesRoot()) {
      this.forks = next
      return
    }
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(canvasForksRoot(), { withFileTypes: true })
    } catch {
      this.forks = next
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = path.join(canvasForksRoot(), entry.name)
      try {
        const raw = JSON.parse(await fs.readFile(path.join(dir, 'canvas.json'), 'utf-8'))
        const manifest = validateManifest(raw, dir)
        // The folder is hash-named; the real instance id is the manifest's own id.
        next.set(manifest.id, { manifest, dir })
      } catch (err) {
        console.warn(`[caspian] skipping canvas fork at ${dir}:`, err instanceof Error ? err.message : err)
      }
    }
    this.forks = next
  }

  hasFork(instanceId: string): boolean {
    return this.forks.has(instanceId)
  }

  /** Point an instance's fork at a new id after the instance is renamed. */
  async renameFork(oldId: string, newId: string): Promise<void> {
    const from = forkDirForInstance(oldId)
    try {
      await fs.access(path.join(from, 'canvas.json'))
    } catch {
      return
    }
    const to = forkDirForInstance(newId)
    await fs.rm(to, { recursive: true, force: true })
    await fs.rename(from, to)
    for (const rel of ['canvas.json', path.join('dist', 'canvas.json')]) {
      const p = path.join(to, rel)
      try {
        const m = JSON.parse(await fs.readFile(p, 'utf-8'))
        m.id = newId
        await fs.writeFile(p, JSON.stringify(m, null, 2), 'utf-8')
      } catch {
        /* dist/canvas.json is optional */
      }
    }
    await this.loadForks()
  }

  /** Drop an instance's fork (on delete). */
  async deleteFork(instanceId: string): Promise<void> {
    await fs.rm(forkDirForInstance(instanceId), { recursive: true, force: true })
    this.forks.delete(instanceId)
  }

  /** A user-created canvas instance has id "<typeId>__<randomId>" — real bundled ids
   *  never contain "__", so this is a safe no-op for them. Centralizing the split here
   *  means every other manifest/approval/dist-dir lookup works transparently for both
   *  real canvas types and instances of them, without those callers knowing the
   *  difference. */
  private typeIdOf(id: string): string {
    const i = id.indexOf('__')
    return i === -1 ? id : id.slice(0, i)
  }

  async loadApprovals(vault: VaultManager): Promise<void> {
    const stored = await vault.readJson<Record<string, Capability[]>>(APPROVALS_FILE, {})
    this.approvals = new Map(Object.entries(stored))
  }

  private async persistApprovals(vault: VaultManager): Promise<void> {
    await vault.writeJson(APPROVALS_FILE, Object.fromEntries(this.approvals))
  }

  list(): CanvasManifest[] {
    return [...this.manifests.values()].map((e) => e.manifest)
  }

  /** The approval-map key for an id: the full instance id when it has its own
   *  renderer fork (its capabilities can differ from the type's), else the shared
   *  canvas-type id. */
  private approvalKey(id: string): string {
    return this.forks.has(id) ? id : this.typeIdOf(id)
  }

  getManifest(id: string): CanvasManifest | undefined {
    return this.forks.get(id)?.manifest ?? this.manifests.get(this.typeIdOf(id))?.manifest
  }

  isApproved(id: string): boolean {
    return this.approvals.has(this.approvalKey(id))
  }

  getApprovedCapabilities(id: string): Capability[] {
    return this.approvals.get(this.approvalKey(id)) ?? []
  }

  /** Approval is granted per canvas *type* (shared by every instance) — or, for an
   *  instance with its own renderer fork, per instance. `exclude` withholds a
   *  capability the first time it's seen (e.g. 'backend' stays behind its explicit
   *  prompt even when the rest of a canvas's capabilities are auto-approved) — but
   *  never strips one the user already granted. */
  async approve(id: string, vault: VaultManager, exclude: Capability[] = []): Promise<void> {
    const key = this.approvalKey(id)
    const manifest = this.getManifest(id)
    if (!manifest) throw new Error(`Unknown project "${key}".`)
    const alreadyApproved = this.approvals.get(key) ?? []
    const next = manifest.capabilities.filter(
      (c) => !exclude.includes(c) || alreadyApproved.includes(c)
    )
    this.approvals.set(key, next)
    await this.persistApprovals(vault)
  }

  async revoke(id: string, vault: VaultManager): Promise<void> {
    this.approvals.delete(this.approvalKey(id))
    await this.persistApprovals(vault)
  }

  hasCapability(id: string, cap: Capability): boolean {
    return this.getApprovedCapabilities(id).includes(cap)
  }

  entryDirFor(id: string): string {
    const fork = this.forks.get(id)
    if (fork) return path.join(fork.dir, 'dist')
    const entry = this.manifests.get(this.typeIdOf(id))
    return entry ? path.join(entry.dir, 'dist') : ''
  }

  /** The canvas's own folder (contains canvas.json + dist/, and versions/ for a
   *  revisable one) — needed by the "Change this canvas" flow. A forked instance
   *  resolves to its fork folder; everything else to its canvas type. Null for an
   *  unknown id. */
  sourceDirFor(id: string): string | null {
    return this.forks.get(id)?.dir ?? this.manifests.get(this.typeIdOf(id))?.dir ?? null
  }

  /** True when the files "Change this canvas" would edit live in the user's
   *  writable canvases dir: an AI-generated type, an "I'll write my own canvas"
   *  install, or any instance that already has its own renderer fork. */
  isUserOwned(id: string): boolean {
    const dir = this.sourceDirFor(id)
    return dir != null && isUnderUserCanvases(dir)
  }

  toInstalledCanvas(id: string): InstalledCanvas | null {
    const manifest = this.getManifest(id)
    if (!manifest) return null
    return {
      manifest,
      entryUrl: buildCanvasUrl(id, manifest.renderer),
      approvedCapabilities: this.getApprovedCapabilities(id),
      // Any instance can be changed with AI: user-owned ones are edited in place,
      // a built-in one is forked into a per-instance copy on the first change.
      revisable: id.includes('__')
    }
  }
}
