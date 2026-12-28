/// <reference types="electron-vite/node" />
import { promises as fs } from 'fs'
import path from 'path'
import type { AppState } from '../state'
import type { CopilotDataQuery } from '../../../shared/ipc'
import { canvasBackendDirAbs, canvasFolderAbs } from './canvasPaths'
import { readSpaces } from './spaces'
import { readDatabase } from './userDatabase'
import { migrateProjectSidecar } from './sidecar'

/**
 * What Copilot can know about a project's *data* — as opposed to its code — and how it reads it.
 *
 * The data is never pasted into a prompt wholesale. Copilot gets a compact description of where
 * it lives and how it's shaped (`dataSchemaFor`: tables, columns, row counts, JSON paths, a few
 * example values), writes read-only SQL against that, and only what those queries return goes
 * to the model (`runDataQueries`). Every source becomes a SQLite table in a worker thread
 * (canvasDataWorker.ts), so one query language covers all of them:
 *
 *  - the canvas's .caspian/sidecar.json (its saved state — what most canvases keep)
 *  - its accounts and spaces (User registration) — never password hashes
 *  - data files its backend keeps in backend/: JSON, JSON Lines, CSV, and SQLite databases
 *
 * A query is read-only by construction: everything is loaded into memory and nothing is written
 * back. A data change Copilot proposes (and the person confirms) goes through dataHistory.ts,
 * which snapshots the files first so the change shows in History and can be undone.
 */

export type DataSourceSpec = {
  name: string
  label: string
  note?: string
  /** Copilot may change it (a data change — see dataHistory.ts). Accounts and spaces never. */
  writable?: boolean
} & (
  | { kind: 'json'; file?: string; text?: string }
  | { kind: 'jsonl' | 'csv' | 'sqlite'; file: string }
  | { kind: 'rows'; columns: string[]; rows: unknown[][] }
)

export interface DataWorkerInput {
  op: 'schema' | 'query' | 'write'
  sources: DataSourceSpec[]
  /** The queries to run — or, for 'write', the change's statements, in order. */
  queries?: CopilotDataQuery[]
  maxRows?: number
  /** 'write' only: work out the preview, but hand back no file contents. */
  dryRun?: boolean
}

export interface DataWriteResult {
  source: string
  sql: string
  rowsChanged: number
  error?: string
}

/** A changed source's new file contents (`name` is its DataSourceSpec name). */
export interface DataFileOut {
  name: string
  content: string | Uint8Array
}

export interface DataQueryResult {
  source: string
  sql: string
  columns: string[]
  rows: (string | number | Uint8Array | null)[][]
  /** Rows the query produced — more than `rows.length` when `truncated`. */
  totalRows: number
  truncated: boolean
  error?: string
}

export interface DataWorkerOutput {
  schema?: string
  results?: DataQueryResult[]
  writeResults?: DataWriteResult[]
  /** 'write': what the change does, one line each (plus a few example values) — what the person confirms. */
  preview?: string[]
  /** 'write': values / rows changed in all. */
  changed?: number
  files?: DataFileOut[]
  error?: string
}

const MAX_JSON_BYTES = 50 * 1024 * 1024
const MAX_SQLITE_BYTES = 200 * 1024 * 1024
const MAX_DATA_FILES = 30
const SCAN_DEPTH = 3
const MAX_SCHEMA_CHARS = 16_000
const WORKER_TIMEOUT_MS = 20_000
/** Rows kept per query; past this the result says how many there were in all. */
const MAX_ROWS_PER_QUERY = 2000
/** Longest single cell sent to the model. */
const MAX_CELL_CHARS = 400

/** Backend folders that hold code, packages or tooling — never the app's own data. */
const SKIP_DIRS = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.git', 'repo', 'dist', 'build', '.cache'])
const SKIP_FILES = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'jsconfig.json', 'requirements.txt'])
const SQLITE_EXT = new Set(['.db', '.sqlite', '.sqlite3', '.db3'])
const SQLITE_MAGIC = 'SQLite format 3\0'

/** Every place this project keeps data, ready for the worker. Empty when it keeps none. */
export async function collectDataSources(state: AppState, canvasId: string): Promise<DataSourceSpec[]> {
  const { vault, canvasManager } = state
  if (!vault) return []
  const sources: DataSourceSpec[] = []

  const sidecar = await migrateProjectSidecar(canvasFolderAbs(vault, canvasId))
  const sidecarSize = await sizeOf(sidecar)
  if (sidecarSize !== null && sidecarSize <= MAX_JSON_BYTES) {
    sources.push({
      kind: 'json',
      name: 'sidecar',
      label: "the canvas's saved state (.caspian/sidecar.json — written by sidecar.write)",
      file: sidecar,
      writable: true
    })
  }

  // database.json / spaces.json sit next to canvas.json, which is only this project's own
  // folder when its files are the user's (a built-in type's folder is shared and read-only).
  const dir = canvasManager.sourceDirFor(canvasId)
  if (dir && canvasManager.isUserOwned(canvasId)) {
    const db = await readDatabase(dir).catch(() => null)
    const users = db?.users.records ?? []
    if (users.length) {
      sources.push({
        kind: 'rows',
        name: 'users',
        label: 'accounts people registered (User registration); fields is JSON',
        note: 'read-only',
        columns: ['id', 'email', 'name', 'createdAt', 'fields'],
        // Never the password hash.
        rows: users.map((u) => [u.id, u.email, u.name ?? null, u.createdAt, JSON.stringify(u.fields ?? {})])
      })
    }
    const { spaces } = await readSpaces(dir)
    if (spaces.length) {
      sources.push({
        kind: 'rows',
        name: 'spaces',
        label: 'spaces (groups users run); data, public, members and byEmail are JSON',
        note: 'read-only',
        columns: ['id', 'slug', 'name', 'admins', 'data', 'public', 'members', 'byEmail', 'createdBy', 'createdAt', 'updatedAt'],
        rows: spaces.map((s) => [
          s.id, s.slug, s.name, JSON.stringify(s.admins), JSON.stringify(s.data ?? null), JSON.stringify(s.public ?? null),
          JSON.stringify(s.members ?? null), JSON.stringify(s.byEmail ?? {}), s.createdBy, s.createdAt, s.updatedAt
        ])
      })
    }
  }

  sources.push(...(await backendDataFiles(canvasBackendDirAbs(vault, canvasId))))
  return sources
}

/** Data files the backend keeps in its own folder (its working directory). */
async function backendDataFiles(backendDir: string): Promise<DataSourceSpec[]> {
  const found: DataSourceSpec[] = []
  const usedNames = new Set(['sidecar', 'notes', 'users', 'spaces', 'app'])

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > SCAN_DEPTH || found.length >= MAX_DATA_FILES) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (found.length >= MAX_DATA_FILES) return
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(abs, depth + 1)
        continue
      }
      if (!e.isFile() || SKIP_FILES.has(e.name) || e.name.startsWith('_') || e.name.startsWith('.')) continue
      const ext = path.extname(e.name).toLowerCase()
      const rel = path.relative(backendDir, abs).split(path.sep).join('/')
      const size = await sizeOf(abs)
      if (size === null || size === 0) continue
      const name = uniqueName(`backend_${rel.replace(/\.[^.]+$/, '')}`, usedNames)
      const label = `backend/${rel}`

      if (ext === '.json' || ext === '.jsonl' || ext === '.ndjson' || ext === '.csv') {
        if (size > MAX_JSON_BYTES) continue
        const kind = ext === '.json' ? 'json' : ext === '.csv' ? 'csv' : 'jsonl'
        found.push({ kind, name, label, file: abs, writable: true })
      } else if ((SQLITE_EXT.has(ext) || ext === '') && size <= MAX_SQLITE_BYTES && (await isSqlite(abs))) {
        // A WAL-mode database keeps its newest writes in the -wal file until a checkpoint, and
        // only the main file is read here.
        const walSize = await sizeOf(`${abs}-wal`)
        const note = walSize ? 'its most recent writes may not be included yet' : undefined
        found.push({ kind: 'sqlite', name, label, note, file: abs, writable: true })
      }
    }
  }

  await walk(backendDir, 0)
  return found
}

/** The project's data described for a prompt — how to query it, never the data itself. '' when
 *  it keeps no data. Cached until a source file (or the accounts list) changes. */
export async function dataSchemaFor(state: AppState, canvasId: string): Promise<string> {
  const sources = await collectDataSources(state, canvasId)
  if (!sources.length) return ''
  const sig = await signatureOf(sources)
  const cached = schemaCache.get(canvasId)
  if (cached?.sig === sig) return cached.schema

  const out = await runDataWorker({ op: 'schema', sources })
  let schema = out.schema ?? ''
  if (schema.length > MAX_SCHEMA_CHARS) schema = `${schema.slice(0, MAX_SCHEMA_CHARS)}\n… (description cut short)`
  schemaCache.set(canvasId, { sig, schema })
  return schema
}

const schemaCache = new Map<string, { sig: string; schema: string }>()

/** Runs Copilot's queries against the project's data as it is right now. */
export async function runDataQueries(state: AppState, canvasId: string, queries: CopilotDataQuery[]): Promise<DataQueryResult[]> {
  const sources = await collectDataSources(state, canvasId)
  const out = await runDataWorker({ op: 'query', sources, queries, maxRows: MAX_ROWS_PER_QUERY })
  return out.results ?? []
}

/** Query results as prompt text, cut down (whole rows at a time, each query getting a fair
 *  share) to fit `maxChars`. Says so wherever rows were left out, so the answer never presents
 *  a partial list as the whole thing. */
export function formatQueryResults(results: DataQueryResult[], maxChars = Number.POSITIVE_INFINITY): string {
  const perQuery = results.length ? Math.floor(maxChars / results.length) : maxChars
  return results
    .map((r, i) => {
      const head = `### Query ${i + 1} (source "${r.source}")\n${r.sql}\n`
      if (r.error) return `${head}Failed: ${r.error}`
      if (!r.rows.length) return `${head}No rows.`
      const lines = [r.columns.join(' | ')]
      let used = head.length + lines[0].length
      let shown = 0
      for (const row of r.rows) {
        const line = row.map(cellText).join(' | ')
        if (used + line.length + 1 > perQuery) break
        lines.push(line)
        used += line.length + 1
        shown++
      }
      const note = shown < r.totalRows ? `\n(${shown} of ${r.totalRows}${r.totalRows >= MAX_ROWS_PER_QUERY * 50 ? '+' : ''} rows shown)` : ''
      return `${head}${lines.join('\n')}${note}`
    })
    .join('\n\n')
}

function cellText(v: string | number | Uint8Array | null): string {
  if (v === null) return 'NULL'
  if (v instanceof Uint8Array) return `<${v.length} bytes>`
  const s = String(v).replace(/\r?\n/g, '\\n')
  return s.length > MAX_CELL_CHARS ? `${s.slice(0, MAX_CELL_CHARS)}…` : s
}

export async function runDataWorker(input: DataWorkerInput): Promise<DataWorkerOutput> {
  // Imported on demand: the worker is a separate bundle (electron-vite's ?nodeWorker).
  const { default: createWorker } = await import('./canvasDataWorker?nodeWorker')
  const worker = createWorker({ workerData: input })
  try {
    const out = await new Promise<DataWorkerOutput>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Reading the project’s data took too long.')), WORKER_TIMEOUT_MS)
      worker.once('message', (msg: DataWorkerOutput) => {
        clearTimeout(timer)
        resolve(msg)
      })
      worker.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      worker.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Reading the project’s data stopped unexpectedly (${code}).`))
      })
    })
    if (out.error) throw new Error(`Couldn’t read the project’s data: ${out.error}`)
    return out
  } finally {
    void worker.terminate()
  }
}

async function signatureOf(sources: DataSourceSpec[]): Promise<string> {
  const parts = await Promise.all(
    sources.map(async (s) => {
      if (s.kind === 'rows') return `${s.name}:${s.rows.length}:${JSON.stringify(s.rows).length}`
      if (s.kind === 'json' && s.text !== undefined) return `${s.name}:${s.text.length}`
      const stat = await fs.stat(s.file!).catch(() => null)
      return `${s.name}:${stat?.size ?? 0}:${stat?.mtimeMs ?? 0}`
    })
  )
  return parts.join('|')
}

async function sizeOf(file: string): Promise<number | null> {
  const stat = await fs.stat(file).catch(() => null)
  return stat?.isFile() ? stat.size : null
}

async function isSqlite(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r').catch(() => null)
  if (!handle) return false
  try {
    const buf = Buffer.alloc(16)
    await handle.read(buf, 0, 16, 0)
    return buf.toString('latin1') === SQLITE_MAGIC
  } finally {
    await handle.close()
  }
}

/** A SQL-friendly table/source name, unique among the others. */
function uniqueName(raw: string, used: Set<string>): string {
  const base = raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'data'
  let name = base
  for (let n = 2; used.has(name); n++) name = `${base}_${n}`
  used.add(name)
  return name
}
