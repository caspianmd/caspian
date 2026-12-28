import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFile, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { caspianHome, listProjects, openProject, projectDir, projectKey, projectRoot, readProjectInfo } from '../src/store/paths.js'
import { MAX_RESULT_CHARS, parseEvent, providerOf, truncateResult } from '../src/store/events.js'
import { readTranscript, Transcript } from '../src/store/transcript.js'
import { adapterFor } from '../src/store/adapters.js'
import { SessionStore } from '../src/store/session.js'
import { recentActivity, switchReason } from '../src/copilot.js'
import { parse, stringify } from '../src/store/frontmatter.js'
import { deleteMemory, listMemories, memoryDir, readMemory, syncIndex, writeMemory } from '../src/store/memory.js'
import { latestHandoff, parseHandoffReply, writeHandoff } from '../src/store/handoff.js'
import { buildInjection } from '../src/store/inject.js'
import { handoffLines, loadSession, memoryLines, sessionsLines, usageReportLines } from '../src/commands.js'
import { migrateProject } from '../src/store/migrate.js'
import { transcriptPath } from '../src/store/transcript.js'
import { findSessionRecord, indexPath, listSessionRecords, recordFromEvents, upsertSessionRecord, type SessionRecord } from '../src/store/sessionIndex.js'

/** A fresh store home for one test — never the real ~/.caspian. */
async function tempHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), 'caspian-store-'))
  assert.notEqual(path.resolve(home), path.resolve(homedir(), '.caspian'))
  return home
}

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf-8' })
  assert.equal(r.status, 0, r.stderr)
}

test('the suite runs against a temp store, never the real ~/.caspian', () => {
  assert.ok(process.env.CASPIAN_TEST_HOME, 'run through `npm test` (scripts/run-tests.mjs)')
  assert.equal(caspianHome(), process.env.CASPIAN_TEST_HOME)
  assert.notEqual(path.resolve(caspianHome()), path.resolve(homedir(), '.caspian'))
})

test('project resolution: a git repo maps every subfolder to its root; elsewhere the folder itself', async () => {
  // Spelled the way git spells it: a Windows temp folder can be handed out as a short 8.3 name.
  const base = realpathSync.native(await mkdtemp(path.join(tmpdir(), 'caspian-proj-')))
  const repo = path.join(base, 'repo')
  await mkdir(path.join(repo, 'src', 'deep'), { recursive: true })
  git(repo, 'init', '-q')
  const sub = projectRoot(path.join(repo, 'src', 'deep'))
  assert.equal(projectKey(sub), projectKey(repo))
  assert.equal(projectKey(projectRoot(repo)), projectKey(repo))
  const plain = path.join(base, 'plain', 'nested')
  await mkdir(plain, { recursive: true })
  assert.equal(projectKey(projectRoot(plain)), projectKey(plain))
  assert.notEqual(projectKey(projectRoot(plain)), projectKey(path.join(base, 'plain')))
})

test('project keys: readable, stable, and distinct where separators alone would collide', () => {
  const key = projectKey(path.resolve('/work/my-app'))
  assert.match(key, /work-my-app-[0-9a-f]{6}$/)
  assert.equal(projectKey(path.resolve('/work/my-app')), key)
  assert.notEqual(projectKey(path.resolve('/work/my/app')), key)
  if (process.platform === 'win32') assert.equal(projectKey('C:\\Work\\App'), projectKey('c:\\work\\app'))
  assert.ok(projectKey(path.resolve('/' + 'x'.repeat(300))).length < 100)
})

test('openProject creates the folder and project.json once, and lists it', async () => {
  const home = await tempHome()
  const root = path.resolve('/some/project')
  const first = await openProject(root, home)
  assert.equal(first.dir, projectDir(root, home))
  const info = JSON.parse(await readFile(path.join(first.dir, 'project.json'), 'utf-8'))
  assert.equal(info.root, root)
  const again = await openProject(root, home)
  assert.equal(again.info.createdAt, first.info.createdAt)
  assert.deepEqual((await listProjects(home)).map((p) => p.info.root), [root])
})

const runner = { tool: 'claude-code' as const, provider: 'anthropic', model: 'claude-opus-5-5', toolVersion: '2.1.294' }

test('transcript: append-only JSONL, every event stamped with tool, provider, model, version, turn', async () => {
  const dir = (await openProject(path.resolve('/t/transcript'), await tempHome())).dir
  const t = new Transcript(dir, 'sess-1', runner)
  t.append({ type: 'session_start', cwd: '/t', root: '/t', caspianVersion: '0.3.3' })
  t.turn = 1
  t.append({ type: 'user', text: 'fix it' })
  t.append({ type: 'aux_call', purpose: 'triage', ok: true }, { model: 'claude-haiku-4-5-20251001' })
  await t.flush()
  const events = await readTranscript(t.file)
  assert.deepEqual(events.map((e) => [e.seq, e.type, e.turn, e.model]), [
    [1, 'session_start', 0, 'claude-opus-5-5'],
    [2, 'user', 1, 'claude-opus-5-5'],
    [3, 'aux_call', 1, 'claude-haiku-4-5-20251001']
  ])
  for (const e of events) assert.deepEqual([e.v, e.sessionId, e.tool, e.provider, e.toolVersion], [1, 'sess-1', 'claude-code', 'anthropic', '2.1.294'])
  // A torn last line (crash mid-write) is skipped, the rest still reads.
  await appendFile(t.file, '{"v":1,"type":"assis')
  assert.equal((await readTranscript(t.file)).length, 3)
  // Resuming continues the numbering.
  const again = new Transcript(dir, 'sess-1', runner, { seq: 3, turn: 1 })
  assert.equal(again.append({ type: 'session_end' }).seq, 4)
  assert.equal(parseEvent('{"v":2,"type":"user","seq":1,"tool":"x"}'), null)
})

test('events: tool results cut to 4 KB with the original size kept; providers from the model name', () => {
  assert.deepEqual(truncateResult('short'), { output: 'short' })
  const long = truncateResult('x'.repeat(10_000))
  assert.equal(long.truncatedFrom, 10_000)
  assert.ok(long.output.startsWith('x'.repeat(MAX_RESULT_CHARS)) && long.output.length < MAX_RESULT_CHARS + 50)
  assert.equal(providerOf('codex', 'gpt-6-astra'), 'openai')
  assert.equal(providerOf('devin', 'opus'), 'anthropic')
  assert.equal(providerOf('cursor', 'auto'), 'cursor')
  assert.equal(providerOf('gemini', null), 'google')
  assert.equal(providerOf('grok', 'grok-4.7'), 'xai')
})

test('sessions index: rebuilt from events; newest record wins; compacts; found by id prefix', async () => {
  const dir = (await openProject(path.resolve('/t/index'), await tempHome())).dir
  const t = new Transcript(dir, 'aaaa1111', runner)
  t.turn = 1
  t.append({ type: 'user', text: '  fix   the login   test ' })
  t.append({ type: 'run_end', mode: 'edit', ok: true, durationMs: 1, files: [] })
  t.turn = 2
  t.append({ type: 'run_end', mode: 'ask', ok: true, durationMs: 1, files: [] }, { tool: 'codex', provider: 'openai', model: 'gpt-6-astra' })
  t.append({ type: 'run_end', mode: 'ask', ok: true, durationMs: 1, files: [] }, { tool: 'grok', provider: 'xai', model: null })
  await t.flush()
  const rec = recordFromEvents(await readTranscript(t.file), '/t/index')!
  assert.equal(rec.title, 'fix the login test')
  assert.deepEqual(rec.tools, ['claude-code', 'codex', 'grok'])
  assert.deepEqual(rec.models, ['claude-opus-5-5', 'gpt-6-astra'])
  assert.deepEqual(rec.turnsByModel, { 'claude-code/claude-opus-5-5': 1, 'codex/gpt-6-astra': 1, 'grok/default': 1 })
  assert.equal(rec.turns, 3)

  const base: SessionRecord = { ...rec, id: 'bbbb2222', title: 'other', end: '2026-01-01T00:00:00Z' }
  await upsertSessionRecord(dir, base)
  for (let i = 0; i < 30; i++) await upsertSessionRecord(dir, { ...rec, turns: i, end: `2026-02-01T00:00:${String(i).padStart(2, '0')}Z` })
  const list = await listSessionRecords(dir)
  assert.deepEqual(list.map((r) => [r.id, r.turns]), [['aaaa1111', 29], ['bbbb2222', 3]])
  const lines = (await readFile(indexPath(dir), 'utf-8')).trim().split('\n').length
  assert.ok(lines <= 2 * 2 + 10 + 1, `compacted (${lines} lines)`)
  assert.equal((await findSessionRecord(dir, 'aaaa'))!.id, 'aaaa1111')
  await upsertSessionRecord(dir, { ...base, id: 'aaaa9999' })
  await assert.rejects(findSessionRecord(dir, 'aaaa'), /matches 2 sessions/)
  assert.equal(await findSessionRecord(dir, 'zzzz'), null)
})

test('claude adapter: text, tool calls and results (cut to 4 KB), exact model; reply not doubled', () => {
  const a = adapterFor('claude-code')
  const lines = [
    { type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's' },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Look' } } },
    { type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Looking at the test.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'a.ts' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'x'.repeat(5000) }] }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'boom', is_error: true }] } },
    { type: 'result', result: 'Looking at the test.', usage: {} }
  ]
  const events = lines.flatMap((l) => a.feed(JSON.stringify(l)))
  assert.deepEqual(events.map((e) => e.type), ['assistant', 'tool_call', 'tool_result', 'tool_result'])
  assert.deepEqual(events[1], { type: 'tool_call', callId: 'tu1', name: 'Read', input: { file_path: 'a.ts' } })
  const big = events[2] as { truncatedFrom?: number; isError: boolean }
  assert.deepEqual([big.truncatedFrom, big.isError], [5000, false])
  assert.equal((events[3] as { isError: boolean }).isError, true)
  assert.equal(a.model, 'claude-opus-5-5')
  assert.deepEqual(a.finish('Looking at the test.'), [])
  assert.deepEqual(a.feed('not json'), [])
})

test('codex adapter: commands, file changes, MCP and messages from item events', () => {
  const a = adapterFor('codex')
  const lines = [
    { type: 'thread.started', thread_id: 't' },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'npm test', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test', aggregated_output: '1 failing', exit_code: 1, status: 'failed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'src/a.ts', kind: 'update' }], status: 'completed' } },
    { type: 'item.completed', item: { id: 'i3', type: 'mcp_tool_call', server: 'docs', tool: 'search', arguments: { q: 'x' }, result: { content: [{ type: 'text', text: 'hit' }] }, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i4', type: 'reasoning', text: 'thinking…' } },
    { type: 'item.completed', item: { id: 'i5', type: 'agent_message', text: 'Fixed the test.' } },
    { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3 } }
  ]
  const events = lines.flatMap((l) => a.feed(JSON.stringify(l)))
  assert.deepEqual(
    events.map((e) => (e.type === 'tool_call' ? `call ${e.name}` : e.type === 'tool_result' ? `result ${e.callId}${e.isError ? ' error' : ''}` : e.type)),
    ['call shell', 'result i1 error', 'call apply_patch', 'result i2', 'call mcp:docs/search', 'result i3', 'assistant']
  )
  assert.deepEqual(events[0], { type: 'tool_call', callId: 'i1', name: 'shell', input: { command: 'npm test' } })
  assert.equal((events[3] as { output: string }).output, 'update src/a.ts')
  assert.equal((events[5] as { output: string }).output, 'hit')
  assert.deepEqual(a.finish('Fixed the test.'), [])
  assert.equal(a.model, undefined)
})

test('plain adapter: just the final reply, for tools that give nothing else', () => {
  for (const tool of ['gemini', 'cursor', 'devin', 'grok'] as const) {
    const a = adapterFor(tool)
    assert.deepEqual(a.feed('{"anything":1}'), [])
    assert.deepEqual(a.finish('Done.'), [{ type: 'assistant', text: 'Done.' }])
    assert.deepEqual(a.finish('  '), [])
  }
})

test('session store: model_switch only on a real change, with who chose it; exact model; index kept', async () => {
  const home = await tempHome()
  const cwd = await mkdtemp(path.join(tmpdir(), 'caspian-sess-'))
  const store = await SessionStore.open({ cwd, sessionId: 'sess-switch', tool: 'claude-code', caspianVersion: '0.3.3', home })
  const run = async (tool: 'claude-code' | 'codex' | 'gemini', model: string | undefined, reason: 'user' | 'auto', detail: string, lines: object[] = [], reported?: string): Promise<void> => {
    store.beginTurn(`request on ${tool}`)
    await store.route(tool, model, reason, detail)
    store.startRun(tool)
    for (const l of lines) store.feed(JSON.stringify(l))
    await store.endRun({ mode: 'ask', ok: true, durationMs: 5, files: [], finalText: 'done', reportedModel: reported })
  }
  await run('claude-code', 'claude-haiku-4-5-20251001', 'auto', 'routing: cheapest', [
    { type: 'system', subtype: 'init', model: 'claude-haiku-4-5-20251001' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }
  ])
  await run('claude-code', 'claude-haiku-4-5-20251001', 'auto', 'routing: cheapest') // same: no switch
  await run('codex', 'gpt-6-astra', 'user', '/codex')
  await run('gemini', 'flash', 'auto', 'routing: cheapest', [], 'gemini-3.8-flash')
  store.aux({ agent: 'claude-code', model: 'claude-haiku-4-5-20251001', purpose: 'triage', usage: { inputTokens: 10, outputTokens: 2 }, ok: true })
  await store.close()

  const events = await readTranscript(store.transcript.file)
  const switches = events.filter((e) => e.type === 'model_switch')
  assert.deepEqual(
    switches.map((e) => (e.type === 'model_switch' ? [e.from.tool, e.from.model, e.to.tool, e.to.model, e.reason, e.detail] : [])),
    [
      ['claude-code', 'claude-haiku-4-5-20251001', 'codex', 'gpt-6-astra', 'user', '/codex'],
      ['codex', 'gpt-6-astra', 'gemini', 'flash', 'auto', 'routing: cheapest']
    ]
  )
  // Claude's reply came through the stream, so the final text isn't logged twice.
  assert.equal(events.filter((e) => e.turn === 1 && e.type === 'assistant').length, 1)
  // The run_end carries the model the tool reported: Gemini's alias resolved.
  const ends = events.filter((e) => e.type === 'run_end')
  assert.deepEqual(ends.map((e) => [e.tool, e.model, e.provider]), [
    ['claude-code', 'claude-haiku-4-5-20251001', 'anthropic'],
    ['claude-code', 'claude-haiku-4-5-20251001', 'anthropic'],
    ['codex', 'gpt-6-astra', 'openai'],
    ['gemini', 'gemini-3.8-flash', 'google']
  ])
  const aux = events.find((e) => e.type === 'aux_call')!
  assert.deepEqual([aux.tool, aux.model, aux.type === 'aux_call' && aux.purpose], ['claude-code', 'claude-haiku-4-5-20251001', 'triage'])
  assert.deepEqual([events[0].type, events[events.length - 1].type], ['session_start', 'session_end'])
  for (const e of events) assert.ok('toolVersion' in e && 'provider' in e && 'model' in e)

  const rec = (await listSessionRecords(store.projectDir))[0]
  assert.equal(rec.id, 'sess-switch')
  assert.deepEqual(rec.turnsByModel, { 'claude-code/claude-haiku-4-5-20251001': 2, 'codex/gpt-6-astra': 1, 'gemini/gemini-3.8-flash': 1 })

  // Opened again with the same id: continues the file, and a switch is measured from its last run.
  const again = await SessionStore.open({ cwd, sessionId: 'sess-switch', tool: 'claude-code', caspianVersion: '0.3.3', home })
  again.beginTurn('one more')
  await again.route('claude-code', 'claude-opus-5-5', 'user', '/model')
  await again.close()
  const all = await readTranscript(again.transcript.file)
  assert.deepEqual(all.map((e) => e.seq), all.map((_, i) => i + 1))
  const last = all.filter((e) => e.type === 'model_switch').pop()!
  assert.ok(last.type === 'model_switch' && last.from.tool === 'gemini' && last.to.model === 'claude-opus-5-5' && last.turn === 5)
})

test('switchReason: the user\'s picks first, else routing', () => {
  const routing = { forcedModel: undefined, pinnedAgent: false, autopilot: 'on' as const }
  const r = (o: Partial<Parameters<typeof switchReason>[0]>) => switchReason({ routing, pickedOther: false, routeReason: 'cheapest on your subscriptions', ...o })
  assert.deepEqual(r({ target: { agent: 'grok' } }), { reason: 'user', detail: '/grok' })
  assert.deepEqual(r({ target: { agent: 'claude-code', model: 'claude-fable-5-1' } }), { reason: 'user', detail: '/claude-fable-5-1' })
  assert.deepEqual(r({ pickedOther: true }), { reason: 'user', detail: 'pre-flight pick' })
  assert.deepEqual(r({ routing: { ...routing, forcedModel: 'x' } }), { reason: 'user', detail: '/model' })
  assert.deepEqual(r({ routing: { ...routing, pinnedAgent: true } }), { reason: 'user', detail: '/use' })
  assert.deepEqual(r({ routing: { ...routing, autopilot: 'off' } }), { reason: 'user', detail: 'autopilot off' })
  assert.deepEqual(r({}), { reason: 'auto', detail: 'routing: cheapest on your subscriptions' })
})

test('frontmatter: round-trips awkward values; tolerates hand edits and no frontmatter', () => {
  const meta = { title: 'Decisions', description: 'a: b # not a comment', model: 'claude-haiku-4-5-20251001', session: null, n: '123', empty: '' }
  const text = stringify(meta, '- one\n- two')
  assert.deepEqual(parse(text), { meta, body: '- one\n- two' })
  assert.match(text, /^description: "a: b # not a comment"$/m)
  assert.match(text, /^n: "123"$/m)
  assert.deepEqual(parse("---\r\ntitle: 'It''s'\r\nmodel: ~\r\n---\r\nbody"), { meta: { title: "It's", model: null }, body: 'body' })
  assert.deepEqual(parse('just text'), { meta: {}, body: 'just text' })
})

test('memory: one file per memory with who wrote it; MEMORY.md always matches the folder', async () => {
  const { dir } = await openProject(path.resolve('/t/memory'), await tempHome())
  const by = { author: 'model' as const, model: 'claude-haiku-4-5-20251001', tool: 'claude-code', session: 's1' }
  const first = await writeMemory(dir, { name: 'decisions', title: 'Decisions', description: 'Choices', type: 'decision', body: '- Use JSONL', ...by })
  await writeMemory(dir, { title: 'Notes', description: 'Mine', type: 'note', author: 'user', model: null, tool: null, session: null, body: 'Never touch the db' })
  const again = await writeMemory(dir, { name: 'decisions', title: 'Decisions', description: 'Choices', type: 'decision', body: '- Use JSONL\n- Key by git root', ...by, model: 'gpt-6-luna' })
  assert.equal(again.created, first.created)
  assert.equal((await readMemory(dir, 'decisions'))!.model, 'gpt-6-luna')

  const index = (): Promise<string> => readFile(path.join(memoryDir(dir), 'MEMORY.md'), 'utf-8')
  const lines = (await index()).split('\n').filter((l) => l.startsWith('- '))
  assert.deepEqual(lines, [
    '- [Notes](notes.md) — Mine _(note, yours)_',
    '- [Decisions](decisions.md) — Choices _(decision, by gpt-6-luna via claude-code)_'
  ])
  // Deleting removes its line.
  assert.equal(await deleteMemory(dir, 'notes'), true)
  assert.equal(await deleteMemory(dir, 'notes'), false)
  assert.ok(!(await index()).includes('notes.md'))
  // A file dropped in by hand (no frontmatter) is a memory too, and a sync puts it in the index.
  await writeFile(path.join(memoryDir(dir), 'Deploy Steps.md'), '# Deploy\nRun make ship')
  assert.match(await syncIndex(dir), /\[Deploy Steps\]\(Deploy Steps\.md\) — Deploy _\(reference, yours\)_/)
  assert.equal(await syncIndex(dir), await index())
})

test('recentActivity: requests with what they changed and on which model, oldest first', async () => {
  const dir = (await openProject(path.resolve('/t/recent'), await tempHome())).dir
  const t = new Transcript(dir, 's', runner)
  t.turn = 1
  const events = [
    t.append({ type: 'user', text: 'add  a test' }),
    t.append({ type: 'run_end', mode: 'edit', ok: true, durationMs: 1, files: ['a.test.ts'] }),
    { ...t.append({ type: 'user', text: 'why?' }), turn: 2 },
    { ...t.append({ type: 'run_end', mode: 'ask', ok: true, durationMs: 1, files: [] }, { tool: 'codex', model: null }), turn: 2 }
  ]
  const lines = recentActivity(events)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /· changed · add a test \[a\.test\.ts\] \(claude-code\/claude-opus-5-5\)$/)
  assert.match(lines[1], /· asked · why\? \(codex\/default\)$/)
})

test('handoff: goals and files from the transcript, decisions and open tasks from the model, which is recorded', async () => {
  const home = await tempHome()
  const cwd = await mkdtemp(path.join(tmpdir(), 'caspian-handoff-'))
  const store = await SessionStore.open({ cwd, sessionId: 'sess-h', tool: 'claude-code', caspianVersion: '0.3.3', home })
  store.beginTurn('add login rate limiting')
  await store.route('claude-code', 'claude-sonnet-5-5', 'auto', 'routing')
  store.startRun('claude-code')
  await store.endRun({ mode: 'edit', ok: true, durationMs: 1, files: ['src/auth.ts', 'test/auth.test.ts'], finalText: 'Added a limiter; tests pending.' })
  assert.equal(store.runsSinceHandoff(), 1)

  let seen = ''
  const file = await store.makeHandoff(async (system, prompt) => {
    seen = prompt
    assert.match(system, /===OPEN TASKS===/)
    return { text: '===DECISIONS===\n- Limit per IP, 5/min\n===OPEN TASKS===\n- Write the tests\n', model: 'claude-haiku-4-5-20251001', tool: 'claude-code' }
  })
  assert.match(seen, /### Request\nadd login rate limiting/)
  assert.match(seen, /Files changed: src\/auth\.ts, test\/auth\.test\.ts/)
  assert.equal(store.runsSinceHandoff(), 0)
  const h = (await latestHandoff(store.projectDir))!
  assert.deepEqual([h.file, h.n, h.model, h.tool], [file, 1, 'claude-haiku-4-5-20251001', 'claude-code'])
  assert.match(h.body, /## Goals\n- add login rate limiting/)
  assert.match(h.body, /## Decisions\n- Limit per IP, 5\/min/)
  assert.match(h.body, /## Files touched\n- src\/auth\.ts\n- test\/auth\.test\.ts/)
  assert.match(h.body, /## Open tasks\n- Write the tests/)

  // The model fails: still a handoff, with the facts, and no model claimed.
  const second = await store.makeHandoff(async () => {
    throw new Error('offline')
  })
  const h2 = (await latestHandoff(store.projectDir))!
  assert.deepEqual([h2.file, h2.n, h2.model], [second, 2, null])
  assert.match(h2.body, /## Decisions\n- \(not summarized\)/)
  await store.close()
  assert.equal((await listSessionRecords(store.projectDir))[0].lastHandoff, second)
  assert.deepEqual(parseHandoffReply('nothing useful'), null)
  assert.deepEqual(parseHandoffReply('===DECISIONS===\n- none\n===OPEN TASKS===\n* a\n• b'), { decisions: [], openTasks: ['a', 'b'] })
})

test('injection: MEMORY.md, notes, then the latest handoff, then other memories — within the budget', async () => {
  const { dir } = await openProject(path.resolve('/t/inject'), await tempHome())
  assert.deepEqual(await buildInjection(dir), { text: '', tokens: 0, memories: 0, handoff: null, trimmed: false })
  const user = { author: 'user' as const, model: null, tool: null, session: null }
  await writeMemory(dir, { name: 'notes', title: 'Notes', description: 'Mine', type: 'note', body: 'NEVER touch prod', ...user })
  await writeMemory(dir, { name: 'decisions', title: 'Decisions', description: 'Choices', type: 'decision', body: 'D'.repeat(3000), author: 'model', model: 'gpt-6-luna', tool: 'codex', session: 's' })
  await writeHandoff(dir, { session: 'old', n: 1, created: '2026-10-01T10:00:00.000Z', model: 'claude-haiku-4-5-20251001', tool: 'claude-code', upToSeq: 9, goals: ['ship it'], decisions: [], files: ['a.ts'], openTasks: ['test it'] })

  const full = await buildInjection(dir, 4000)
  const order = ['Memory index (MEMORY.md)', "Notes — the developer's notes", 'Last handoff (2026-10-01 10:00, summarized by claude-haiku-4-5-20251001)', 'Decisions (by gpt-6-luna)']
  const at = order.map((t) => full.text.indexOf(t))
  assert.ok(at.every((i, k) => i > 0 && (k === 0 || i > at[k - 1])), `in priority order: ${at}`)
  assert.deepEqual([full.memories, full.handoff, full.trimmed], [2, path.join('handoffs', 'old-1.md'), false])
  assert.ok(full.tokens <= 4000)

  // A tight budget keeps the index, notes and handoff, and trims the rest.
  const tight = await buildInjection(dir, 300)
  assert.ok(tight.trimmed && tight.tokens <= 300)
  assert.match(tight.text, /NEVER touch prod/)
  assert.match(tight.text, /ship it/)
  assert.match(tight.text, /D+\n… \[trimmed\]/) // the 3,000-character decisions, cut short
  assert.ok(!tight.text.includes('D'.repeat(1000)))
  // So tight even the handoff can't fit: it's said not to be in.
  const tiny = await buildInjection(dir, 100)
  assert.equal(tiny.handoff, null)
  assert.ok(tiny.trimmed && tiny.tokens <= 100)
  assert.match(tiny.text, /Memory index/)
  assert.match(tiny.text, /NEVER touch prod/)
  assert.ok(!tiny.text.includes('ship it'))
})

test('injection is logged at the first run and after each switch, not every run; a new session gets the last handoff', async () => {
  const home = await tempHome()
  const cwd = await mkdtemp(path.join(tmpdir(), 'caspian-inj-'))
  const store = await SessionStore.open({ cwd, sessionId: 'sess-i', tool: 'claude-code', caspianVersion: '0.3.3', home })
  const inj = { text: 'x', tokens: 1, memories: 0, handoff: null, trimmed: false }
  const turn = async (tool: 'claude-code' | 'codex', model: string): Promise<void> => {
    store.beginTurn('r')
    await store.route(tool, model, 'auto', 'routing')
    store.noteInjection(inj)
    store.startRun(tool)
    await store.endRun({ mode: 'ask', ok: true, durationMs: 1, files: ['f.ts'], finalText: 'ok' })
  }
  await turn('claude-code', 'm1')
  await turn('claude-code', 'm1')
  await turn('codex', 'gpt-6-astra')
  assert.equal(store.events.filter((e) => e.type === 'context_injected').length, 2)
  assert.ok(store.willSwitch('claude-code', 'm1') && !store.willSwitch('codex', 'gpt-6-astra'))
  await store.makeHandoff()
  await store.close()
  // The next session in the project starts with that handoff in its context.
  const next = await buildInjection(store.projectDir)
  assert.match(next.text, /Last handoff/)
  assert.match(next.text, /- f\.ts/)
  assert.equal(next.handoff, (await latestHandoff(store.projectDir))!.file)
})

/** A project with two sessions, a memory and a handoff — built through the real store. */
async function seededProject(): Promise<{ home: string; repo: string; sub: string; ids: string[] }> {
  const home = await tempHome()
  const repo = await mkdtemp(path.join(tmpdir(), 'caspian-cmd-'))
  const sub = path.join(repo, 'packages', 'web')
  await mkdir(sub, { recursive: true })
  git(repo, 'init', '-q')
  const ids = ['1111aaaa-0000-4000-8000-000000000001', '2222bbbb-0000-4000-8000-000000000002']
  const runs: [string, 'claude-code' | 'codex', string, string[]][][] = [
    [['add rate limiting', 'claude-code', 'claude-sonnet-5-5', ['src/auth.ts']], ['why 5 per minute?', 'claude-code', 'claude-sonnet-5-5', []]],
    [['write the auth tests', 'codex', 'gpt-6-astra', ['test/auth.test.ts']]]
  ]
  for (const [i, id] of ids.entries()) {
    const store = await SessionStore.open({ cwd: repo, sessionId: id, tool: 'claude-code', caspianVersion: '0.3.3', home })
    for (const [text, tool, model, files] of runs[i]) {
      store.beginTurn(text)
      await store.route(tool, model, 'auto', 'routing')
      store.startRun(tool)
      store.aux({ agent: tool, model: 'cheap-model', purpose: 'triage', usage: { inputTokens: 100, outputTokens: 10 }, ok: true })
      await store.endRun({ mode: 'edit', ok: true, durationMs: 1, files, usage: { inputTokens: 1000, outputTokens: 50 }, finalText: `did: ${text}` })
    }
    await store.makeHandoff()
    await store.close()
    if (i === 0) {
      await writeMemory(store.projectDir, { name: 'notes', title: 'Notes', description: 'House rules', type: 'note', author: 'user', model: null, tool: null, session: null, body: 'Use pnpm.' })
      await writeMemory(store.projectDir, { name: 'decisions', title: 'Decisions', description: 'Choices', type: 'decision', author: 'model', model: 'claude-haiku-4-5-20251001', tool: 'claude-code', session: id, body: '- 5/min per IP' })
    }
  }
  return { home, repo, sub, ids }
}

const plainLines = (lines: string[]): string => lines.join('\n').replace(/\x1b\[[0-9;]*m/g, '')

test('commands: sessions, resume, memory, handoff and usage — from a subfolder of the project', async () => {
  const { home, sub, ids } = await seededProject()
  const w = { cwd: sub, home }
  const sessions = plainLines(await sessionsLines(w))
  assert.match(sessions, /2222bbbb .*write the auth tests .*· GPT-6 Astra/)
  assert.match(sessions, /1111aaaa .*add rate limiting .*· Sonnet 5\.5 ×2/)
  assert.ok(sessions.indexOf('2222bbbb') < sessions.indexOf('1111aaaa'), 'newest first')

  const loaded = (await loadSession(w, '1111'))!
  assert.deepEqual(loaded.turns.map((t) => [t.request, t.answer, t.agent, t.model, t.files]), [
    ['add rate limiting', 'did: add rate limiting', 'claude-code', 'claude-sonnet-5-5', ['src/auth.ts']],
    ['why 5 per minute?', 'did: why 5 per minute?', 'claude-code', 'claude-sonnet-5-5', []]
  ])
  assert.equal((await loadSession(w))!.record.id, ids[1])
  assert.equal(await loadSession(w, 'ffff'), null)

  const list = plainLines(await memoryLines(w, []))
  assert.match(list, /notes +House rules +· note · yours/)
  assert.match(list, /decisions +Choices +· decision · claude-haiku-4-5-20251001 via claude-code/)
  assert.match(plainLines(await memoryLines(w, ['show', 'decisions'])), /Decisions — decision, written by claude-haiku-4-5-20251001 via claude-code[\s\S]*- 5\/min per IP/)
  assert.match(plainLines(await memoryLines(w, ['delete', 'notes'])), /Deleted memory "notes"; MEMORY.md updated/)
  assert.match(plainLines(await memoryLines(w, ['show', 'notes'])), /No memory "notes"/)
  assert.match(plainLines(await memoryLines(w, ['frob'])), /caspian memory \[list/)

  assert.match(plainLines(await handoffLines(w)), /Handoff — session 2222bbbb #1, .*from the transcript only[\s\S]*## Goals\n- write the auth tests[\s\S]*- test\/auth\.test\.ts/)
  assert.match(plainLines(await handoffLines(w, '1111')), /session 1111aaaa #1[\s\S]*- src\/auth\.ts/)

  const usage = plainLines(await usageReportLines(w))
  assert.match(usage, /Claude +claude-sonnet-5-5 +2 +0 +2K \/ 100 +1 /)
  assert.match(usage, /Codex +gpt-6-astra +1 +0 +1K \/ 50 +1 /)
  assert.match(usage, /Codex +cheap-model +0 +1 +100 \/ 10 +1 /)
  assert.match(usage, /Claude +cheap-model +0 +2 +200 \/ 20 +1 /)
  const one = plainLines(await usageReportLines(w, { session: '2222' }))
  assert.match(one, /Session 2222bbbb — write the auth tests/)
  assert.ok(!one.includes('sonnet'))
  assert.match(plainLines(await usageReportLines(w, { all: true })), /All projects \(1\)/)
})

test('CLI: the real `caspian` binary, run from a subfolder, against a temp store', async () => {
  const { home, sub } = await seededProject()
  const cli = path.resolve('dist', 'src', 'cli.js')
  const run = (...args: string[]): string => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: sub, encoding: 'utf-8', env: { ...process.env, CASPIAN_HOME: home, NO_COLOR: '1' } })
    assert.equal(r.status, 0, `caspian ${args.join(' ')}: ${r.stderr}`)
    return r.stdout
  }
  assert.match(run('sessions'), /2222bbbb[\s\S]*1111aaaa/)
  assert.match(run('memory'), /decisions/)
  assert.match(run('memory', 'show', 'notes'), /Use pnpm\./)
  assert.match(run('handoff'), /## Open tasks/)
  assert.match(run('handoff', '1111'), /src\/auth\.ts/)
  assert.match(run('usage'), /gpt-6-astra/)
  assert.match(run('usage', '--session', '1111'), /claude-sonnet-5-5/)
  assert.match(run('usage', '--all'), /All projects/)
  assert.match(run('memory', 'delete', 'notes'), /Deleted/)
  assert.ok(!(await readFile(path.join(memoryDir((await listProjects(home))[0].dir), 'MEMORY.md'), 'utf-8')).includes('notes.md'))
  // A store elsewhere was never touched.
  assert.equal(caspianHome(), process.env.CASPIAN_TEST_HOME)
})

const CONTEXT_MD = `---
caspian_context: 1
---

# Caspian context

## Decisions

- Store sessions as JSONL

## Current state

- Index done, adapters next

## Change log

- 2026-10-01 10:00 · changed · add index [a.ts] (Claude Code)

## Notes

Use pnpm, never npm.
`

test('migration: old context.md → memories, old sessions → transcripts + index; once; old files untouched', async () => {
  const home = await tempHome()
  const repo = await mkdtemp(path.join(tmpdir(), 'caspian-mig-'))
  await mkdir(path.join(repo, 'app', '.caspian'), { recursive: true })
  await mkdir(path.join(repo, '.caspian'), { recursive: true })
  git(repo, 'init', '-q')
  await writeFile(path.join(repo, '.caspian', 'context.md'), CONTEXT_MD)
  const legacy = path.join(home, 'sessions')
  await mkdir(legacy, { recursive: true })
  const turn = (request: string, files: string[], at: string) => ({ request, answer: `ok: ${request}`, agent: 'claude-code', model: 'claude-sonnet-5-5', files, at })
  const old = {
    id: 'aaaa0000-0000-4000-8000-00000000000a',
    cwd: path.join(repo, 'app'),
    createdAt: '2026-10-01T09:00:00.000Z',
    updatedAt: '2026-10-01T09:30:00.000Z',
    spentUsd: 0,
    turns: [turn('add index', ['a.ts'], '2026-10-01T09:10:00.000Z'), turn('explain it', [], '2026-10-01T09:20:00.000Z')]
  }
  const elsewhere = { ...old, id: 'bbbb0000-0000-4000-8000-00000000000b', cwd: path.join(tmpdir(), 'somewhere-else-entirely') }
  await writeFile(path.join(legacy, `${old.id}.json`), JSON.stringify(old))
  await writeFile(path.join(legacy, `${elsewhere.id}.json`), JSON.stringify(elsewhere))
  await writeFile(path.join(legacy, 'broken.json'), '{nope')

  const first = await migrateProject(path.join(repo, 'app'), home)
  assert.deepEqual(first, { memories: 3, sessions: 1 })
  const dir = projectDir(projectRoot(repo), home)
  const mems = await listMemories(dir)
  assert.deepEqual(mems.map((m) => [m.name, m.author, m.body]), [
    ['notes', 'user', 'Use pnpm, never npm.'],
    ['decisions', 'model', '- Store sessions as JSONL'],
    ['current-state', 'model', '- Index done, adapters next']
  ])
  assert.match(await readFile(path.join(memoryDir(dir), 'MEMORY.md'), 'utf-8'), /\[Notes\]\(notes\.md\)/)

  const events = await readTranscript(transcriptPath(dir, old.id))
  assert.deepEqual(events.map((e) => [e.seq, e.type, e.turn, e.ts]), [
    [1, 'session_start', 0, '2026-10-01T09:00:00.000Z'],
    [2, 'user', 1, '2026-10-01T09:10:00.000Z'],
    [3, 'assistant', 1, '2026-10-01T09:10:00.000Z'],
    [4, 'run_end', 1, '2026-10-01T09:10:00.000Z'],
    [5, 'user', 2, '2026-10-01T09:20:00.000Z'],
    [6, 'assistant', 2, '2026-10-01T09:20:00.000Z'],
    [7, 'run_end', 2, '2026-10-01T09:20:00.000Z'],
    [8, 'session_end', 2, '2026-10-01T09:30:00.000Z']
  ])
  for (const e of events) assert.deepEqual([e.tool, e.provider, e.model, e.toolVersion], ['claude-code', 'anthropic', 'claude-sonnet-5-5', null])
  const rec = (await listSessionRecords(dir))[0]
  assert.deepEqual([rec.id, rec.title, rec.turns, rec.migrated], [old.id, 'add index', 2, true])
  assert.deepEqual((await loadSession({ cwd: repo, home }, 'aaaa'))!.turns.map((t) => t.request), ['add index', 'explain it'])

  // Once only, and nothing old was changed or removed.
  assert.deepEqual(await migrateProject(repo, home), { memories: 0, sessions: 0 })
  assert.equal(await readFile(path.join(repo, '.caspian', 'context.md'), 'utf-8'), CONTEXT_MD)
  assert.ok(JSON.parse(await readFile(path.join(legacy, `${old.id}.json`), 'utf-8')).turns.length === 2)
  assert.ok((await readProjectInfo(dir))!.migrated?.sessions)
  // The other folder's session stays for its own project.
  assert.equal((await listProjects(home)).length, 1)
})

test('migration: a broken context file comes over whole; a project with nothing old gets no folder', async () => {
  const home = await tempHome()
  const repo = await mkdtemp(path.join(tmpdir(), 'caspian-mig2-'))
  await mkdir(path.join(repo, '.caspian'), { recursive: true })
  await writeFile(path.join(repo, '.caspian', 'context.md'), 'my own notes, no sections')
  assert.deepEqual(await migrateProject(repo, home), { memories: 1, sessions: 0 })
  const m = (await listMemories(projectDir(projectRoot(repo), home)))[0]
  assert.deepEqual([m.name, m.author, m.body], ['imported-context', 'user', 'my own notes, no sections'])

  const empty = await mkdtemp(path.join(tmpdir(), 'caspian-mig3-'))
  assert.deepEqual(await migrateProject(empty, home), { memories: 0, sessions: 0 })
  assert.equal((await listProjects(home)).length, 1)
})
