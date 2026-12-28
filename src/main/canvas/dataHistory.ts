import { promises as fs } from 'fs'
import path from 'path'
import { currentProjectDataPath, migrateProjectSidecar } from './sidecar'
import type { AppState } from '../state'
import type { CopilotDataQuery, DataHistoryEntry } from '../../../shared/ipc'
import { stopBackend } from './backendProcess'
import { canvasFolderAbs } from './canvasPaths'
import { collectDataSources, runDataWorker, type DataSourceSpec } from './canvasData'

/**
 * History for a project's *data* — the counterpart of canvasVersions.ts, which versions its
 * code. Every change Copilot makes to the data (and every restore) is an entry, and before it
 * writes anything the files it's about to change are copied aside, so any entry can be undone
 * from the History tab:
 *
 *   <canvasFolder>/.data-history/
 *     history.json        <- the entries below
 *     3/0, 3/1 …          <- the files as they were just before entry 3 (in its `files` order)
 *
 * Kept in the instance's own folder (beside .caspian/sidecar.json and backend/, the data it covers),
 * dot-named so publishing and the project's file walks skip it. Restoring an entry writes its
 * snapshots back and is itself a new entry, so a restore can be undone too. Only the newest
 * MAX_ENTRIES keep their snapshots.
 */

const DIR = '.data-history'
const MAX_ENTRIES = 30

interface StoredEntry {
  n: number
  createdAt: string
  label: string
  kind: 'change' | 'restore'
  restoredFrom?: number
  /** Paths relative to the canvas folder; `existed` false = the change created it. */
  files: { rel: string; existed: boolean }[]
  /** The statements the change ran ('change' only). */
  writes?: CopilotDataQuery[]
}

interface StoredHistory {
  entries: StoredEntry[]
}

const historyDir = (folder: string): string => path.join(folder, DIR)
const historyPath = (folder: string): string => path.join(historyDir(folder), 'history.json')
const snapshotPath = (folder: string, n: number, i: number): string => path.join(historyDir(folder), String(n), String(i))

async function readHistory(folder: string): Promise<StoredHistory> {
  try {
    const raw = JSON.parse(await fs.readFile(historyPath(folder), 'utf-8')) as StoredHistory
    return { entries: Array.isArray(raw.entries) ? raw.entries : [] }
  } catch {
    return { entries: [] }
  }
}

async function writeHistory(folder: string, history: StoredHistory): Promise<void> {
  await fs.mkdir(historyDir(folder), { recursive: true })
  await fs.writeFile(historyPath(folder), JSON.stringify(history, null, 2), 'utf-8')
}

/** One data change or restore at a time per project — they read, snapshot and write the same files. */
const locks = new Map<string, Promise<unknown>>()
function withLock<T>(canvasId: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(canvasId) ?? Promise.resolve()).catch(() => undefined).then(fn)
  locks.set(canvasId, run)
  return run
}

/** The History tab's "Data changes" list, newest last. */
export async function getDataHistory(state: AppState, canvasId: string): Promise<DataHistoryEntry[]> {
  if (!state.vault) return []
  const folder = canvasFolderAbs(state.vault, canvasId)
  const { entries } = await readHistory(folder)
  const kept = new Set(entries.slice(-MAX_ENTRIES).map((e) => e.n))
  return entries.map((e) => ({
    n: e.n,
    createdAt: e.createdAt,
    label: e.label,
    kind: e.kind,
    restoredFrom: e.restoredFrom,
    files: e.files.map((f) => currentProjectDataPath(f.rel)),
    restorable: kept.has(e.n)
  }))
}

/** Works out what a change would do, on a copy, without touching anything: the preview lines
 *  and how many values/rows it changes. Throws the first statement's error, if one fails. */
export async function previewDataChange(
  state: AppState,
  canvasId: string,
  writes: CopilotDataQuery[]
): Promise<{ preview: string[]; changed: number; error?: string }> {
  const sources = await collectDataSources(state, canvasId)
  const out = await runDataWorker({ op: 'write', sources, queries: writes, dryRun: true })
  const failed = out.writeResults?.find((r) => r.error)
  if (failed) return { preview: [], changed: 0, error: `${failed.sql}\nFailed: ${failed.error}` }
  return { preview: out.preview ?? [], changed: out.changed ?? 0 }
}

/** Applies a confirmed change: runs it again on the data as it is now, snapshots every file it
 *  changes, then writes them. Returns the new history entry's number. */
export async function applyDataChange(state: AppState, canvasId: string, writes: CopilotDataQuery[], label: string): Promise<number> {
  const vault = state.vault
  if (!vault) throw new Error('No folder is open.')
  return withLock(canvasId, async () => {
    const sources = await collectDataSources(state, canvasId)
    const out = await runDataWorker({ op: 'write', sources, queries: writes })
    const failed = out.writeResults?.find((r) => r.error)
    if (failed) throw new Error(`The change couldn't be made: ${failed.error}`)
    if (!out.files?.length) throw new Error('Nothing to change — the data already matches.')

    const byName = new Map(sources.map((s) => [s.name, s]))
    const changes = out.files.map((f) => ({ file: fileOf(byName.get(f.name)), content: f.content }))
    return commit(state, canvasId, changes, { kind: 'change', label: label.slice(0, 160), writes })
  })
}

/** Puts the data entry `n` changed back the way it was just before it — itself a new entry. */
export async function restoreDataVersion(state: AppState, canvasId: string, n: number): Promise<number> {
  const vault = state.vault
  if (!vault) throw new Error('No folder is open.')
  return withLock(canvasId, async () => {
    const folder = canvasFolderAbs(vault, canvasId)
    await migrateProjectSidecar(folder)
    const history = await readHistory(folder)
    const entry = history.entries.find((e) => e.n === n)
    if (!entry) throw new Error('That data change is no longer in History.')
    if (!history.entries.slice(-MAX_ENTRIES).includes(entry)) throw new Error('That data change is too old to restore.')
    const changes = await Promise.all(
      entry.files.map(async (f, i) => ({
        file: path.join(folder, currentProjectDataPath(f.rel)),
        content: f.existed ? await fs.readFile(snapshotPath(folder, n, i)) : null
      }))
    )
    return commit(state, canvasId, changes, {
      kind: 'restore',
      label: `Restored the data from before D${n}${entry.kind === 'change' ? `: ${entry.label}` : ''}`.slice(0, 160),
      restoredFrom: n
    })
  })
}

/** Snapshots each file, writes the new contents (null = delete) and records the entry. A failed
 *  write puts back whatever was already written, so a change lands whole or not at all. */
async function commit(
  state: AppState,
  canvasId: string,
  changes: { file: string; content: string | Uint8Array | null }[],
  meta: Pick<StoredEntry, 'kind' | 'label' | 'restoredFrom' | 'writes'>
): Promise<number> {
  const folder = canvasFolderAbs(state.vault!, canvasId)
  for (const c of changes) {
    if (!isInside(folder, c.file)) throw new Error('A data change can only touch this project’s own files.')
  }

  // The backend may hold its data files open (a database connection, an in-memory copy it saves
  // later): stop it so it can't write over the change. It restarts on the next backend.call.
  const backendDir = path.join(folder, 'backend')
  if (changes.some((c) => isInside(backendDir, c.file))) {
    await stopBackend(state, canvasId)
    for (const c of changes) {
      const wal = await fs.stat(`${c.file}-wal`).catch(() => null)
      if (wal && wal.size > 0) {
        throw new Error(`${path.basename(c.file)} has unsaved writes in its -wal file — open the project once so its backend saves them, then try again.`)
      }
    }
  }

  const history = await readHistory(folder)
  const n = (history.entries.at(-1)?.n ?? 0) + 1
  await fs.mkdir(path.join(historyDir(folder), String(n)), { recursive: true })
  const files: StoredEntry['files'] = []
  for (const [i, c] of changes.entries()) {
    const existed = await fs
      .copyFile(c.file, snapshotPath(folder, n, i))
      .then(() => true)
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return false
        throw err
      })
    files.push({ rel: path.relative(folder, c.file).split(path.sep).join('/'), existed })
  }

  const written: number[] = []
  try {
    for (const [i, c] of changes.entries()) {
      if (c.content === null) await fs.rm(c.file, { force: true })
      else {
        await fs.mkdir(path.dirname(c.file), { recursive: true })
        await fs.writeFile(c.file, c.content)
      }
      written.push(i)
    }
  } catch (err) {
    for (const i of written) {
      if (files[i].existed) await fs.copyFile(snapshotPath(folder, n, i), changes[i].file).catch(() => undefined)
      else await fs.rm(changes[i].file, { force: true }).catch(() => undefined)
    }
    await fs.rm(path.join(historyDir(folder), String(n)), { recursive: true, force: true })
    throw err
  }

  history.entries.push({ n, createdAt: new Date().toISOString(), files, ...meta })
  // Older entries stay listed but give up their snapshots.
  for (const old of history.entries.slice(0, -MAX_ENTRIES)) {
    await fs.rm(path.join(historyDir(folder), String(old.n)), { recursive: true, force: true })
  }
  await writeHistory(folder, history)
  return n
}

function fileOf(spec: DataSourceSpec | undefined): string {
  if (!spec || spec.kind === 'rows' || !spec.file) throw new Error('That data can’t be changed.')
  return spec.file
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}
