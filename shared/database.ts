/**
 * `database.json` — a canvas's optional local user database. It sits in the canvas's own
 * folder next to canvas.json (never inside dist/, so it is never served to a page) and is
 * only needed by a project with "User registration" on whose pages register or sign in users.
 * Dependency-free: shared by the main process (which reads and writes it) and the host UI
 * (the Database panel). Its JSON Schema is part of the docs.
 *
 *   {
 *     "caspian_database": 1,
 *     "users": {
 *       "fields": [ { "id": "company", "label": "Company", "type": "string", "required": false } ],
 *       "records": [
 *         { "id": "usr_…", "email": "a@b.com", "name": "Ada", "passwordHash": "scrypt$…",
 *           "createdAt": "2026-09-24T12:00:00.000Z", "fields": { "company": "Acme" } }
 *       ]
 *     }
 *   }
 *
 * A canvas author may ship a database.json with just `users.fields` (the extra things a
 * sign-up form asks for) and no records; Caspian fills `records` as people register.
 */

export const DATABASE_FORMAT = 1
export const DATABASE_FILE = 'database.json'

export const USER_FIELD_TYPES = ['string', 'number', 'boolean', 'email', 'phone', 'url', 'date'] as const
export type UserFieldType = (typeof USER_FIELD_TYPES)[number]
export type UserFieldValue = string | number | boolean | null

/** One custom thing a sign-up form asks for, beyond email / password / name. */
export interface UserFieldDef {
  /** snake_case or kebab-case id; the key in each record's `fields`. */
  id: string
  label: string
  type: UserFieldType
  required?: boolean
}

export interface UserRecord {
  id: string
  /** Stored lower-cased; unique. */
  email: string
  name: string
  /** `scrypt$<N>$<r>$<p>$<salt base64>$<hash base64>` (made here) or a Django
   *  `pbkdf2_sha256$…` hash (made on the live site and synced down) — never a plain password. */
  passwordHash: string
  createdAt: string
  /** Bumped on every change; two-way sync with the live site compares it. */
  updatedAt: string
  /** Confirmed with an emailed code on the live site. Accounts made in Caspian start
   *  unconfirmed there, so a synced-up test account can't read anyone's records. */
  emailVerified: boolean
  fields: Record<string, UserFieldValue>
}

export interface DatabaseFile {
  caspian_database: typeof DATABASE_FORMAT
  users: {
    fields: UserFieldDef[]
    records: UserRecord[]
  }
}

/** Reserved ids a custom field can't take (they're already on every user). */
const RESERVED_FIELD_IDS = new Set(['id', 'email', 'name', 'password', 'passwordhash', 'createdat'])
const FIELD_ID = /^[a-z][a-z0-9_-]{0,39}$/

export function emptyDatabase(fields: UserFieldDef[] = []): DatabaseFile {
  return { caspian_database: DATABASE_FORMAT, users: { fields, records: [] } }
}

/** Keeps the good field definitions; anything malformed is dropped rather than failing. */
export function normalizeFieldDefs(raw: unknown): UserFieldDef[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: UserFieldDef[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    if (!FIELD_ID.test(id) || RESERVED_FIELD_IDS.has(id.toLowerCase()) || seen.has(id)) continue
    seen.add(id)
    const type = (USER_FIELD_TYPES as readonly string[]).includes(r.type as string) ? (r.type as UserFieldType) : 'string'
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 80) : id
    out.push({ id, label, type, ...(r.required === true ? { required: true } : {}) })
    if (out.length >= 30) break
  }
  return out
}

function normalizeValue(v: unknown): UserFieldValue {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v as UserFieldValue
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

/** Parses whatever is on disk into a well-formed DatabaseFile. Records missing an id,
 *  an email or a password hash are dropped (they could never sign in). Throws only for
 *  a file written by a newer format, so it's never overwritten by an older Caspian. */
export function normalizeDatabase(raw: unknown): DatabaseFile {
  const root = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const version = typeof root.caspian_database === 'number' ? root.caspian_database : DATABASE_FORMAT
  if (version > DATABASE_FORMAT) {
    throw new Error(`database.json uses format ${version}, which this version of Caspian can't read. Update Caspian.`)
  }
  const users = root.users && typeof root.users === 'object' ? (root.users as Record<string, unknown>) : {}
  const fields = normalizeFieldDefs(users.fields)
  const records: UserRecord[] = []
  const emails = new Set<string>()
  for (const item of Array.isArray(users.records) ? users.records : []) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id : ''
    const email = typeof r.email === 'string' ? r.email.trim().toLowerCase() : ''
    const passwordHash = typeof r.passwordHash === 'string' ? r.passwordHash : ''
    if (!id || !email || !passwordHash || emails.has(email)) continue
    emails.add(email)
    const values: Record<string, UserFieldValue> = {}
    const rawFields = r.fields && typeof r.fields === 'object' ? (r.fields as Record<string, unknown>) : {}
    for (const [k, v] of Object.entries(rawFields)) values[k] = normalizeValue(v)
    const createdAt = typeof r.createdAt === 'string' ? r.createdAt : new Date(0).toISOString()
    records.push({
      id,
      email,
      name: typeof r.name === 'string' ? r.name : '',
      passwordHash,
      createdAt,
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : createdAt,
      emailVerified: r.emailVerified === true,
      fields: values
    })
  }
  return { caspian_database: DATABASE_FORMAT, users: { fields, records } }
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const MIN_PASSWORD_LENGTH = 8

/** Checks a custom field value against its definition; returns the value to store or an error. */
export function coerceFieldValue(def: UserFieldDef, raw: unknown): { value: UserFieldValue } | { error: string } {
  const empty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
  if (empty) return def.required ? { error: `${def.label} is required.` } : { value: null }
  switch (def.type) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
      return Number.isFinite(n) ? { value: n } : { error: `${def.label} must be a number.` }
    }
    case 'boolean':
      if (typeof raw === 'boolean') return { value: raw }
      if (raw === 'true' || raw === 'on' || raw === 'yes') return { value: true }
      if (raw === 'false' || raw === 'off' || raw === 'no') return { value: false }
      return { error: `${def.label} must be yes or no.` }
    case 'email': {
      const s = String(raw).trim()
      return EMAIL_RE.test(s) ? { value: s } : { error: `${def.label} must be an email address.` }
    }
    case 'url': {
      const s = String(raw).trim()
      return /^https?:\/\/\S+$/i.test(s) ? { value: s } : { error: `${def.label} must be a web address (https://…).` }
    }
    case 'date': {
      const s = String(raw).trim()
      return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? { value: s } : { error: `${def.label} must be a date (YYYY-MM-DD).` }
    }
    default:
      return { value: String(raw).trim().slice(0, 500) }
  }
}
