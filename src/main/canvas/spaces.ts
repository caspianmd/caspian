import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { EMAIL_RE } from '../../../shared/database'
import type { PublicUser, SpaceRole, SpaceSummary, SpaceWriteParams } from '../../../shared/types'
import { readDatabase } from './userDatabase'

/**
 * Spaces inside Caspian: groups a project's users create and run themselves (for Road
 * Ledger, one road association each), kept in `spaces.json` next to canvas.json. The same
 * space.* bridge calls run on the server for a published site
 * (on the Caspian server); the rules here must match it:
 *
 *   data     admins only        public   anyone, by slug
 *   members  admins and members byEmail  each person only their own entry
 *
 * Admins are a list of emails (so one added by email is an admin as soon as they sign in
 * with it); anyone whose email is a byEmail key is a member. Inside Caspian every account
 * counts as email-confirmed, and nobody is emailed.
 */

export const SPACES_FILE = 'spaces.json'
const MAX_SPACE_BYTES = 2_000_000
const MAX_SPACES_PER_USER = 10
const MAX_NAME = 80

interface StoredSpace {
  id: string
  slug: string
  name: string
  admins: string[]
  data: unknown
  public: unknown
  members: unknown
  byEmail: Record<string, unknown>
  createdBy: string
  createdAt: string
  /** Bumped on every change; two-way sync with the live site compares it. */
  updatedAt: string
}

export interface SpacesFile {
  caspian_spaces: 1
  spaces: StoredSpace[]
}

export class SpaceError extends Error {}

function spacesPath(dir: string): string {
  return path.join(dir, SPACES_FILE)
}

export type { StoredSpace }

export async function readSpaces(dir: string): Promise<SpacesFile> {
  try {
    const raw = JSON.parse(await fs.readFile(spacesPath(dir), 'utf-8')) as Partial<SpacesFile>
    const spaces = (Array.isArray(raw.spaces) ? raw.spaces : []).map((s) => ({ ...s, updatedAt: s.updatedAt ?? s.createdAt }))
    return { caspian_spaces: 1, spaces }
  } catch {
    return { caspian_spaces: 1, spaces: [] }
  }
}

export async function writeSpaces(dir: string, file: SpacesFile): Promise<void> {
  const target = spacesPath(dir)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(file, null, 2) + '\n', 'utf-8')
  await fs.rename(tmp, target)
}

/** One write at a time per spaces.json. */
const locks = new Map<string, Promise<unknown>>()
export function withSpacesLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  return withLock(dir, fn)
}

/** The project owner removing a space from the Database tab (not a space admin action). */
export async function deleteSpaceAsOwner(dir: string, id: string): Promise<void> {
  await withLock(dir, async () => {
    const file = await readSpaces(dir)
    const next = file.spaces.filter((s) => s.id !== id)
    if (next.length === file.spaces.length) return
    await writeSpaces(dir, { ...file, spaces: next })
  })
}

function withLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(dir)
  const next = (locks.get(key) ?? Promise.resolve()).then(fn, fn)
  locks.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

function roleFor(space: StoredSpace, email: string): SpaceRole | null {
  if (space.admins.includes(email)) return 'admin'
  if (email in space.byEmail) return 'member'
  return null
}

function summary(space: StoredSpace, role: SpaceRole): SpaceSummary {
  return { id: space.id, slug: space.slug, name: space.name, role, createdAt: space.createdAt }
}

function slugify(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'space'
  )
}

function cleanEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!EMAIL_RE.test(email)) throw new SpaceError('Enter a valid email address.')
  return email
}

function cleanByEmail(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SpaceError('byEmail must be an object keyed by email.')
  const out: Record<string, unknown> = {}
  for (const [key, record] of Object.entries(value as Record<string, unknown>)) {
    const email = key.trim().toLowerCase()
    if (EMAIL_RE.test(email)) out[email] = record
  }
  return out
}

function find(file: SpacesFile, id: unknown, email: string, needAdmin = false): { space: StoredSpace; role: SpaceRole } {
  const space = file.spaces.find((s) => s.id === id)
  const role = space ? roleFor(space, email) : null
  if (!space || !role) throw new SpaceError('No such space, or you’re not part of it.')
  if (needAdmin && role !== 'admin') throw new SpaceError('Only this space’s admins can do that.')
  return { space, role }
}

/** Runs one space.* bridge call for the signed-in `user` (or null) of the project in `dir`. */
export async function spaceCall(dir: string, user: PublicUser | null, action: string, params: unknown): Promise<unknown> {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>

  if (action === 'public') {
    const file = await readSpaces(dir)
    const space = file.spaces.find((s) => s.slug === p.slug)
    if (!space) throw new SpaceError('No such space.')
    return { space: { id: space.id, slug: space.slug, name: space.name }, public: space.public ?? null }
  }

  if (!user) throw new SpaceError('Sign in first.')
  const email = user.email.toLowerCase()

  if (action === 'list' || action === 'read' || action === 'admins') {
    const file = await readSpaces(dir)
    if (action === 'list') {
      return {
        spaces: file.spaces.flatMap((s) => {
          const role = roleFor(s, email)
          return role ? [summary(s, role)] : []
        })
      }
    }
    const { space, role } = find(file, p.id, email, action === 'admins')
    if (action === 'read') {
      return {
        space: summary(space, role),
        data: role === 'admin' ? (space.data ?? null) : null,
        public: space.public ?? null,
        members: space.members ?? null,
        own: space.byEmail[email] ?? null
      }
    }
    const db = await readDatabase(dir).catch(() => null)
    const registered = new Set(db?.users.records.map((r) => r.email) ?? [])
    return { admins: space.admins.map((e) => ({ email: e, joined: registered.has(e), you: e === email })) }
  }

  return withLock(dir, async () => {
    const file = await readSpaces(dir)

    if (action === 'create') {
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, MAX_NAME) : ''
      if (!name) throw new SpaceError('Give it a name.')
      if (file.spaces.filter((s) => s.createdBy === user.id).length >= MAX_SPACES_PER_USER) {
        throw new SpaceError(`You can create up to ${MAX_SPACES_PER_USER} spaces.`)
      }
      const base = slugify(name)
      let slug = base
      for (let n = 2; file.spaces.some((s) => s.slug === slug); n++) slug = `${base}-${n}`
      const space: StoredSpace = {
        id: `spc_${randomBytes(9).toString('base64url')}`,
        slug,
        name,
        admins: [email],
        data: null,
        public: null,
        members: null,
        byEmail: {},
        createdBy: user.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
      file.spaces.push(space)
      await writeSpaces(dir, file)
      return { space: summary(space, 'admin') }
    }

    const { space } = find(file, p.id, email, true)

    if (action === 'write') {
      const w = p as unknown as SpaceWriteParams
      if ('name' in w) {
        const name = typeof w.name === 'string' ? w.name.trim().slice(0, MAX_NAME) : ''
        if (!name) throw new SpaceError('Give it a name.')
        space.name = name
      }
      if ('data' in w) space.data = w.data
      if ('public' in w) space.public = w.public
      if ('members' in w) space.members = w.members
      if ('byEmail' in w) space.byEmail = cleanByEmail(w.byEmail)
      const size = JSON.stringify([space.data, space.public, space.members, space.byEmail]).length
      if (size > MAX_SPACE_BYTES) {
        throw new SpaceError(`That’s too much data for one space (${Math.round(size / 1000)} KB; the limit is ${MAX_SPACE_BYTES / 1000} KB).`)
      }
    } else if (action === 'addAdmin') {
      const added = cleanEmail(p.email)
      if (!space.admins.includes(added)) space.admins.push(added)
    } else if (action === 'removeAdmin') {
      const removed = cleanEmail(p.email)
      const remaining = space.admins.filter((e) => e !== removed)
      if (!remaining.length) throw new SpaceError('A space needs at least one admin.')
      space.admins = remaining
    } else if (action === 'delete') {
      file.spaces = file.spaces.filter((s) => s.id !== space.id)
    } else {
      throw new SpaceError('Unknown space action.')
    }
    space.updatedAt = new Date().toISOString()
    await writeSpaces(dir, file)
    return { ok: true }
  })
}
