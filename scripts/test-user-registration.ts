// Module tests for "User registration": user database, pages, manifest, versions, AI reply parsing.
// Run: npm run test:users  (bundles with esbuild, then runs with Node).
import assert from 'node:assert/strict'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import {
  deleteUser,
  endSession,
  readDatabase,
  registerUser,
  sessionUser,
  setSessionListener,
  signInUser,
  startSession,
  verifyPassword
} from '../src/main/canvas/userDatabase'
import { coerceFieldValue, normalizeDatabase } from '../shared/database'
import { builtInSignInHtml, entryPage, pagesOf, sanitizePages, signInPage } from '../src/main/canvas/pages'
import { validateManifest } from '../src/main/canvas/manifest'
import { initVersions, readShownPages, resolveCandidate, setCurrentVersion, stageCandidate } from '../src/main/canvas/canvasVersions'
import { __designInternalsForTests as design } from '../src/main/canvas/designCanvas'
import { spaceCall } from '../src/main/canvas/spaces'
import type { CanvasManifest } from '../shared/types'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`PASS  ${name}`)
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}

async function main(): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-users-'))

  await test('register writes a hashed password, never the plain text, and checks required fields', async () => {
    const dir = path.join(tmp, 'a')
    await fs.mkdir(dir)
    await fs.writeFile(
      path.join(dir, 'database.json'),
      JSON.stringify({ caspian_database: 1, users: { fields: [{ id: 'company', label: 'Company', type: 'string', required: true }], records: [] } })
    )
    await assert.rejects(registerUser(dir, { email: 'ada@example.com', password: 'longenough', fields: {} }), /Company is required/)
    const user = await registerUser(dir, { email: ' Ada@Example.com ', password: 'longenough', name: 'Ada', fields: { company: 'Acme' } })
    assert.equal(user.email, 'ada@example.com')
    assert.deepEqual(user.fields, { company: 'Acme' })
    assert.ok(!('passwordHash' in user))
    const raw = await fs.readFile(path.join(dir, 'database.json'), 'utf-8')
    assert.ok(!raw.includes('longenough'), 'password stored in plain text')
    const db = await readDatabase(dir)
    assert.match(db!.users.records[0].passwordHash, /^scrypt\$16384\$8\$1\$/)
    assert.ok(await verifyPassword('longenough', db!.users.records[0].passwordHash))
    assert.ok(!(await verifyPassword('wrong-password', db!.users.records[0].passwordHash)))
  })

  await test('register rejects duplicate emails, short passwords and bad emails', async () => {
    const dir = path.join(tmp, 'a')
    await assert.rejects(registerUser(dir, { email: 'ADA@example.com', password: 'longenough', fields: { company: 'x' } }), /already exists/)
    await assert.rejects(registerUser(dir, { email: 'bob@example.com', password: 'short' }), /at least 8/)
    await assert.rejects(registerUser(dir, { email: 'not-an-email', password: 'longenough' }), /valid email/)
  })

  await test('sign in: right password works; wrong password and unknown email give the same message', async () => {
    const dir = path.join(tmp, 'a')
    assert.equal((await signInUser(dir, { email: 'ada@example.com', password: 'longenough' })).name, 'Ada')
    const e1 = await signInUser(dir, { email: 'ada@example.com', password: 'nope-nope' }).catch((e: Error) => e.message)
    const e2 = await signInUser(dir, { email: 'nobody@example.com', password: 'nope-nope' }).catch((e: Error) => e.message)
    assert.equal(e1, e2)
  })

  await test('concurrent registrations are all kept', async () => {
    const dir = path.join(tmp, 'b')
    await fs.mkdir(dir)
    await Promise.all([
      registerUser(dir, { email: 'one@example.com', password: 'password1' }),
      registerUser(dir, { email: 'two@example.com', password: 'password2' }),
      registerUser(dir, { email: 'three@example.com', password: 'password3' })
    ])
    assert.equal((await readDatabase(dir))!.users.records.length, 3)
  })

  await test('sessions: a deleted user is signed out; events say who caused them', async () => {
    const dir = path.join(tmp, 'b')
    const events: string[] = []
    setSessionListener((id, u, source) => events.push(`${id}:${u ? u.email : 'null'}:${source}`))
    const one = await signInUser(dir, { email: 'one@example.com', password: 'password1' })
    startSession('proj', one)
    assert.equal((await sessionUser('proj', dir))?.email, 'one@example.com')
    await deleteUser(dir, one.id)
    assert.equal(await sessionUser('proj', dir), null)
    startSession('proj', await signInUser(dir, { email: 'two@example.com', password: 'password2' }))
    endSession('proj')
    assert.deepEqual(events, ['proj:one@example.com:page', 'proj:two@example.com:page', 'proj:null:host'])
  })

  await test('normalizeDatabase drops bad records and fields, refuses newer formats; field values are checked', () => {
    const db = normalizeDatabase({
      users: {
        fields: [{ id: 'email', label: 'x' }, { id: 'Bad Id' }, { id: 'role', type: 'weird' }],
        records: [
          { id: 'u1', email: 'A@B.CO', passwordHash: 'scrypt$1' },
          { id: 'u2', email: 'a@b.co', passwordHash: 'x' },
          { email: 'no-id@x.y' }
        ]
      }
    })
    assert.deepEqual(db.users.fields, [{ id: 'role', label: 'role', type: 'string' }])
    assert.equal(db.users.records.length, 1)
    assert.equal(db.users.records[0].email, 'a@b.co')
    assert.throws(() => normalizeDatabase({ caspian_database: 2 }), /format 2/)
    assert.deepEqual(coerceFieldValue({ id: 'n', label: 'N', type: 'number' }, '42'), { value: 42 })
    assert.ok('error' in coerceFieldValue({ id: 'd', label: 'D', type: 'date' }, 'tomorrow'))
  })

  await test('sanitizePages: adds the renderer page, one sign-in page, never requiresAuth on it, no bad files', () => {
    const pages = sanitizePages(
      [
        { id: 'Account', title: 'My account', file: 'account.html', requiresAuth: true },
        { id: 'login', title: 'Sign in', file: 'login.html', signIn: true, requiresAuth: true },
        { id: 'login2', title: 'Other sign in', file: 'login2.html', signIn: true },
        { id: 'evil', file: '../secret.html' },
        { id: 'account', file: 'dupe.html' }
      ],
      'renderer.html',
      'Shop'
    )
    assert.deepEqual(pages, [
      { id: 'home', title: 'Shop', file: 'renderer.html' },
      { id: 'account', title: 'My account', file: 'account.html', requiresAuth: true },
      { id: 'login', title: 'Sign in', file: 'login.html', signIn: true },
      { id: 'login2', title: 'Other sign in', file: 'login2.html' }
    ])
    assert.equal(sanitizePages([{ id: 'home', file: 'renderer.html' }], 'renderer.html', 'x'), undefined)
  })

  await test('validateManifest accepts the users capability and pages', () => {
    const m = validateManifest(
      {
        id: 'shop',
        name: 'Shop',
        version: '1',
        author: 'me',
        apiVersion: '1',
        renderer: 'renderer.html',
        schema: {},
        capabilities: ['users', 'canvas-sidecar'],
        pages: [{ id: 'members', title: 'Members', file: 'members.html', requiresAuth: true }]
      },
      '.'
    )
    assert.deepEqual(m.capabilities, ['users', 'canvas-sidecar'])
    assert.equal(pagesOf(m).length, 2)
    assert.equal(entryPage(m).id, 'home')
    assert.equal(signInPage(m), undefined)
  })

  await test('built-in sign-in page escapes the project name and includes custom fields', () => {
    const html = builtInSignInHtml({ projectName: '<script>x</script>', next: 'members', fields: [{ id: 'company', label: 'Company', type: 'string', required: true }] })
    assert.ok(!html.includes('<script>x</script>'))
    assert.ok(html.includes('data-field="company"'))
    assert.ok(html.includes('"members"'))
  })

  await test('versions keep every page through stage, accept and switching versions', async () => {
    const dir = path.join(tmp, 'v')
    const m1: CanvasManifest = { id: 'v', name: 'V', version: '1', author: 'a', apiVersion: '1', renderer: 'renderer.html', schema: {}, capabilities: [] }
    await initVersions(dir, m1, '<p>v1</p>')
    const m2: CanvasManifest = {
      ...m1,
      pages: [
        { id: 'home', title: 'V', file: 'renderer.html' },
        { id: 'members', title: 'M', file: 'members.html', requiresAuth: true }
      ]
    }
    await stageCandidate(dir, 1, 'add members', m2, '<p>v2</p>', { 'members.html': '<p>members</p>' })
    assert.equal(await fs.readFile(path.join(dir, 'dist', 'members.html'), 'utf-8'), '<p>members</p>')
    await resolveCandidate(dir, true)
    assert.deepEqual(await readShownPages(dir, m2), { 'members.html': '<p>members</p>' })
    await setCurrentVersion(dir, 1)
    await assert.rejects(fs.access(path.join(dir, 'dist', 'members.html')))
    await setCurrentVersion(dir, 2)
    assert.equal(await fs.readFile(path.join(dir, 'dist', 'members.html'), 'utf-8'), '<p>members</p>')
  })

  await test('AI reply: pages and user fields are split out; a page with no file is dropped; patches keep pages', () => {
    const reply = [
      '===CANVAS_JSON===',
      JSON.stringify({
        capabilities: ['users'],
        pages: [
          { id: 'home', title: 'Home', file: 'renderer.html' },
          { id: 'members', title: 'Members', file: 'members.html', requiresAuth: true },
          { id: 'ghost', title: 'Ghost', file: 'ghost.html' }
        ]
      }),
      '===RENDERER_HTML===',
      '<html><script>var CH="caspian-bridge"</script></html>',
      '===PAGE:members.html===',
      '<html>members</html>',
      '===USER_FIELDS===',
      '[{"id":"company","label":"Company","type":"string"}]',
      '===END==='
    ].join('\n')
    const r = design.parseReply(reply)
    assert.deepEqual(r.pages, { 'members.html': '<html>members</html>' })
    assert.deepEqual(r.userFields, [{ id: 'company', label: 'Company', type: 'string' }])
    assert.ok(!r.rendererHtml.includes('members'), 'the page section leaked into renderer.html')
    const m = validateManifest(
      { id: 'x', name: 'X', version: '1', author: 'a', apiVersion: '1', renderer: 'renderer.html', schema: {}, capabilities: ['users'], pages: r.canvasJson.pages },
      '.'
    )
    const settled = design.settlePages(m, r.pages)
    assert.deepEqual(settled.manifest.pages!.map((p) => p.id), ['home', 'members'])
    const revise = design.parseReviseReply('===CANVAS_JSON===\n{}\n===PATCH_JSON===\n[{"find":"members","replace":"members!"}]\n===END===', '<html>members</html>')
    assert.equal(revise.rendererHtml, '<html>members!</html>')
    assert.deepEqual(revise.pages, {})
  })

  await test('spaces: each audience sees only its part (same rules as the server)', async () => {
    const dir = path.join(tmp, 'spaces')
    await fs.mkdir(dir)
    const tre = await registerUser(dir, { email: 'tre@example.com', password: 'password1' })
    const ada = await registerUser(dir, { email: 'ada@example.com', password: 'password2' })
    const bob = await registerUser(dir, { email: 'bob@example.com', password: 'password3' })
    const { space } = (await spaceCall(dir, tre, 'create', { name: 'Birch Lane Road Association' })) as { space: { id: string; slug: string; role: string } }
    assert.equal(space.role, 'admin')
    assert.equal(space.slug, 'birch-lane-road-association')
    await spaceCall(dir, tre, 'write', { id: space.id, data: { rows: 'private' }, public: { tagline: 't' }, members: { votes: 1 }, byEmail: { 'ADA@example.com': { balance: 12 } } })

    const asAda = (await spaceCall(dir, ada, 'read', { id: space.id })) as { data: unknown; members: unknown; own: unknown; space: { role: string } }
    assert.deepEqual([asAda.space.role, asAda.data, asAda.members, asAda.own], ['member', null, { votes: 1 }, { balance: 12 }])
    await assert.rejects(spaceCall(dir, bob, 'read', { id: space.id }), /not part of it/)
    await assert.rejects(spaceCall(dir, ada, 'write', { id: space.id, data: {} }), /admins/)
    await assert.rejects(spaceCall(dir, null, 'list', {}), /Sign in/)
    assert.deepEqual(await spaceCall(dir, null, 'public', { slug: space.slug }), {
      space: { id: space.id, slug: space.slug, name: 'Birch Lane Road Association' },
      public: { tagline: 't' }
    })

    await spaceCall(dir, tre, 'addAdmin', { id: space.id, email: 'Bob@Example.com' })
    assert.equal(((await spaceCall(dir, bob, 'read', { id: space.id })) as { space: { role: string } }).space.role, 'admin')
    await spaceCall(dir, bob, 'removeAdmin', { id: space.id, email: 'tre@example.com' })
    await assert.rejects(spaceCall(dir, bob, 'removeAdmin', { id: space.id, email: 'bob@example.com' }), /at least one admin/)
    await assert.rejects(spaceCall(dir, bob, 'write', { id: space.id, data: 'x'.repeat(2_100_000) }), /too much data/)
    const again = (await spaceCall(dir, bob, 'create', { name: 'Birch Lane Road Association' })) as { space: { slug: string } }
    assert.equal(again.space.slug, 'birch-lane-road-association-2')
  })

  await test('Django pbkdf2 password hashes (synced by earlier versions) still verify', async () => {
    const django = 'pbkdf2_sha256$1000$abcdefghijklmnop$Ja730/3PvAVIEeMB2cAvpe/sLE4qsHOhJF2cTv/kqps='
    assert.equal(await verifyPassword('correct horse', django), true)
    assert.equal(await verifyPassword('wrong horse', django), false)
    assert.equal(await verifyPassword('correct horse', 'pbkdf2_sha256$abc$salt$x'), false)
  })

  await test('Copilot asks for User registration only on a change that needs it', () => {
    const change = design.parseAskReply('===INTENT===\nchange\n===REPLY===\nAdd sign-up and a members page.\n===USER_REGISTRATION===\nneeded')
    assert.equal(change.reply, 'Add sign-up and a members page.')
    assert.equal(change.needsUserRegistration, true)
    const question = design.parseAskReply('===INTENT===\nquestion\n===REPLY===\nIt does X.\n===USER_REGISTRATION===\nneeded')
    assert.equal(question.needsUserRegistration, undefined)
  })

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
  await fs.rm(tmp, { recursive: true, force: true })
}

void main()
