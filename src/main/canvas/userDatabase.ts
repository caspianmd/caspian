import { pbkdf2 as pbkdf2Cb, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import {
  DATABASE_FILE,
  EMAIL_RE,
  MIN_PASSWORD_LENGTH,
  coerceFieldValue,
  emptyDatabase,
  normalizeDatabase,
  type DatabaseFile,
  type UserFieldValue,
  type UserRecord
} from '../../../shared/database'
import type { AuthRegisterParams, AuthSignInParams, PublicUser } from '../../../shared/types'

/**
 * A canvas's local user database (database.json, next to its canvas.json) and the
 * sign-in sessions that go with it. Everything here takes the canvas's own folder
 * (`CanvasManager.sourceDirFor`) — whether users are allowed at all (User registration,
 * the "users" capability, a writable folder) is checked by the caller.
 *
 * Sessions live in memory only, one signed-in user per project: this is the person
 * trying their own project out in Caspian, and a restart signs them out. A published
 * site keeps its own users and sessions on the server.
 */

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))))
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p })
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`
}

function pbkdf2(password: string, salt: string, iterations: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => pbkdf2Cb(password, salt, iterations, keylen, 'sha256', (err, key) => (err ? reject(err) : resolve(key))))
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  // Accounts created on the live site and synced down keep Django's hash.
  if (stored.startsWith('pbkdf2_sha256$')) {
    const [, iter, salt, hash] = stored.split('$')
    const iterations = Number(iter)
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000 || !salt || !hash) return false
    const expected = Buffer.from(hash, 'base64')
    const actual = await pbkdf2(password, salt, iterations, expected.length)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [N, r, p] = parts.slice(1, 4).map(Number)
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 1 << 20) return false
  const salt = Buffer.from(parts[4], 'base64')
  const expected = Buffer.from(parts[5], 'base64')
  const actual = await scrypt(password, salt, expected.length, { N, r, p, maxmem: 256 * 1024 * 1024 })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

// ---------------------------------------------------------------------------
// database.json on disk
// ---------------------------------------------------------------------------

export function databasePath(canvasDir: string): string {
  return path.join(canvasDir, DATABASE_FILE)
}

/** The parsed database, or null when the canvas has no database.json yet. */
export async function readDatabase(canvasDir: string): Promise<DatabaseFile | null> {
  let raw: string
  try {
    raw = await fs.readFile(databasePath(canvasDir), 'utf-8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('database.json is not valid JSON. Fix or remove it to use users in this project.')
  }
  return normalizeDatabase(parsed)
}

export async function writeDatabase(canvasDir: string, db: DatabaseFile): Promise<void> {
  const target = databasePath(canvasDir)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(db, null, 2) + '\n', 'utf-8')
  await fs.rename(tmp, target)
}

/** Serialises writes per database so two quick registrations can't lose one another. */
const locks = new Map<string, Promise<unknown>>()
export function withDatabaseLock<T>(canvasDir: string, fn: () => Promise<T>): Promise<T> {
  return withLock(canvasDir, fn)
}

function withLock<T>(canvasDir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(canvasDir)
  const prev = locks.get(key) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  locks.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

export function toPublicUser(r: UserRecord): PublicUser {
  // No email step inside Caspian: a local account is as confirmed as it gets.
  return { id: r.id, email: r.email, name: r.name, createdAt: r.createdAt, emailVerified: true, fields: { ...r.fields } }
}

// ---------------------------------------------------------------------------
// Register / sign in
// ---------------------------------------------------------------------------

export class AuthError extends Error {}

const GENERIC_SIGN_IN_ERROR = 'That email and password don’t match an account.'

export async function registerUser(canvasDir: string, params: AuthRegisterParams): Promise<PublicUser> {
  const email = typeof params.email === 'string' ? params.email.trim().toLowerCase() : ''
  const password = typeof params.password === 'string' ? params.password : ''
  const name = typeof params.name === 'string' ? params.name.trim().slice(0, 120) : ''
  if (!EMAIL_RE.test(email)) throw new AuthError('Enter a valid email address.')
  if (password.length < MIN_PASSWORD_LENGTH) throw new AuthError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`)
  if (password.length > 1024) throw new AuthError('That password is too long.')

  return withLock(canvasDir, async () => {
    const db = (await readDatabase(canvasDir)) ?? emptyDatabase()
    if (db.users.records.some((r) => r.email === email)) throw new AuthError('An account with that email already exists. Sign in instead.')

    const given = params.fields && typeof params.fields === 'object' ? params.fields : {}
    const fields: Record<string, UserFieldValue> = {}
    for (const def of db.users.fields) {
      const res = coerceFieldValue(def, (given as Record<string, unknown>)[def.id])
      if ('error' in res) throw new AuthError(res.error)
      fields[def.id] = res.value
    }

    const now = new Date().toISOString()
    const record: UserRecord = {
      id: `usr_${randomBytes(9).toString('base64url')}`,
      email,
      name,
      passwordHash: await hashPassword(password),
      createdAt: now,
      updatedAt: now,
      emailVerified: false,
      fields
    }
    db.users.records.push(record)
    await writeDatabase(canvasDir, db)
    return toPublicUser(record)
  })
}

export async function signInUser(canvasDir: string, params: AuthSignInParams): Promise<PublicUser> {
  const email = typeof params.email === 'string' ? params.email.trim().toLowerCase() : ''
  const password = typeof params.password === 'string' ? params.password : ''
  const db = await readDatabase(canvasDir)
  const record = db?.users.records.find((r) => r.email === email)
  if (!record) {
    // Same cost as a real check, so response time doesn't reveal which emails exist.
    await hashPassword(password || 'x')
    throw new AuthError(GENERIC_SIGN_IN_ERROR)
  }
  if (!(await verifyPassword(password, record.passwordHash))) throw new AuthError(GENERIC_SIGN_IN_ERROR)
  return toPublicUser(record)
}

export async function findUser(canvasDir: string, userId: string): Promise<PublicUser | null> {
  const db = await readDatabase(canvasDir)
  const record = db?.users.records.find((r) => r.id === userId)
  return record ? toPublicUser(record) : null
}

export async function deleteUser(canvasDir: string, userId: string): Promise<void> {
  await withLock(canvasDir, async () => {
    const db = await readDatabase(canvasDir)
    if (!db) return
    const next = db.users.records.filter((r) => r.id !== userId)
    if (next.length === db.users.records.length) return
    db.users.records = next
    await writeDatabase(canvasDir, db)
  })
}

// ---------------------------------------------------------------------------
// Sessions (in memory, one per project)
// ---------------------------------------------------------------------------

const sessions = new Map<string, string>()
export type SessionSource = 'page' | 'host'
let onSessionChange: ((canvasId: string, user: PublicUser | null, source: SessionSource) => void) | null = null

/** Called by register.ts to forward session changes to the host UI (and on to the page). */
export function setSessionListener(fn: (canvasId: string, user: PublicUser | null, source: SessionSource) => void): void {
  onSessionChange = fn
}

export function sessionUserId(canvasId: string): string | null {
  return sessions.get(canvasId) ?? null
}

/** The signed-in user, re-read from database.json (so a deleted user is signed out). */
export async function sessionUser(canvasId: string, canvasDir: string): Promise<PublicUser | null> {
  const id = sessions.get(canvasId)
  if (!id) return null
  const user = await findUser(canvasDir, id)
  if (!user) sessions.delete(canvasId)
  return user
}

export function startSession(canvasId: string, user: PublicUser, source: SessionSource = 'page'): void {
  sessions.set(canvasId, user.id)
  onSessionChange?.(canvasId, user, source)
}

export function endSession(canvasId: string, source: SessionSource = 'host'): void {
  if (!sessions.has(canvasId)) return
  sessions.delete(canvasId)
  onSessionChange?.(canvasId, null, source)
}

/** Ends the session if it belongs to `userId` (the user was deleted). */
export function endSessionsFor(canvasId: string, userId: string): void {
  if (sessions.get(canvasId) === userId) endSession(canvasId)
}

export function renameSession(oldId: string, newId: string): void {
  const s = sessions.get(oldId)
  if (!s) return
  sessions.delete(oldId)
  sessions.set(newId, s)
}
