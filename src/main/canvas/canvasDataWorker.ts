import { promises as fs } from 'fs'
import { parentPort, workerData } from 'worker_threads'
import initSqlJs, { type Database, type SqlValue } from 'sql.js'
import type { DataFileOut, DataSourceSpec, DataWorkerInput, DataWorkerOutput, DataQueryResult, DataWriteResult } from './canvasData'

/**
 * Runs inside a worker thread (see `runDataWorker` in canvasData.ts), so a slow load or a
 * runaway query never blocks the main process — main terminates the worker on timeout.
 *
 * Every source is loaded into an in-memory SQLite database (sql.js, WASM): JSON/CSV files and
 * the rows main passes in become tables of one shared "app" database; each SQLite file gets
 * a database of its own, opened from a copy of its bytes. The worker never writes a file: a
 * query only ever reads that copy, and a data change ('write') runs on the copy and hands the
 * changed files' new contents back to main, which snapshots the old ones and writes them.
 */

const APP_SOURCE = 'app'
const SAMPLE_ELEMENTS = 200
const MAX_SHAPE_LINES = 60
const MAX_SHAPE_DEPTH = 6
const MAP_KEY_THRESHOLD = 30
const CELL_SAMPLE_CHARS = 60

async function main(input: DataWorkerInput): Promise<DataWorkerOutput> {
  const SQL = await initSqlJs()
  const app = new SQL.Database()
  const dbs = new Map<string, Database>([[APP_SOURCE, app]])
  const summaries: string[] = []
  const appSummaries: string[] = []
  // Each loaded file's original text (JSON/JSON Lines/CSV) — for a change's preview and to keep
  // its formatting when it's written back.
  const originals = new Map<string, string>()

  for (const spec of input.sources) {
    try {
      if (spec.kind === 'sqlite') {
        const db = new SQL.Database(await fs.readFile(spec.file))
        dbs.set(spec.name, db)
        if (input.op === 'schema') summaries.push(sqliteSummary(db, spec))
        continue
      }
      const table = quoteIdent(spec.name)
      if (spec.kind === 'json') {
        const text = spec.text ?? (await fs.readFile(spec.file!, 'utf-8'))
        originals.set(spec.name, text)
        const value = JSON.parse(text) as unknown
        app.run(`CREATE TABLE ${table} (doc TEXT)`)
        app.run(`INSERT INTO ${table} VALUES (?)`, [JSON.stringify(value)])
        if (input.op === 'schema') appSummaries.push(jsonSummary(spec, value, text.length))
      } else if (spec.kind === 'jsonl') {
        const text = await fs.readFile(spec.file!, 'utf-8')
        originals.set(spec.name, text)
        const lines = text.split(/\r?\n/).filter((l) => l.trim())
        const values = lines.map((l) => JSON.parse(l) as unknown)
        app.run(`CREATE TABLE ${table} (doc TEXT)`)
        insertRows(app, table, 1, values.map((v) => [JSON.stringify(v)]))
        if (input.op === 'schema') appSummaries.push(jsonlSummary(spec, values))
      } else {
        const { columns, rows }: { columns: string[]; rows: unknown[][] } =
          spec.kind === 'rows' ? spec : parseCsv(await fs.readFile(spec.file, 'utf-8'))
        app.run(`CREATE TABLE ${table} (${columns.map((c) => quoteIdent(c)).join(', ')})`)
        insertRows(app, table, columns.length, rows.map((r) => r.map(toSqlValue)))
        if (input.op === 'schema') appSummaries.push(tableSummary(app, spec.name, spec.label, spec.note))
      }
    } catch (err) {
      if (input.op === 'schema') summaries.push(`- ${spec.label}: could not be read (${errorText(err)}) — leave it out.`)
    }
  }

  if (input.op === 'schema') {
    if (appSummaries.length) {
      summaries.unshift(`### Source "${APP_SOURCE}" — one SQLite database holding these tables\n\n${appSummaries.join('\n\n')}`)
    }
    return { schema: summaries.join('\n\n') }
  }

  if (input.op === 'write') return runWrites(input, dbs, originals)

  const results: DataQueryResult[] = []
  for (const q of input.queries ?? []) {
    results.push(runQuery(dbs.get(q.source), q.source, q.sql, input.maxRows ?? 2000))
  }
  return { results }
}

// --------------------------------------------------------------------------- #
// Data changes
// --------------------------------------------------------------------------- #

/** The table an UPDATE / INSERT / REPLACE / DELETE writes to. */
const WRITE_RE =
  /^\s*(?:update(?:\s+or\s+\w+)?|insert(?:\s+or\s+\w+)?\s+into|replace\s+into|delete\s+from)\s+(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))/i
const MAX_PREVIEW_EXAMPLES = 6

/** Runs a change's statements, in order, on the in-memory copy — all of them or none: the
 *  first failure stops it and no file comes back. Returns what changed (the preview the
 *  person confirms) and each touched file's new contents. */
function runWrites(input: DataWorkerInput, dbs: Map<string, Database>, originals: Map<string, string>): DataWorkerOutput {
  const specs = new Map(input.sources.map((s) => [s.name, s]))
  const writeResults: DataWriteResult[] = []
  // source spec name → rows the statements reported changing in it
  const touched = new Map<string, number>()

  for (const w of input.queries ?? []) {
    const sql = w.sql.trim().replace(/;\s*$/, '')
    const fail = (error: string): DataWorkerOutput => ({ writeResults: [...writeResults, { source: w.source, sql, rowsChanged: 0, error }] })
    const db = dbs.get(w.source)
    if (!db) return fail(`There is no source "${w.source}".`)
    const m = sql.match(WRITE_RE)
    if (!m) return fail('A data change is one UPDATE, INSERT or DELETE statement.')
    if (/;\s*\S/.test(sql.replace(/'(?:[^']|'')*'/g, "''"))) return fail('Send one statement per change.')
    const table = (m[1]?.replace(/""/g, '"') ?? m[2] ?? m[3] ?? m[4]).trim()
    // Which file the statement lands in: a table of source "app", or the SQLite file itself.
    const target = w.source === APP_SOURCE ? specs.get(table) : specs.get(w.source)
    if (!target || (w.source === APP_SOURCE && target.kind === 'sqlite')) return fail(`There is no table "${table}" in source "${w.source}".`)
    if (!target.writable) return fail(`${target.label} is read-only — Copilot can't change it.`)
    try {
      db.run(sql)
      const n = db.getRowsModified()
      writeResults.push({ source: w.source, sql, rowsChanged: n })
      touched.set(target.name, (touched.get(target.name) ?? 0) + n)
    } catch (err) {
      return fail(errorText(err))
    }
  }

  const app = dbs.get(APP_SOURCE)!
  const preview: string[] = []
  const files: DataFileOut[] = []
  let changed = 0
  for (const [name, rows] of touched) {
    // The preview is for the person, so it names the file rather than the model-facing description.
    const spec = { ...specs.get(name)!, label: name === 'sidecar' ? 'Saved state (.caspian/sidecar.json)' : specs.get(name)!.label }
    try {
      if (spec.kind === 'sqlite') {
        if (rows === 0) continue
        changed += rows
        preview.push(`${spec.label}: ${rows} row${rows === 1 ? '' : 's'} changed`)
        files.push({ name, content: dbs.get(name)!.export() })
        continue
      }
      const t = quoteIdent(name)
      const original = originals.get(name) ?? ''
      if (spec.kind === 'json') {
        const docs = app.exec(`SELECT doc FROM ${t}`)[0]?.values ?? []
        if (docs.length !== 1 || typeof docs[0][0] !== 'string') throw new Error(`${spec.label} must stay exactly one JSON document (one row in "${name}").`)
        const after = JSON.parse(docs[0][0]) as unknown
        const examples: string[] = []
        const count = diffJson(JSON.parse(original) as unknown, after, '$', examples)
        if (!count) continue
        changed += count
        preview.push(`${spec.label}: ${count} value${count === 1 ? '' : 's'} changed`, ...examples.map((e) => `  ${e}`))
        files.push({ name, content: JSON.stringify(after, null, jsonIndent(original)) + (original.endsWith('\n') ? '\n' : '') })
      } else if (spec.kind === 'jsonl') {
        const docs = app.exec(`SELECT doc FROM ${t} ORDER BY rowid`)[0]?.values ?? []
        const text = docs.map(([d]) => JSON.stringify(JSON.parse(String(d)))).join('\n') + (docs.length ? '\n' : '')
        if (text === original || rows === 0) continue
        changed += rows
        preview.push(`${spec.label}: ${rows} line${rows === 1 ? '' : 's'} changed`)
        files.push({ name, content: text })
      } else if (spec.kind === 'csv') {
        const res = app.exec(`SELECT * FROM ${t} ORDER BY rowid`)[0]
        const columns = (app.exec(`PRAGMA table_info(${t})`)[0]?.values ?? []).map(([, c]) => String(c))
        const text = [columns, ...(res?.values ?? [])].map((r) => r.map(csvField).join(',')).join('\n') + '\n'
        if (rows === 0) continue
        changed += rows
        preview.push(`${spec.label}: ${rows} row${rows === 1 ? '' : 's'} changed`)
        files.push({ name, content: text })
      }
    } catch (err) {
      return { writeResults, error: errorText(err) }
    }
  }
  return { writeResults, preview, changed, files: input.dryRun ? undefined : files }
}

/** Counts the values that differ between two JSON documents, describing the first few. An
 *  array that changed length is reported as items added/removed rather than index by index
 *  (an insert would otherwise read as every later item changing). */
function diffJson(a: unknown, b: unknown, path: string, out: string[]): number {
  if (JSON.stringify(a) === JSON.stringify(b)) return 0
  const note = (line: string): void => {
    if (out.length < MAX_PREVIEW_EXAMPLES) out.push(line)
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === b.length) return a.reduce<number>((n, item, i) => n + diffJson(item, b[i], `${path}[${i}]`, out), 0)
    const remaining = new Map<string, number>()
    for (const item of a) remaining.set(JSON.stringify(item), (remaining.get(JSON.stringify(item)) ?? 0) + 1)
    let added = 0
    for (const item of b) {
      const k = JSON.stringify(item)
      const left = remaining.get(k) ?? 0
      if (left) remaining.set(k, left - 1)
      else {
        added++
        note(`${path}: added ${clip(k, 80)}`)
      }
    }
    const removed = [...remaining.values()].reduce((n, v) => n + v, 0)
    for (const [k, left] of remaining) if (left) note(`${path}: removed ${clip(k, 80)}`)
    return added + removed
  }
  if (isObject(a) && isObject(b)) {
    let n = 0
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const childPath = `${path}${/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? `.${k}` : `."${k}"`}`
      if (!(k in a)) {
        n++
        note(`${childPath}: added ${clip(JSON.stringify(b[k]), 80)}`)
      } else if (!(k in b)) {
        n++
        note(`${childPath}: removed`)
      } else n += diffJson(a[k], b[k], childPath, out)
    }
    return n
  }
  note(`${path}: ${clip(JSON.stringify(a) ?? 'null', 60)} → ${clip(JSON.stringify(b) ?? 'null', 60)}`)
  return 1
}

/** The indent a JSON file was written with (0 = compact), so a change keeps its formatting. */
function jsonIndent(text: string): number | string {
  const m = text.match(/\n( +)["\]}]/)
  return m ? Math.min(m[1].length, 8) : text.includes('\n\t') ? '\t' : 0
}

function csvField(v: SqlValue): string {
  const s = v === null ? '' : v instanceof Uint8Array ? '' : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function runQuery(db: Database | undefined, source: string, rawSql: string, maxRows: number): DataQueryResult {
  const sql = rawSql.trim().replace(/;\s*$/, '')
  const base = { source, sql, columns: [] as string[], rows: [] as SqlValue[][], totalRows: 0, truncated: false }
  if (!db) return { ...base, error: `There is no source "${source}".` }
  // Only reads: everything here is an in-memory copy, so nothing could reach disk anyway, but a
  // write or a second statement is a sign the query isn't what was meant.
  if (!/^(with|select)\b/i.test(sql)) return { ...base, error: 'Only a single SELECT (or WITH … SELECT) query is allowed.' }
  if (/;\s*\S/.test(sql.replace(/'(?:[^']|'')*'/g, "''"))) return { ...base, error: 'Send one statement per query.' }
  try {
    const stmt = db.prepare(sql)
    try {
      const columns = stmt.getColumnNames()
      const rows: SqlValue[][] = []
      let total = 0
      // Counted past the cap (up to a point) so the answer can say how many there really were.
      while (stmt.step()) {
        total++
        if (rows.length < maxRows) rows.push(stmt.get())
        else if (total >= maxRows * 50) break
      }
      return { ...base, columns, rows, totalRows: total, truncated: total > rows.length }
    } finally {
      stmt.free()
    }
  } catch (err) {
    return { ...base, error: errorText(err) }
  }
}

// --------------------------------------------------------------------------- #
// Schema summaries — the shape of the data, never the data itself
// --------------------------------------------------------------------------- #

function jsonSummary(spec: DataSourceSpec, value: unknown, bytes: number): string {
  const lines: string[] = []
  describeShape(value, '$', 0, lines)
  if (lines.length > MAX_SHAPE_LINES) lines.splice(MAX_SHAPE_LINES, lines.length, '  … (more fields not shown)')
  return (
    `Table ${quoteIdent(spec.name)}(doc TEXT) — one row: ${spec.label} (${fmtBytes(bytes)})${spec.note ? `. ${spec.note}` : ''}. ` +
    `doc is JSON shaped like:\n${lines.join('\n')}`
  )
}

function jsonlSummary(spec: DataSourceSpec, values: unknown[]): string {
  const lines: string[] = []
  describeShape(values.slice(0, SAMPLE_ELEMENTS), '$', 0, lines, values.length)
  if (lines.length > MAX_SHAPE_LINES) lines.splice(MAX_SHAPE_LINES, lines.length, '  … (more fields not shown)')
  return `Table ${quoteIdent(spec.name)}(doc TEXT) — ${values.length} rows, one per line of ${spec.label}; each doc is JSON shaped like $[*] here:\n${lines.join('\n')}`
}

/** One line per JSON path: its type, array length / map size, and a few example values. Arrays
 *  of objects merge their elements' keys (over a sample), and an object with many keys is
 *  treated as a map (`.*`) rather than listing every key. */
function describeShape(value: unknown, path: string, depth: number, out: string[], realLength?: number): void {
  if (out.length > MAX_SHAPE_LINES || depth > MAX_SHAPE_DEPTH) return
  if (Array.isArray(value)) {
    const sample = value.slice(0, SAMPLE_ELEMENTS)
    const kinds = [...new Set(sample.map(kindOf))]
    out.push(`  ${path} array, ${realLength ?? value.length} items${kinds.length ? ` of ${kinds.join(' | ')}` : ''}${examples(sample)}`)
    describeMerged(sample, `${path}[*]`, depth, out)
    return
  }
  if (isObject(value)) {
    const keys = Object.keys(value)
    if (keys.length > MAP_KEY_THRESHOLD) {
      out.push(`  ${path} object used as a map, ${keys.length} keys, e.g. ${keys.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}`)
      describeMerged(keys.slice(0, SAMPLE_ELEMENTS).map((k) => value[k]), `${path}.*`, depth, out)
      return
    }
    out.push(`  ${path} object`)
    for (const k of keys) {
      const child = value[k]
      const childPath = `${path}${/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? `.${k}` : `."${k}"`}`
      if (Array.isArray(child) || isObject(child)) {
        describeShape(child, childPath, depth + 1, out)
      } else {
        out.push(`  ${childPath} ${kindOf(child)}${examples([child])}`)
      }
    }
    return
  }
  out.push(`  ${path} ${kindOf(value)}${examples([value])}`)
}

/** Several values seen at the same path (array elements, map values), described as one. */
function describeMerged(values: unknown[], path: string, depth: number, out: string[]): void {
  const objects = values.filter(isObject)
  if (objects.length) {
    const keys = [...new Set(objects.flatMap((o) => Object.keys(o)))]
    if (keys.length > MAP_KEY_THRESHOLD) {
      describeShape(objects[0], path, depth + 1, out)
      return
    }
    for (const k of keys) {
      const childValues = objects.filter((o) => k in o).map((o) => o[k])
      const childPath = `${path}${/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? `.${k}` : `."${k}"`}`
      const optional = childValues.length < objects.length ? ` (in ${childValues.length} of ${objects.length} sampled)` : ''
      const nested = childValues.filter((v) => Array.isArray(v) || isObject(v))
      if (nested.length) {
        const arrays = nested.filter(Array.isArray) as unknown[][]
        if (arrays.length) {
          const flat = arrays.flat().slice(0, SAMPLE_ELEMENTS)
          const kinds = [...new Set(flat.map(kindOf))]
          out.push(`  ${childPath} array${kinds.length ? ` of ${kinds.join(' | ')}` : ''}${optional}${examples(flat)}`)
          describeMerged(flat, `${childPath}[*]`, depth + 1, out)
        } else {
          out.push(`  ${childPath} object${optional}`)
          describeMerged(nested, childPath, depth + 1, out)
        }
      } else {
        const kinds = [...new Set(childValues.map(kindOf))]
        out.push(`  ${childPath} ${kinds.join(' | ')}${optional}${examples(childValues)}`)
      }
      if (out.length > MAX_SHAPE_LINES) return
    }
    return
  }
  // Arrays of arrays, or of plain values: the first level is enough.
  const arrays = values.filter(Array.isArray) as unknown[][]
  if (arrays.length) describeMerged(arrays.flat().slice(0, SAMPLE_ELEMENTS), `${path}[*]`, depth + 1, out)
}

function sqliteSummary(db: Database, spec: DataSourceSpec): string {
  const objects = db.exec(
    "SELECT type, name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name"
  )[0]?.values ?? []
  const parts = objects.map(([type, name]) => (type === 'view' ? `View ${quoteIdent(String(name))}` : tableSummary(db, String(name))))
  return (
    `### Source "${spec.name}" — ${spec.label}, its own SQLite database${spec.note ? ` (${spec.note})` : ''}\n\n` +
    (parts.length ? parts.join('\n\n') : '(no tables)')
  )
}

function tableSummary(db: Database, name: string, label?: string, note?: string): string {
  const t = quoteIdent(name)
  const cols = (db.exec(`PRAGMA table_info(${t})`)[0]?.values ?? []).map(([, col, type]) => {
    const c = String(col)
    return `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(c) ? c : quoteIdent(c)}${type ? ` ${String(type)}` : ''}`
  })
  const count = Number(db.exec(`SELECT COUNT(*) FROM ${t}`)[0]?.values[0]?.[0] ?? 0)
  const sample = db.exec(`SELECT * FROM ${t} LIMIT 2`)[0]
  const sampleRows = (sample?.values ?? []).map((r) => `  e.g. ${r.map((v) => clip(v === null ? 'NULL' : String(v), CELL_SAMPLE_CHARS)).join(' | ')}`)
  return [`Table ${t}(${cols.join(', ')}) — ${count} row${count === 1 ? '' : 's'}${label ? `: ${label}` : ''}${note ? `. ${note}` : ''}`, ...sampleRows].join('\n')
}

// --------------------------------------------------------------------------- #
// Helpers
// --------------------------------------------------------------------------- #

function insertRows(db: Database, table: string, width: number, rows: SqlValue[][]): void {
  if (!rows.length) return
  const stmt = db.prepare(`INSERT INTO ${table} VALUES (${Array.from({ length: width }, () => '?').join(', ')})`)
  db.run('BEGIN')
  try {
    for (const r of rows) stmt.run(Array.from({ length: width }, (_, i) => r[i] ?? null))
    db.run('COMMIT')
  } finally {
    stmt.free()
  }
}

/** RFC 4180-ish: quoted fields, doubled quotes, newlines inside quotes. First row is the header. */
function parseCsv(text: string): { columns: string[]; rows: string[][] } {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  const header = (rows.shift() ?? []).map((h, i) => h.trim() || `column${i + 1}`)
  const seen = new Set<string>()
  const columns = header.map((h) => {
    let name = h
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${h}_${n}`
    seen.add(name.toLowerCase())
    return name
  })
  return { columns, rows: rows.filter((r) => r.some((v) => v !== '')) }
}

function toSqlValue(v: unknown): SqlValue {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  return JSON.stringify(v)
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function kindOf(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

/** Up to three distinct example values, for plain values only. */
function examples(values: unknown[]): string {
  const plain = [...new Set(values.filter((v) => v !== null && typeof v !== 'object').map((v) => JSON.stringify(v)))]
  return plain.length ? ` e.g. ${plain.slice(0, 3).map((s) => clip(s, 40)).join(', ')}` : ''
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s
}

function fmtBytes(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

main(workerData as DataWorkerInput).then(
  (out) => parentPort?.postMessage(out),
  (err) => parentPort?.postMessage({ error: errorText(err) } satisfies DataWorkerOutput)
)
