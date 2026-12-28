import { readJsonFileSync } from './jsonFile.js'
import { mkdirSync, renameSync, statSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import type { AddedProModel, ModelAccess, ModelToolId } from './modelAccessTypes.js'

/**
 * Which AI tools and models Caspian may use — the desktop app's "AI models" drawer writes it,
 * and both the app and this CLI read it before listing or picking a tool or model. Kept in
 * `~/.caspian/models.json` (or `$CASPIAN_HOME`), next to the CLI's own config, so one choice
 * covers both. Only what's turned OFF is stored: anything new (a tool installed later, a model
 * added in an update) is on until someone turns it off.
 *
 * Tools are named by their ids: "claude-code", "codex", "gemini", "cursor", "devin", "grok",
 * "caspian-pro" for OpenRouter's text models (the ids predate the key), "caspian-image" / "caspian-video" for its image and
 * video models, and "open-source". Models added from OpenRouter's catalog are kept here too.
 */

export type { AddedProModel, ModelAccess, ModelToolId } from './modelAccessTypes.js'

const EMPTY: ModelAccess = { disabledTools: [], disabledModels: {} }

/** Read on every call (cheaply: re-parsed only when the file changes), so a choice made in the
 *  app reaches a CLI session that's already running. */
export const modelAccessPath = (): string =>
  path.join(process.env.CASPIAN_HOME ?? path.join(os.homedir(), '.caspian'), 'models.json')

let cache: { file: string; mtimeMs: number; value: ModelAccess } | null = null

function sanitize(raw: unknown): ModelAccess {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const disabledTools = Array.isArray(r.disabledTools) ? r.disabledTools.filter((t): t is ModelToolId => typeof t === 'string') : []
  const disabledModels: ModelAccess['disabledModels'] = {}
  if (r.disabledModels && typeof r.disabledModels === 'object') {
    for (const [tool, list] of Object.entries(r.disabledModels as Record<string, unknown>)) {
      if (Array.isArray(list)) disabledModels[tool as ModelToolId] = list.filter((m): m is string => typeof m === 'string')
    }
  }
  const addedModels = Array.isArray(r.addedModels) ? r.addedModels.map(addedModel).filter((m): m is AddedProModel => !!m) : []
  return { disabledTools, disabledModels, ...(addedModels.length ? { addedModels } : {}) }
}

const MODEL_ID = /^[A-Za-z0-9~][A-Za-z0-9._~-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)

function addedModel(raw: unknown): AddedProModel | null {
  const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!m || typeof m.id !== 'string' || !MODEL_ID.test(m.id) || (m.kind !== 'text' && m.kind !== 'image' && m.kind !== 'video')) return null
  const out: AddedProModel = { id: m.id, label: typeof m.label === 'string' && m.label.trim() ? m.label.trim().slice(0, 120) : m.id, kind: m.kind }
  if (m.acceptsImages === true) out.acceptsImages = true
  const inputPerM = num(m.inputPerM)
  const outputPerM = num(m.outputPerM)
  const usdPerSecond = num(m.usdPerSecond)
  if (inputPerM !== undefined) out.inputPerM = inputPerM
  if (outputPerM !== undefined) out.outputPerM = outputPerM
  if (usdPerSecond !== undefined) out.usdPerSecond = usdPerSecond
  if (Array.isArray(m.durations)) {
    const d = m.durations.filter((x): x is number => typeof x === 'number' && x > 0 && x <= 60)
    if (d.length) out.durations = d
  }
  return out
}

/** The tool an OpenRouter model of this kind belongs to. */
export const proToolFor = (kind: AddedProModel['kind']): ModelToolId => (kind === 'image' ? 'caspian-image' : kind === 'video' ? 'caspian-video' : 'caspian-pro')

/** Adds a model from OpenRouter's catalog (on), or turns it back on if it's already there. */
export function addProModel(model: AddedProModel, access: ModelAccess = readModelAccess()): ModelAccess {
  const tool = proToolFor(model.kind)
  return writeModelAccess({
    ...access,
    disabledTools: access.disabledTools.filter((t) => t !== tool),
    disabledModels: { ...access.disabledModels, [tool]: (access.disabledModels[tool] ?? []).filter((id) => id !== model.id) },
    addedModels: [...(access.addedModels ?? []).filter((m) => m.id !== model.id), model]
  })
}

/** Takes an added model off the list. */
export function removeProModel(id: string, access: ModelAccess = readModelAccess()): ModelAccess {
  return writeModelAccess({ ...access, addedModels: (access.addedModels ?? []).filter((m) => m.id !== id) })
}

export function readModelAccess(): ModelAccess {
  const file = modelAccessPath()
  let mtimeMs: number
  try {
    mtimeMs = statSync(file).mtimeMs
  } catch {
    cache = null
    return EMPTY
  }
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.value
  let value = EMPTY
  const raw = readJsonFileSync(file)
  // Unreadable: treat as "nothing turned off".
  if (raw) value = sanitize(raw)
  cache = { file, mtimeMs, value }
  return value
}

export function writeModelAccess(access: ModelAccess): ModelAccess {
  // A save that only changes switches (no addedModels key at all) keeps the added models;
  // removing the last one sends an empty list.
  const value = sanitize('addedModels' in access ? access : { ...access, addedModels: readModelAccess().addedModels })
  // Drop empty lists so the file stays readable by hand.
  for (const [tool, list] of Object.entries(value.disabledModels)) if (!list?.length) delete value.disabledModels[tool as ModelToolId]
  if (!value.addedModels?.length) delete value.addedModels
  const file = modelAccessPath()
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf-8')
  renameSync(tmp, file)
  cache = null
  return value
}

/** The tool is on (it may still have single models turned off). */
export function toolEnabled(tool: ModelToolId, access: ModelAccess = readModelAccess()): boolean {
  return !access.disabledTools.includes(tool)
}

/** The tool is on and this model of it isn't turned off. */
export function modelEnabled(tool: ModelToolId, model: string, access: ModelAccess = readModelAccess()): boolean {
  return toolEnabled(tool, access) && !(access.disabledModels[tool] ?? []).includes(model)
}

/** `models` minus the ones turned off (all of them when the tool is off). */
export function enabledModels<T extends string | { id: string }>(tool: ModelToolId, models: readonly T[], access: ModelAccess = readModelAccess()): T[] {
  return models.filter((m) => modelEnabled(tool, typeof m === 'string' ? m : m.id, access))
}

/** Said when a turned-off tool or model is asked for by name. */
export const TURNED_OFF_HINT = 'Turn it back on in the Caspian app: AI models, in the right sidebar.'
