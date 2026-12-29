import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { AGENTS, agentNames, blockedBy, claudeAccess, claudeBilling, codexAccess, codexBilling, grokAccess, parseAgentId, shimScript, trackAgent, usesCloudProvider, withPlanOverride, type Access } from '../src/agents.js'
import { headerLines, primary, setToolAccess, usageLines } from '../src/header.js'
import { chooseRoute, routeWithRoom } from '../src/routing.js'
import { estimateChange, lookupKey, parseModelTable, priceModel } from '../src/estimate.js'
import { calibrate, calibrationFrom, type RunSample } from '../src/calibration.js'
import { baselineOf, bothSidesText, planSavingsText, recordCall, resetSavings, savingsOf, savingsText, sessionSavings, setBilling, startRequest } from '../src/savings.js'
import { readFileSync } from 'node:fs'
import { invocationFor, projectMcpFile, repoConfigBlock, runAgent, shellBlock, toolDetail, type AgentRunRequest } from '../src/agentRun.js'
import { readFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { appendLog, applySummary, contextForPrompt, contextPath, parseSummary } from '../src/context.js'
import { buildToolPrompt, parseTarget } from '../src/copilot.js'
import { cleanDraft, issueUrl } from '../src/feedback.js'
import { selectKey, tableKey, tableLines } from '../src/ui.js'
import { bar, claudeLimits, codexLimits, codexSessionLimits, headroom, learnRates, today, tokensFrom, usageLine } from '../src/usage.js'
import { readInputBox, type InputOverlay, createKeyDecoder, wrapInput, inputCursor, inputOffset, commandCompletions, commandHints, editKey, ghostText, highlightKeyword, splitKeys } from '../src/prompt.js'
import { trailingJson } from '../src/textCall.js'
import { cleanRefined, parseTriage } from '../src/triage.js'
import { bareResumeFlag, findSession, listSessions, saveSession } from '../src/sessions.js'
import { autopilotMode, configFromFile, configToFile } from '../src/config.js'

test('parseTriage reads every section', () => {
  const t = parseTriage('===KIND===\nCHANGE\n===TIER===\nFAST\n===SCOPE===\nFILES: 3 LINES: 12')
  assert.deepEqual(t, { kind: 'change', tier: 'fast', files: 3, lines: 12 })
})

test('parseTriage: an answer it can\'t read goes balanced', () => {
  assert.deepEqual(parseTriage('garbage'), { kind: 'change', tier: 'balanced', files: 0, lines: 0 })
})

test('parseTriage: questions carry no size', () => {
  const t = parseTriage('===KIND===\nQUESTION\n===TIER===\nFAST\n===SCOPE===\nFILES: 2 LINES: 40')
  assert.equal(t.kind, 'question')
  assert.equal(t.lines, 0)
})

test('cleanRefined strips the wrapping a model adds anyway', () => {
  assert.equal(cleanRefined('Rename getUser to fetchUser.'), 'Rename getUser to fetchUser.')
  assert.equal(cleanRefined('"Rename getUser to fetchUser."'), 'Rename getUser to fetchUser.')
  assert.equal(cleanRefined('```\nRename it.\n```'), 'Rename it.')
  assert.equal(cleanRefined('Refined request: Rename it.'), 'Rename it.')
  assert.equal(cleanRefined('"""\nRename it.\n"""'), 'Rename it.')
})

test('parseTriage tolerates "~" and thousands separators', () => {
  const t = parseTriage('===KIND===\nCHANGE\n===TIER===\nCAPABLE\n===SCOPE===\nFILES: ~12, LINES: ~1,500')
  assert.equal(t.files, 12)
  assert.equal(t.lines, 1500)
})

test('parseAgentId accepts short names, ids, aliases and labels', () => {
  assert.equal(parseAgentId('claude'), 'claude-code')
  assert.equal(parseAgentId('Claude-Code'), 'claude-code')
  assert.equal(parseAgentId(' Claude  Code '), 'claude-code')
  assert.equal(parseAgentId('Codex'), 'codex')
  assert.equal(parseAgentId('gemini'), 'gemini')
  assert.equal(parseAgentId('cursor'), 'cursor')
  assert.equal(parseAgentId('cursor-agent'), 'cursor')
  assert.equal(parseAgentId('devin'), 'devin')
  assert.equal(parseAgentId('GROK'), 'grok')
  assert.equal(parseAgentId('redis'), null)
  // Every tool's typed name parses back to it, and no two tools share a name.
  for (const a of AGENTS) assert.equal(parseAgentId(a.name), a.id)
  assert.equal(agentNames(), 'claude, codex, gemini, cursor, devin, grok')
  const all = AGENTS.flatMap((a) => [a.id, a.name, ...a.aliases, a.label.toLowerCase()].map((n) => `${n}→${a.id}`))
  const names = new Map<string, string>()
  for (const pair of all) {
    const [n, id] = pair.split('→')
    assert.ok(!names.has(n) || names.get(n) === id, `"${n}" names two tools`)
    names.set(n, id)
  }
})

test('config.json: tools by short name, old ids still read, unknown tools dropped', () => {
  const read = configFromFile({
    agent: 'claude' as never,
    models: { claude: { fast: 'x' }, 'claude-code': { capable: 'y' }, nope: {} } as never,
    plans: { Codex: 'none' } as never,
    route: { capable: 'grok', fast: 'nope' } as never
  })
  assert.equal(read.agent, 'claude-code')
  assert.deepEqual(Object.keys(read.models ?? {}), ['claude-code'])
  assert.deepEqual(read.plans, { codex: 'none' })
  assert.deepEqual(read.route, { capable: 'grok' })
  const written = configToFile({ agent: 'claude-code', models: { 'claude-code': { fast: 'x' } }, route: { balanced: 'claude-code' }, preflight: false })
  assert.deepEqual(written, { agent: 'claude', models: { claude: { fast: 'x' } }, route: { balanced: 'claude' }, preflight: false })
  assert.deepEqual(configFromFile(written), { agent: 'claude-code', models: { 'claude-code': { fast: 'x' } }, route: { balanced: 'claude-code' }, preflight: false })
})

test('grok access: an API key is billed, a saved sign-in is a plan, neither is signed out', () => {
  assert.deepEqual(grokAccess(true, false), { usable: true, billing: 'api' })
  assert.deepEqual(grokAccess(false, true), { usable: true, billing: 'subscription' })
  assert.equal(grokAccess(false, false).blocked, 'signed-out')
})

test('shimScript finds the script behind an npm .cmd shim', () => {
  const shim = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\n...\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n'
  // Windows paths whatever the test runs on (CI runs it on Linux).
  const file = 'C:\\npm\\codex.cmd'
  assert.equal(shimScript(file, shim), 'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js')
  assert.equal(shimScript(file, '@echo off\r\nsomething.exe %*'), null)
})

test('trailingJson skips warnings printed before the result', () => {
  assert.deepEqual(trailingJson('warning: x\n{"result":"ok"}'), { result: 'ok' })
  assert.equal(trailingJson('no json'), null)
})

test('lookupKey prefers exact, then the longest prefix', () => {
  const section = { 'claude-opus-5': 1, 'claude-opus-4-8': 2, claude: 3 }
  assert.equal(lookupKey(section, 'claude-opus-5'), 'claude-opus-5')
  assert.equal(lookupKey(section, 'claude-opus-5-5'), 'claude-opus-5')
  assert.equal(lookupKey(section, 'gpt-6'), null)
})

test('priceModel uses the vendor section, else defaults', () => {
  const table = parseModelTable({
    pricing: { anthropic: { 'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 } } },
    defaults: { pricing: { inputPerM: 3, outputPerM: 15, tokensPerSec: 60 } }
  })!
  assert.equal(priceModel(table, 'claude-code', 'claude-haiku-4-5-20251001').pricing.inputPerM, 1)
  assert.equal(priceModel(table, 'claude-code', undefined).pricedAs, null)
  assert.equal(priceModel(table, 'cursor', 'claude-haiku-4-5-20251001').pricing.inputPerM, 1)
  assert.equal(priceModel(table, 'cursor', 'unknown-model').pricing.inputPerM, 3)
})

test('estimateChange grows with the change and is cheaper on a cheaper model', () => {
  const repo = { avgFileTokens: 1500, totalTokens: 400_000 }
  const cap = { contextWindow: 1_000_000, maxOutputTokens: 128_000 }
  const pricey = { pricing: { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 }, capability: cap, pricedAs: 'x' }
  const cheap = { pricing: { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 }, capability: cap, pricedAs: 'y' }
  const small = estimateChange({ files: 1, lines: 10 }, repo, pricey)
  const big = estimateChange({ files: 8, lines: 600 }, repo, pricey)
  assert.ok(big.turns > small.turns)
  assert.ok(big.inputTokens > small.inputTokens)
  assert.ok(big.costUsd > small.costUsd)
  assert.ok(estimateChange({ files: 8, lines: 600 }, repo, cheap).costUsd < big.costUsd)
})

test('toolDetail shows repo-relative paths, else the command', () => {
  const cwd = path.resolve('repo')
  assert.equal(toolDetail(cwd, { file_path: path.join(cwd, 'src', 'a.ts') }), path.join('src', 'a.ts'))
  assert.equal(toolDetail(cwd, { command: 'npm test\nmore' }), 'npm test')
  assert.equal(toolDetail(cwd, undefined), '')
})

test('buildToolPrompt adds context and the previous turn only when there are some', () => {
  assert.equal(buildToolPrompt('', undefined, 'p'), 'p')
  const r = buildToolPrompt('## Project context\n\nctx\n\n', { request: 'q1', answer: 'a1' }, 'p')
  assert.ok(r.startsWith('## Project context') && r.includes('q1') && r.includes('a1') && r.endsWith('## Request\n\np'))
})

test('context file: log lines and summaries round-trip, user text survives', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'caspian-ctx-'))
  assert.equal(await contextForPrompt(root), '')
  await appendLog(root, { kind: 'changed', tool: 'Claude Code', request: 'fix add', files: ['math.js'] })
  await applySummary(root, { decisions: '- add returns a + b', state: '- math.js fixed' })
  // The user edits Notes by hand.
  const file = contextPath(root)
  await writeFile(file, (await readFile(file, 'utf-8')).replace(/## Notes\n\n_None yet._/, '## Notes\n\nNever touch legacy/'))
  await appendLog(root, { kind: 'asked', tool: 'Codex', request: 'where is auth?' })
  const prompt = await contextForPrompt(root)
  assert.ok(prompt.includes('- add returns a + b'))
  assert.ok(prompt.includes('- math.js fixed'))
  assert.ok(prompt.includes('Never touch legacy/'))
  assert.match(prompt, /· changed · fix add \[math\.js\] \(Claude Code\)/)
  assert.match(prompt, /· asked · where is auth\? \(Codex\)/)
  assert.equal(await readFile(path.join(root, '.caspian', '.gitignore'), 'utf-8'), '*\n')
})

test('a log line written with a time zone survives the next entry', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'caspian-ctx-'))
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'first' })
  const file = contextPath(root)
  const zoned = ['- 2026-09-19 11:42 (UTC) · changed · one', '- 2026-09-19 11:43+05:00 · asked · two', '- 2026-09-19 11:44 PKT · asked · three']
  await writeFile(file, (await readFile(file, 'utf-8')).replace('## Change log\n\n', `## Change log\n\n${zoned.join('\n')}\n`))
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'next' })
  const after = await readFile(file, 'utf-8')
  for (const line of zoned) assert.ok(after.includes(line), line)
})

test('a log line with no status is kept and sorted by date', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'caspian-ctx-'))
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'first' })
  const file = contextPath(root)
  const loose = '- 2020-01-02: moved the config'
  await writeFile(file, (await readFile(file, 'utf-8')).replace(/(## Change log\n\n(?:.*\n)*?)(?=\n## )/, `$1${loose}\n- 2020-01-01: started\n`))
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'next' })
  const after = await readFile(file, 'utf-8')
  assert.ok(after.indexOf('started') < after.indexOf(loose) && after.indexOf(loose) < after.indexOf('first'))
  assert.ok((await contextForPrompt(root)).includes(loose.slice(2)))
})

test('a context file the user broke is passed raw, never rewritten', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'caspian-ctx-'))
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'q' })
  await writeFile(contextPath(root), 'just some notes')
  await appendLog(root, { kind: 'asked', tool: 'x', request: 'q2' })
  assert.equal(await readFile(contextPath(root), 'utf-8'), 'just some notes')
  assert.ok((await contextForPrompt(root)).includes('shown raw'))
})

test('parseSummary needs both sections', () => {
  assert.deepEqual(parseSummary('===DECISIONS===\n- a\n===STATE===\n- b'), { decisions: '- a', state: '- b' })
  assert.equal(parseSummary('nope'), null)
})

test('selectKey: arrows wrap, numbers jump, Enter picks, Esc cancels', () => {
  assert.deepEqual(selectKey('\u001b[B', 0, 3), { index: 1 })
  assert.deepEqual(selectKey('\u001b[A', 0, 3), { index: 2 })
  assert.deepEqual(selectKey('\u001b[B', 2, 3), { index: 0 })
  assert.deepEqual(selectKey('2', 0, 3), { index: 1 })
  assert.equal(selectKey('9', 0, 3), null)
  assert.deepEqual(selectKey('\r', 1, 3), { done: 'pick' })
  assert.deepEqual(selectKey('\u001b', 1, 3), { done: 'cancel' })
  assert.equal(selectKey('x', 1, 3), null)
})

test('splitKeys: escape sequences whole, pastes as text, Enter alone', () => {
  assert.deepEqual(splitKeys('\u001b[A'), ['\u001b[A'])
  assert.deepEqual(splitKeys('ab\u001b[D\r'), ['ab', '\u001b[D', '\r'])
  assert.deepEqual(splitKeys('line one\r\nline two'), ['line one\nline two'])
  assert.deepEqual(splitKeys('\r'), ['\r'])
})

test('editKey: insert, move, delete, word delete, actions', () => {
  let s = editKey({ text: '', cursor: 0 }, 'helo')
  s = editKey(s, '\u001b[D')
  s = editKey(s, 'l')
  assert.deepEqual({ text: s.text, cursor: s.cursor }, { text: 'hello', cursor: 4 })
  s = editKey({ text: 'fix the bug', cursor: 11 }, '\u0017')
  assert.equal(s.text, 'fix the ')
  assert.equal(editKey({ text: 'x', cursor: 1 }, '\r').action, 'submit')
  assert.equal(editKey({ text: '', cursor: 0 }, '\u0004').action, 'eof')
  assert.equal(editKey({ text: '', cursor: 0 }, '\u001b[Z').action, 'shiftTab')
  assert.equal(editKey({ text: 'ab', cursor: 1 }, '\u007f').text, 'b')
  // Tab, or → on an empty box, takes the suggestion; → still moves the cursor otherwise.
  assert.equal(editKey({ text: '', cursor: 0 }, '\t').action, 'tab')
  assert.equal(editKey({ text: '', cursor: 0 }, '\u001b[C').action, 'tab')
  assert.deepEqual(editKey({ text: 'ab', cursor: 0 }, '\u001b[C'), { text: 'ab', cursor: 1 })
  assert.deepEqual(splitKeys('\t'), ['\t'])
  assert.deepEqual(splitKeys('a\tb'), ['a b'])
})

test('billing: subscription logins never count as charged', () => {
  assert.equal(claudeBilling('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"pro"}'), 'subscription')
  assert.equal(claudeBilling('{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}'), 'api')
  assert.equal(claudeBilling('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"bedrock"}'), 'api')
  assert.equal(claudeBilling('{"loggedIn":false}'), 'unknown')
  assert.equal(claudeBilling('not json'), 'unknown')
  assert.equal(codexBilling('Logged in using ChatGPT'), 'subscription')
  assert.equal(codexBilling('Logged in using an API key - sk-…'), 'api')
  assert.equal(usesCloudProvider({ CLAUDE_CODE_USE_BEDROCK: '1' }), true)
  assert.equal(usesCloudProvider({}), false)
})

test('usage lines say why a bar is empty: never reported, or signed out', () => {
  const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
  const tools = AGENTS.filter((a) => a.id === 'codex' || a.id === 'gemini')
  const empty = (): string[] => usageLines(tools, new Date(), false).map(plain)
  // Codex's limits come from its session file once it has run; Gemini never reports any. With
  // tokens stored, those show instead.
  assert.match(empty()[0], /no limit data yet|% · |tokens via caspian today$/)
  assert.match(empty()[1], /doesn't report limits|tokens via caspian today$/)
  try {
    setToolAccess('codex', { usable: false, billing: 'unknown', blocked: 'signed-out' })
    assert.match(empty()[0], /not signed in$/)
    setToolAccess('codex', { usable: false, billing: 'subscription', plan: 'Free', blocked: 'no-plan' })
    assert.match(empty()[0], /Free plan — not used$/)
    setToolAccess('codex', { usable: false, billing: 'subscription', blocked: 'limit' })
    assert.match(empty()[0], /usage limit reached — not used this session$/)
  } finally {
    setToolAccess('codex', { usable: true, billing: 'subscription' })
  }
})

/** A Codex login file with this plan in its (unsigned, test-only) token. */
const codexAuth = (claims: Record<string, unknown>): string => {
  const part = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  return JSON.stringify({ tokens: { id_token: `${part({ alg: 'none' })}.${part({ 'https://api.openai.com/auth': claims })}.sig` } })
}

test('plans: a login without a paid plan is not offered; overrides and failures correct it', () => {
  // Claude Code: claude.ai logins need a subscription.
  assert.deepEqual(claudeAccess('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"pro"}'), {
    usable: true,
    billing: 'subscription',
    plan: 'Pro'
  })
  assert.equal(claudeAccess('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":null}').blocked, 'no-plan')
  assert.equal(claudeAccess('{"loggedIn":false}').blocked, 'signed-out')
  assert.equal(claudeAccess('{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}').usable, true)
  // Codex: the ChatGPT plan comes from the login token.
  const now = Date.parse('2026-10-07T12:00:00Z')
  const chatgpt = 'Logged in using ChatGPT'
  assert.deepEqual(codexAccess(chatgpt, codexAuth({ chatgpt_plan_type: 'free', chatgpt_subscription_active_until: null }), now), {
    usable: false,
    billing: 'subscription',
    plan: 'Free',
    blocked: 'no-plan'
  })
  assert.deepEqual(codexAccess(chatgpt, codexAuth({ chatgpt_plan_type: 'plus', chatgpt_subscription_active_until: '2026-11-01T00:00:00Z' }), now), {
    usable: true,
    billing: 'subscription',
    plan: 'Plus'
  })
  assert.equal(codexAccess(chatgpt, codexAuth({ chatgpt_plan_type: 'plus', chatgpt_subscription_active_until: '2026-09-01T00:00:00Z' }), now).blocked, 'no-plan')
  assert.deepEqual(codexAccess(chatgpt, null, now), { usable: true, billing: 'subscription' }) // unreadable: as before
  assert.equal(codexAccess(chatgpt, 'not json', now).usable, true)
  assert.deepEqual(codexAccess('Logged in using an API key - sk-…', null, now), { usable: true, billing: 'api' })
  assert.equal(codexAccess('Not logged in', null, now).blocked, 'signed-out')
  // config.plans beats detection.
  const free: Access = { usable: false, billing: 'subscription', plan: 'Free', blocked: 'no-plan' }
  assert.deepEqual(withPlanOverride(free, 'plus'), { usable: true, billing: 'subscription', plan: 'Plus' })
  assert.deepEqual(withPlanOverride(free, 'api'), { usable: true, billing: 'api' })
  assert.equal(withPlanOverride({ usable: true, billing: 'unknown' }, 'none').usable, false)
  assert.equal(withPlanOverride(free, undefined), free)
  // A failed run's error says which.
  assert.equal(blockedBy("You've hit your usage limit. Try again at 4pm."), 'limit')
  assert.equal(blockedBy('429 Too Many Requests'), 'limit')
  assert.equal(blockedBy('Codex is not available on your plan. Upgrade to Plus.'), 'no-plan')
  assert.equal(blockedBy('ENOENT: no such file'), null)
})

test('usage lines end with "(active)" for the running tool only', async () => {
  const installed = AGENTS.filter((a) => a.id === 'claude-code' || a.id === 'codex')
  const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
  const lines = (): string[] => usageLines(installed, new Date(), true)
  const active = primary('(active)', true)
  assert.ok(lines().every((l) => !l.includes('(active)')))
  let during: string[] = []
  await trackAgent('claude-code', async () => {
    during = lines()
  })
  assert.ok(during[0].endsWith(active))
  assert.ok(during[0].startsWith(primary('Claude', true))) // the name is teal too
  assert.ok(!lines()[0].startsWith(primary('Claude', true)))
  assert.ok(!during[1].includes('(active)'))
  assert.equal(plain(during[0]), `${plain(lines()[0])} (active)`)
  assert.ok(lines().every((l) => !l.includes('(active)')))
  assert.deepEqual(usageLines([]).map(plain), ['No AI tools found — `caspian agents`'])
})

test('parseTriage reads all three tiers; undecided goes balanced', () => {
  const tierOf = (t: string): string => parseTriage(`===KIND===\nCHANGE\n===TIER===\n${t}\n===SCOPE===\nFILES: 1 LINES: 5`).tier
  assert.equal(tierOf('FAST'), 'fast')
  assert.equal(tierOf('BALANCED'), 'balanced')
  assert.equal(tierOf('CAPABLE'), 'capable')
  assert.equal(tierOf('dunno'), 'balanced')
  assert.equal(tierOf(''), 'balanced')
})

const ROUTE_TABLE = parseModelTable({
  pricing: {
    anthropic: {
      'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 },
      'claude-sonnet-5': { inputPerM: 2, outputPerM: 10, tokensPerSec: 60 },
      'claude-opus-5': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 }
    },
    openai: {
      'gpt-6-astra': { inputPerM: 10, outputPerM: 50, tokensPerSec: 40 },
      'gpt-5.6-luna': { inputPerM: 0.2, outputPerM: 1.2, tokensPerSec: 130 }
    }
  }
})!

test('routing: subscriptions first, then cheapest for fast and strongest for capable', () => {
  const both = [
    { agent: 'claude-code' as const, billing: 'subscription' as const },
    { agent: 'codex' as const, billing: 'subscription' as const }
  ]
  // gpt-6-luna isn't in this table, so Haiku is the cheapest known fast model.
  assert.equal(chooseRoute('fast', both, 'claude-code', {}, ROUTE_TABLE).agent, 'claude-code')
  // Price stands in for strength.
  const strong = chooseRoute('capable', both, 'claude-code', {}, ROUTE_TABLE)
  assert.deepEqual([strong.agent, strong.model], ['codex', 'gpt-6-astra'])
  assert.match(strong.reason, /strongest on your subscriptions/)
  // Balanced stays on the current tool.
  assert.equal(chooseRoute('balanced', both, 'codex', {}, ROUTE_TABLE).agent, 'codex')
  // A pay-per-token tool loses to a subscription even when stronger.
  const mixed = [
    { agent: 'claude-code' as const, billing: 'subscription' as const },
    { agent: 'codex' as const, billing: 'api' as const }
  ]
  assert.equal(chooseRoute('capable', mixed, 'claude-code', {}, ROUTE_TABLE).agent, 'claude-code')
  // The user's route setting wins.
  assert.equal(chooseRoute('fast', both, 'claude-code', { route: { fast: 'codex' } }, ROUTE_TABLE).agent, 'codex')
  // Per-tool model overrides are respected.
  assert.equal(chooseRoute('fast', both, 'claude-code', { models: { 'claude-code': { fast: 'claude-sonnet-5' } } }, ROUTE_TABLE).model, 'claude-sonnet-5')
})

test('header shows autopilot and the /settings hint under the tools, without Refine or Piloting', () => {
  const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
  const text = headerLines('9.9.9', '/tmp/x', { autopilot: 'off', preflight: true }).map(plain).join('\n')
  for (const want of ['Caspian v9.9.9', 'Autopilot: Off | Pre-flight: On | Type /settings to change']) assert.ok(text.includes(want), want)
  assert.ok(text.indexOf('Autopilot') > text.indexOf('Claude'), 'autopilot sits under the tools')
  for (const gone of ['Piloting', 'Refine']) assert.ok(!text.includes(gone), gone)
})

test('highlightKeyword colours whole known commands only', () => {
  const kw = new Set(['/settings', 'exit'])
  const mark = (s: string): string => `[${s}]`
  assert.equal(highlightKeyword('/settings', kw, mark), '[/settings]')
  assert.equal(highlightKeyword('/settings now', kw, mark), '[/settings] now')
  assert.equal(highlightKeyword('/set', kw, mark), '/set')
  assert.equal(highlightKeyword('Exit', kw, mark), '[Exit]')
  assert.equal(highlightKeyword('exit the loop early in parse()', kw, mark), 'exit the loop early in parse()')
  assert.equal(highlightKeyword('fix /settings page', kw, mark), 'fix /settings page')
})

test('usage: Claude and Codex limit windows are read from what the tools print', () => {
  const claude = claudeLimits({
    status: 'allowed_warning',
    unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 1791217200 }, seven_day: { utilization: 0.96, resetsAt: 1791291600 } }
  })
  assert.deepEqual(claude, [
    { name: '5h', used: 0.4, resetsAt: 1791217200 },
    { name: 'week', used: 0.96, resetsAt: 1791291600 }
  ])
  assert.deepEqual(claudeLimits(null), [])
  const codex = codexLimits(
    { msg: { type: 'token_count', rate_limits: { primary: { used_percent: 25, window_minutes: 300, resets_in_seconds: 600 }, secondary: { used_percent: 60, window_minutes: 10080, resets_at: 1791300000 } } } },
    1_000_000_000_000
  )
  assert.deepEqual(codex, [
    { name: '5h', used: 0.25, resetsAt: 1_000_000_600 },
    { name: 'week', used: 0.6, resetsAt: 1791300000 }
  ])
  assert.deepEqual(codexLimits({ type: 'turn.completed' }), [])
  assert.equal(tokensFrom({ input_tokens: 9, cache_read_input_tokens: 9679, output_tokens: 65 }), 9753)
  assert.equal(tokensFrom({ prompt: 100, candidates: 20, total: 120 }), 120)
})

test('usage: the bar follows the tightest live window; an expired window counts as reset', () => {
  const now = new Date(1791202215 * 1000)
  const u = {
    limits: { windows: [{ name: '5h', used: 0.43, resetsAt: 1791217200 }, { name: 'week', used: 0.96, resetsAt: 1791291600 }], at: now.getTime() - 60_000 },
    tokensByDay: { [today(now)]: 1867 }
  }
  const line = usageLine(u, now)
  assert.equal(line.fraction, 0.96)
  assert.match(line.text, /^week 96% · 5h 43% · resets \w+ \d\d:\d\d · 2K tokens via caspian today$/)
  // Read a while ago: the age shows, since the user's own sessions may have used more since.
  assert.match(usageLine({ ...u, limits: { ...u.limits, at: now.getTime() - 25 * 60_000 } }, now).text, / · as of 25m ago · /)
  const later = new Date(1791220000 * 1000) // after the 5h window reset
  assert.match(usageLine(u, later).text, /5h 0%/)
  assert.deepEqual(usageLine({}, now), { fraction: null, text: 'no limit data yet' })
  assert.equal(bar(0.5, 10), '━━━━━─────')
  assert.equal(bar(1.4, 4), '━━━━')
})

test("usage: a window's rate is learned from how far it moved against caspian's tokens", () => {
  let rates = learnRates({}, [{ name: '5h', used: 0.1, resetsAt: 5000 }])
  assert.deepEqual(rates['5h'], { perPct: undefined, fromUsed: 0.1, resetsAt: 5000, tokens: 0 })
  rates = { '5h': { ...rates['5h'], tokens: 40_000 } }
  // Moved 1 point: too little to measure yet, so it keeps counting.
  assert.equal(learnRates(rates, [{ name: '5h', used: 0.11, resetsAt: 5000 }])['5h'].tokens, 40_000)
  // Moved 4 points on 40K tokens: 10K per point, and measuring starts again from here.
  rates = learnRates(rates, [{ name: '5h', used: 0.14, resetsAt: 5010 }])
  assert.deepEqual(rates['5h'], { perPct: 10_000, fromUsed: 0.14, resetsAt: 5010, tokens: 0 })
  // The next measurement is blended in.
  rates = learnRates({ '5h': { ...rates['5h'], tokens: 60_000 } }, [{ name: '5h', used: 0.17, resetsAt: 5010 }])
  assert.equal(rates['5h'].perPct, 15_000)
  // Moved with no caspian tokens behind it (used elsewhere): no sample, measuring restarts.
  rates = learnRates(rates, [{ name: '5h', used: 0.3, resetsAt: 5010 }])
  assert.deepEqual(rates['5h'], { perPct: 15_000, fromUsed: 0.3, resetsAt: 5010, tokens: 0 })
  // A reset (new reset time) keeps the rate but starts over.
  rates = learnRates({ '5h': { ...rates['5h'], tokens: 9 } }, [{ name: '5h', used: 0.02, resetsAt: 99_000 }])
  assert.deepEqual(rates['5h'], { perPct: 15_000, fromUsed: 0.02, resetsAt: 99_000, tokens: 0 })
})

test('usage: headroom — nearly out, or not enough left for the change', () => {
  const now = new Date(1_000_000 * 1000)
  const u = {
    limits: { windows: [{ name: '5h', used: 0.9, resetsAt: 1_010_000 }, { name: 'week', used: 0.5, resetsAt: 1_500_000 }], at: now.getTime() },
    rates: { '5h': { perPct: 10_000, fromUsed: 0.9, tokens: 0 } }
  }
  assert.deepEqual(headroom(u, 0, now), { ok: true })
  assert.deepEqual(headroom(u, 90_000, now), { ok: true })
  assert.deepEqual(headroom(u, 150_000, now), { ok: false, why: 'needs ~15% of 5h, 10% left' })
  const full = { ...u, limits: { ...u.limits, windows: [{ name: 'week', used: 0.97, resetsAt: 1_500_000 }] } }
  assert.deepEqual(headroom(full, 0, now), { ok: false, why: 'week 97% used' })
  // Once the window has reset, the old reading no longer counts.
  assert.deepEqual(headroom(full, 0, new Date(1_600_000 * 1000)), { ok: true })
  // No reading, or no rate learned yet: nothing to go on.
  assert.deepEqual(headroom({}, 10_000_000, now), { ok: true })
  assert.deepEqual(headroom({ limits: u.limits }, 10_000_000, now), { ok: true })
})

test('usage: Codex limits are read from its session file, by thread id', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'caspian-codex-'))
  const now = new Date(2026, 9, 22, 0, 30)
  // Started the evening before: filed under the previous local day.
  const dir = path.join(home, 'sessions', '2026', '10', '21')
  await mkdir(dir, { recursive: true })
  const limits = (pct: number): string =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: pct, window_minutes: 300, resets_at: 1792587263 }, secondary: { used_percent: 4, window_minutes: 10080, resets_at: 1793129905 } } } })
  await writeFile(path.join(dir, 'rollout-2026-10-21T23-50-00-abc-123.jsonl'), [JSON.stringify({ type: 'session_meta' }), limits(10), limits(16), '{"type":"event_msg","payload":{"rate_limits":{"prim'].join('\n'))
  const before = process.env.CODEX_HOME
  process.env.CODEX_HOME = home
  try {
    assert.deepEqual(await codexSessionLimits('abc-123', now), [
      { name: '5h', used: 0.16, resetsAt: 1792587263 },
      { name: 'week', used: 0.04, resetsAt: 1793129905 }
    ])
    assert.deepEqual(await codexSessionLimits('missing', now), [])
  } finally {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
  }
})

test('routing: a tool low on its plan is skipped, and named when it would have been the pick', () => {
  const low = { ok: false, why: '5h 97% used' }
  const both = [
    { agent: 'claude-code' as const, billing: 'subscription' as const, room: low },
    { agent: 'codex' as const, billing: 'subscription' as const, room: { ok: true } }
  ]
  const r = routeWithRoom('balanced', both, 'claude-code', {}, ROUTE_TABLE)
  assert.equal(r.agent, 'codex')
  assert.match(r.reason, /Claude skipped: 5h 97% used$/)
  // Even the tool this tier is routed to.
  assert.equal(routeWithRoom('fast', both, 'claude-code', { route: { fast: 'claude-code' } }, ROUTE_TABLE).agent, 'codex')
  // Not the pick anyway: nothing to say.
  assert.equal(routeWithRoom('balanced', both, 'codex', {}, ROUTE_TABLE).reason, '')
  // Every tool low: chosen as usual (the run warns).
  const allLow = both.map((c) => ({ ...c, room: low }))
  assert.equal(routeWithRoom('balanced', allLow, 'claude-code', {}, ROUTE_TABLE).agent, 'claude-code')
})

test('sessions: saved per folder, newest first, found by id prefix', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'caspian-sessions-'))
  const turn = { request: 'fix the test', answer: 'Fixed.', agent: 'claude-code' as const, files: ['a.ts'], at: '2026-10-07T10:00:00Z' }
  const base = { createdAt: '2026-10-07T10:00:00Z', spentUsd: 0, turns: [turn] }
  await saveSession({ ...base, id: 'aaaa1111-0000', cwd: '/repo', updatedAt: '2026-10-07T10:00:00Z' }, dir)
  await saveSession({ ...base, id: 'aaaa2222-0000', cwd: '/repo', updatedAt: '2026-10-07T11:00:00Z' }, dir)
  await saveSession({ ...base, id: 'bbbb3333-0000', cwd: '/other', updatedAt: '2026-10-07T12:00:00Z' }, dir)
  await saveSession({ ...base, id: 'cccc4444-0000', cwd: '/repo', updatedAt: '2026-10-07T13:00:00Z', turns: [] }, dir)

  assert.deepEqual((await listSessions('/repo', dir)).map((s) => s.id), ['aaaa2222-0000', 'aaaa1111-0000'])
  assert.equal((await findSession('aaaa1111', dir))?.turns[0].answer, 'Fixed.')
  assert.equal((await findSession('bbbb3333-0000', dir))?.cwd, '/other')
  assert.equal(await findSession('dddd', dir), null)
  await assert.rejects(findSession('aaaa', dir), /matches 2 sessions/)
})

test('bareResumeFlag: -r alone means "pick one", -r <id> keeps the id', () => {
  assert.deepEqual(bareResumeFlag(['-r']), ['--resume='])
  assert.deepEqual(bareResumeFlag(['--resume', '--yes']), ['--resume=', '--yes'])
  assert.deepEqual(bareResumeFlag(['-r', 'abc123']), ['-r', 'abc123'])
})

test('autopilot mode: on unless turned off; every value older files hold still reads', () => {
  for (const v of [undefined, true, 'on', 'basic', 'advanced'] as const) assert.equal(autopilotMode(v), 'on', String(v))
  assert.equal(autopilotMode('off'), 'off')
  assert.equal(autopilotMode(false), 'off')
})

test('pre-flight table: a column per option, the pick highlighted, Cancel after the columns', () => {
  const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
  const columns = [
    { value: 'a', title: 'Fast (suggested)', cells: ['Claude', 'Haiku 4.5', '~41s'] },
    { value: 'b', title: 'Capable', cells: ['Codex', 'gpt-6-astra', '~2 min'] }
  ]
  const lines = tableLines(['Tool', 'Model', 'Time'], columns, 0, 120).map(plain)
  assert.match(lines[0], /^┌─+┬─+┬─+┐$/)
  assert.match(lines[1], /│ ❯ Fast \(suggested\) +│   Capable +│$/)
  assert.match(lines[3], /│ Tool +│ Claude +│ Codex +│$/)
  assert.match(lines[lines.length - 1], /^ {4}Cancel {3}←\/→ choose/)
  // Every bordered row is the same width.
  assert.equal(new Set(lines.slice(0, -1).map((l) => l.length)).size, 1)
  // Selecting past the last column lands on Cancel, and wraps back round.
  assert.deepEqual(tableKey('\u001b[C', 1, 2), { index: 2 })
  assert.deepEqual(tableKey('\r', 2, 2), { done: 'cancel' })
  assert.deepEqual(tableKey('\r', 1, 2), { done: 'pick' })
  assert.deepEqual(tableKey('\u001b[C', 2, 2), { index: 0 })
  assert.deepEqual(tableKey('\u001b', 0, 2), { done: 'cancel' })
  // A narrow window: columns shrink, cut with "…", still inside the width.
  const narrow = tableLines(['Tool', 'Model', 'Time'], columns, 1, 40).map(plain)
  assert.ok(narrow.slice(0, -1).every((l) => l.length <= 40), narrow.join('\n'))
  assert.ok(narrow.some((l) => l.includes('…')))
})

test('/<tool> and /<model>: tools by any name, models on the tool that runs them', () => {
  const all = (): boolean => true
  assert.deepEqual(parseTarget('claude', {}, all), { agent: 'claude-code' })
  assert.deepEqual(parseTarget('Grok', {}, all), { agent: 'grok' })
  assert.deepEqual(parseTarget('claude-fable-5-1', {}, all), { agent: 'claude-code', model: 'claude-fable-5-1' })
  assert.deepEqual(parseTarget('GPT-6-Astra', {}, all), { agent: 'codex', model: 'gpt-6-astra' })
  // Tool names beat Devin's model aliases of the same name.
  assert.deepEqual(parseTarget('codex', {}, all), { agent: 'codex' })
  assert.deepEqual(parseTarget('gemini', {}, all), { agent: 'gemini' })
  // A model set in config.json counts, and goes to the tool it's set for.
  assert.deepEqual(parseTarget('my-model', { models: { grok: { fast: 'my-model' } } }, all), { agent: 'grok', model: 'my-model' })
  // A model several tools take goes to the first one installed.
  assert.deepEqual(parseTarget('custom', { models: { codex: { fast: 'custom' }, devin: { fast: 'custom' } } }, (id) => id === 'devin'), { agent: 'devin', model: 'custom' })
  for (const cmd of ['settings', 'use', 'model', 'feedback', 'refine', 'help', 'nope']) assert.equal(parseTarget(cmd, {}, all), null, cmd)
})

test('feedback: the issue link keeps line breaks and symbols; the draft is tidied', () => {
  const url = issueUrl('Feedback', 'Hi & thanks\n50% faster?')
  assert.equal(url, 'https://github.com/caspianmd/caspian/issues/new?title=Feedback&body=Hi%20%26%20thanks%0A50%25%20faster%3F')
  assert.equal(cleanDraft('```\nHi Caspian team,\n\nGreat.\n```'), 'Hi Caspian team,\n\nGreat.')
  assert.equal(cleanDraft('Subject: Feedback\n\nHi Caspian team,'), 'Hi Caspian team,')
})

test('routing: the strongest tier goes to the dearer model, fast to the cheaper', () => {
  const table = parseModelTable({
    pricing: {
      anthropic: { 'claude-opus-5': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 } },
      openai: { 'gpt-6-astra': { inputPerM: 10, outputPerM: 50, tokensPerSec: 40 } },
      xai: { 'grok-4.7': { inputPerM: 2, outputPerM: 6, tokensPerSec: 60 } }
    }
  })!
  const subs = (...ids: ('claude-code' | 'codex' | 'grok')[]) => ids.map((agent) => ({ agent, billing: 'subscription' as const }))
  // The dearer output price stands in for the stronger model.
  const strong = chooseRoute('capable', subs('claude-code', 'codex'), 'claude-code', {}, table)
  assert.equal(strong.reason, 'strongest on your subscriptions')
  assert.equal(chooseRoute('capable', subs('grok', 'codex'), 'grok', {}, table).agent, 'codex')
  assert.equal(chooseRoute('fast', subs('grok', 'claude-code'), 'claude-code', { models: { grok: { fast: 'grok-4.7' }, 'claude-code': { fast: 'claude-opus-5-5' } } }, table).agent, 'grok')
})

test('model table: tool aliases resolve; every built-in tier model is priced', () => {
  const table = parseModelTable(JSON.parse(readFileSync(new URL('../../model-table.json', import.meta.url), 'utf-8')))!
  assert.equal(priceModel(table, 'gemini', 'flash').pricedAs, 'gemini-3.8-flash')
  assert.equal(priceModel(table, 'grok', 'grok-4.7').pricing.outputPerM, 6)
  for (const a of AGENTS) {
    for (const tier of ['fast', 'balanced', 'capable'] as const) {
      const model = a[tier]
      if (model) assert.ok(priceModel(table, a.id, model).pricedAs, `${a.label} ${tier} (${model}) isn't priced`)
    }
  }
  // A malformed alias is dropped, not trusted.
  assert.deepEqual(parseModelTable({ pricing: {}, toolModels: { gemini: { flash: 'no-slash', pro: 'gemini/x' } } })!.toolModels, { gemini: { pro: 'gemini/x' } })
})

test('calibration: needs 3 runs; median ratio per metric; same model first, else the tool; clamped', () => {
  const est = { turns: 10, inputTokens: 100_000, outputTokens: 2_000, seconds: 60 }
  const run = (agent: 'claude-code' | 'codex', model: string, at: number, f: number): RunSample => ({
    agent,
    model,
    at,
    estimate: est,
    actual: { turns: est.turns * f, inputTokens: est.inputTokens * f, outputTokens: est.outputTokens * f, seconds: est.seconds * f }
  })
  assert.equal(calibrationFrom([run('claude-code', 'm', 1, 2), run('claude-code', 'm', 2, 2)], 'claude-code', 'm').runs, 0)
  const three = [run('claude-code', 'm', 1, 1), run('claude-code', 'm', 2, 2), run('claude-code', 'm', 3, 9)]
  const c = calibrationFrom(three, 'claude-code', 'm')
  assert.deepEqual([c.runs, c.sameModel, c.factors.inputTokens], [3, true, 2]) // median, not mean
  // Another model on the same tool borrows the tool's runs; another tool doesn't.
  assert.deepEqual([calibrationFrom(three, 'claude-code', 'other').sameModel, calibrationFrom(three, 'claude-code', 'other').runs], [false, 3])
  assert.equal(calibrationFrom(three, 'codex', 'm').runs, 0)
  // Wild runs are clamped.
  const wild = [1, 2, 3].map((at) => run('codex', 'x', at, 50))
  assert.equal(calibrationFrom(wild, 'codex', 'x').factors.seconds, 5)
  // A metric the tool never reports stays uncorrected.
  const noTurns = [1, 2, 3].map((at) => ({ ...run('codex', 'x', at, 2), actual: { seconds: 120 } }))
  assert.deepEqual(calibrationFrom(noTurns, 'codex', 'x').factors, { seconds: 2 })
  // Cost follows the corrected tokens.
  const pricing = { inputPerM: 1, outputPerM: 10, tokensPerSec: 50 }
  const e = calibrate({ ...est, costUsd: 0.12 }, c, pricing)
  assert.deepEqual([e.inputTokens, e.outputTokens, e.turns, e.seconds], [200_000, 4_000, 20, 120])
  assert.equal(e.costUsd, 0.24)
})

test('savings: priced both ways on the same tokens; redone requests earn nothing; unpriced calls left out', () => {
  const table = parseModelTable({
    pricing: {
      anthropic: {
        'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 },
        'claude-opus-5': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 }
      }
    }
  })!
  // Default tool's capable model; a config baseline wins; an unpriced one gives none.
  assert.deepEqual(baselineOf({}, 'claude-code', table), { agent: 'claude-code', model: 'claude-opus-5-5' })
  assert.deepEqual(baselineOf({ baseline: 'claude-haiku-4-5-20251001' }, 'codex', table), { agent: 'claude-code', model: 'claude-haiku-4-5-20251001' })
  assert.equal(baselineOf({}, 'grok', table), null)
  const opus = { agent: 'claude-code' as const, model: 'claude-opus-5-5' }

  const call = (model: string, request: number, agent: 'claude-code' | 'cursor' = 'claude-code') => ({ agent, model, inputTokens: 1_000_000, outputTokens: 100_000, request })
  // Haiku: $1 + $0.50 = $1.50; the same tokens on Opus: $5 + $2.50 = $7.50.
  const s = savingsOf([call('claude-haiku-4-5-20251001', 1), call('auto', 1, 'cursor')], opus, table)
  // 1.1M tokens, 80% of Opus's price unspent: 880K Opus tokens saved.
  assert.deepEqual(s, { actualUsd: 1.5, baselineUsd: 7.5, savedTokens: 880_000, unpriced: 1 })
  assert.equal(planSavingsText(s, opus), '~880K Opus 5.5 tokens saved (80%)')
  assert.equal(savingsText(s, opus), '~$6.00 less than Opus 5.5 (80%)')
  assert.equal(savingsText(s), '~$6.00 less (80%)')
  // A pricier model than the baseline shows as more.
  assert.equal(savingsText({ actualUsd: 2, baselineUsd: 1 }, opus), '~$1.00 more than Opus 5.5 (100%)')

  // Sent again right after: the first try still costs, but earns no baseline.
  resetSavings()
  const first = startRequest('fix the  login test')
  recordCall('claude-code', 'claude-haiku-4-5-20251001', { inputTokens: 1_000_000, outputTokens: 100_000 })
  startRequest('Fix the login test')
  recordCall('claude-code', 'claude-opus-5-5', { inputTokens: 1_000_000, outputTokens: 100_000 })
  const total = sessionSavings(opus, table).plan
  assert.deepEqual([total.actualUsd, total.baselineUsd], [9, 7.5]) // the cheap miss cost more overall
  assert.equal(sessionSavings(opus, table, first).plan.baselineUsd, 0)
  assert.equal(planSavingsText(total, opus), '~1.1M Opus 5.5 tokens more (20%)')
  // A call with no token counts is left out, not priced at zero.
  recordCall('claude-code', 'claude-haiku-4-5-20251001', undefined)
  assert.equal(sessionSavings(opus, table).plan.unpriced, 1)
  resetSavings()
})

test('savings: dollars only for API-key billing; subscriptions (and unknown billing) show plan tokens', () => {
  const table = parseModelTable({
    pricing: {
      anthropic: { 'claude-haiku-4-5-20251001': { inputPerM: 1, outputPerM: 5, tokensPerSec: 120 }, 'claude-opus-5': { inputPerM: 5, outputPerM: 25, tokensPerSec: 40 } },
      openai: { 'gpt-6-luna': { inputPerM: 0.1, outputPerM: 0.5, tokensPerSec: 140 } }
    }
  })!
  const opus = { agent: 'claude-code' as const, model: 'claude-opus-5-5' }
  resetSavings()
  startRequest('a')
  // Recorded before billing is known — sorted when totals are made.
  recordCall('claude-code', 'claude-haiku-4-5-20251001', { inputTokens: 20_000, outputTokens: 4_000 })
  recordCall('codex', 'gpt-6-luna', { inputTokens: 20_000, outputTokens: 4_000 })
  setBilling('claude-code', 'subscription')
  setBilling('codex', 'api')
  const s = sessionSavings(opus, table)
  const lines = bothSidesText(s, opus)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^~19K Opus 5\.5 tokens saved \(80%\)$/)
  assert.ok(!lines[0].includes('$'), 'no money on the plan side')
  assert.match(lines[1], /^~\$0\.\d\d less than Opus 5\.5 \(98%\)$/)
  // Unknown billing counts as plan.
  resetSavings()
  startRequest('b')
  recordCall('gemini', 'claude-haiku-4-5-20251001', { inputTokens: 1000, outputTokens: 0 })
  assert.equal(sessionSavings(opus, table).api.actualUsd, 0)
  resetSavings()
})

test('commandHints: every match while the command is typed, then just its format', () => {
  const specs = [
    { name: '/use', args: '<tool|auto>', description: 'every request on one tool' },
    { name: '/usage', args: '', description: 'x' },
    { name: '/model', args: '<id|auto>', description: 'pin a model' }
  ]
  const plain = (lines: string[]): string[] => lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''))
  const hints = (t: string, max?: number): string[] => plain(commandHints(t, specs, (s) => s, max))
  assert.deepEqual(hints('/us'), ['  /use <tool|auto>   every request on one tool', '  /usage             x'])
  assert.deepEqual(hints('/use '), ['  /use <tool|auto>   every request on one tool'])
  assert.deepEqual(hints('/use claude'), ['  /use <tool|auto>   every request on one tool'])
  assert.deepEqual(hints('/US'), hints('/us')) // case doesn't matter
  assert.deepEqual(hints('/'), hints('/', 8))
  assert.deepEqual(hints('/', 2), ['  /use <tool|auto>   every request on one tool', '  … 2 more — keep typing'])
  for (const t of ['', 'fix the test', '/nope', '/usex y', ' /use']) assert.deepEqual(hints(t), [], t)
})

test('Tab completion: commands while typed, then their values; the ghost is the rest of the first', () => {
  const specs = [
    { name: '/use', args: '<tool|auto>', description: '' },
    { name: '/usage', args: '', description: '' },
    { name: '/settings', args: '', description: '' },
    { name: '/shell', args: '<on|off>', description: '' }
  ]
  const values = { '/use': ['grok', 'claude', 'codex', 'auto'], '/shell': ['on', 'off'] }
  const c = (t: string): string[] => commandCompletions(t, specs, values)
  assert.deepEqual(c('/us'), ['/use', '/usage'])
  assert.deepEqual(c('/s'), ['/settings', '/shell'])
  // A whole command that takes values: its values, as the next Tabs.
  assert.deepEqual(c('/use'), ['/use grok', '/use claude', '/use codex', '/use auto'])
  assert.deepEqual(c('/use '), ['/use grok', '/use claude', '/use codex', '/use auto'])
  assert.deepEqual(c('/use c'), ['/use claude', '/use codex'])
  assert.deepEqual(c('/USE C'), ['/USE claude', '/USE codex'])
  assert.deepEqual(c('/usage'), ['/usage'])
  for (const t of ['', 'fix it', '/nope', '/use claude now', '/settings x']) assert.deepEqual(c(t), [], t)
  // Ghost: the rest of the first completion, only when it continues the text.
  assert.equal(ghostText('/u', c('/u')), 'se')
  assert.equal(ghostText('/use', c('/use')), ' grok')
  assert.equal(ghostText('/use c', c('/use c')), 'laude')
  assert.equal(ghostText('/usage', c('/usage')), '')
  assert.equal(ghostText('/use claude', ['/use codex']), '')
})


test('input: pasted newlines, blank lines and trailing breaks survive without submitting', () => {
  const decode = createKeyDecoder()
  const paste = '\x1b[200~first\r\n\r\nlast\r\n\x1b[201~'
  const keys = decode(paste + '\r')
  assert.equal(keys.length, 2)
  const state = editKey({ text: '', cursor: 0 }, keys[0])
  assert.equal(state.text, 'first\n\nlast\n')
  assert.equal(state.action, undefined)
  assert.equal(editKey(state, keys[1]).action, 'submit')
  assert.deepEqual(splitKeys('first\nlast\n'), ['first\nlast\n'])
  assert.equal(editKey({ text: '', cursor: 0 }, '\x1b[200~\n\x1b[201~').text, '\n')
})

test('input: bracketed pastes can span chunks and replace selected text', () => {
  const decode = createKeyDecoder()
  assert.deepEqual(decode('\x1b'), [])
  assert.deepEqual(decode('[20'), [])
  assert.deepEqual(decode('0~first\n'), [])
  assert.deepEqual(decode('last\n\x1b[20'), [])
  const [key] = decode('1~')
  assert.deepEqual(decode('\x1b'), [])
  assert.deepEqual(decode('', true), ['\x1b'])
  assert.deepEqual(editKey({ text: 'abc', cursor: 2, anchor: 1 }, key), { text: 'afirst\nlast\nc', cursor: 12 })
})

test('input: wraps to terminal width and maps cursor and mouse across rows', () => {
  const rows = wrapInput('abcdefghij\nxy\n', 4)
  assert.deepEqual(rows.map((r) => r.text), ['abcd', 'efgh', 'ij', 'xy', ''])
  assert.deepEqual(inputCursor(rows, 4), { row: 1, col: 0 })
  assert.deepEqual(inputCursor(rows, 12), { row: 3, col: 1 })
  assert.equal(inputOffset(rows[1], 2), 6)
  assert.deepEqual(wrapInput('abcdefghij', 6).map((r) => r.text), ['abcdef', 'ghij'])
  const full = wrapInput('abcd', 4)
  assert.deepEqual(inputCursor(full, 4), { row: 1, col: 0 })
  const wide = wrapInput('a\u65e5\u672cb', 4)
  assert.deepEqual(wide.map((r) => r.text), ['a\u65e5', '\u672cb'])
  assert.deepEqual(inputCursor(wide, 2), { row: 1, col: 0 })
  assert.equal(inputOffset(wide[0], 2), 1)
})


test('input box: renders pasted rows, reflows on resize, navigates and selects before submitting', async (t) => {
  const stdin = process.stdin
  const out = process.stdout
  const raw = Object.getOwnPropertyDescriptor(stdin, 'setRawMode')
  const columns = Object.getOwnPropertyDescriptor(out, 'columns')
  const height = Object.getOwnPropertyDescriptor(out, 'rows')
  let frame: InputOverlay | null = null
  let close: () => void = () => undefined
  Object.defineProperty(stdin, 'setRawMode', { configurable: true, value: () => stdin })
  Object.defineProperty(out, 'columns', { configurable: true, writable: true, value: 10 })
  Object.defineProperty(out, 'rows', { configurable: true, value: 24 })
  t.mock.method(stdin, 'resume', () => stdin)
  t.mock.method(stdin, 'pause', () => stdin)
  t.mock.method(out, 'write', () => true)
  try {
    const result = readInputBox({
      placeholder: 'Ask', history: [], status: () => 'status',
      overlay: (value) => { frame = value },
      onCloseReady: (value) => { close = value }
    })
    const current = (): InputOverlay => { assert.ok(frame); return frame }
    stdin.emit('data', Buffer.from('\x1b[200~abcdefghij\nxy\n\x1b[201~'))
    const plain = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    assert.deepEqual(current().lines.slice(1, 5).map(plain), ['\u276f abcdefg', '  hij', '  xy', '  '])
    assert.deepEqual(current().cursor, { row: 4, col: 2 })
    stdin.emit('data', Buffer.from('\x1b[A'))
    assert.deepEqual(current().cursor, { row: 3, col: 2 })
    out.columns = 8
    out.emit('resize')
    assert.deepEqual(current().lines.slice(1, 5).map(plain), ['\u276f abcde', '  fghij', '  xy', '  '])
    current().onMouse('down', 2, 4)
    assert.deepEqual(current().cursor, { row: 2, col: 4 })
    current().onMouse('drag', 3, 3)
    current().onMouse('up', 3, 3)
    stdin.emit('data', Buffer.from('\x1b[200~Z\nQ\x1b[201~'))
    stdin.emit('data', Buffer.from('\r'))
    assert.equal(await result, 'abcdefgZ\nQy\n')
    assert.equal(frame, null)
  } finally {
    close()
    t.mock.restoreAll()
    if (raw) Object.defineProperty(stdin, 'setRawMode', raw)
    else Reflect.deleteProperty(stdin, 'setRawMode')
    if (columns) Object.defineProperty(out, 'columns', columns)
    else Reflect.deleteProperty(out, 'columns')
    if (height) Object.defineProperty(out, 'rows', height)
    else Reflect.deleteProperty(out, 'rows')
  }
})

const runRequestFor = (over: Partial<AgentRunRequest>): AgentRunRequest => ({
  agent: 'claude-code', prompt: 'p', cwd: tmpdir(), mode: 'edit', allowShell: false, onText: () => undefined, onTool: () => undefined, ...over
})

test('cursor: no edit run without shell, since --force would allow commands', async () => {
  await assert.rejects(runAgent(runRequestFor({ agent: 'cursor' })), /shell commands are off/)
  assert.equal(shellBlock({ agent: 'cursor', mode: 'ask', allowShell: false }), null)
  assert.equal(shellBlock({ agent: 'cursor', mode: 'edit', allowShell: true }), null)
  assert.equal(shellBlock({ agent: 'codex', mode: 'edit', allowShell: false }), null)
  const args = (mode: 'ask' | 'edit', allowShell: boolean): string[] => invocationFor(runRequestFor({ agent: 'cursor', mode, allowShell }), tmpdir()).args
  assert.ok(args('edit', true).includes('--force'))
  assert.ok(!args('ask', true).includes('--force'))
})

test('a repo\'s own settings and hooks are used only when opted in', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'caspian-hooks-'))
  for (const projectSettings of [undefined, false]) {
    const run = invocationFor(runRequestFor({ cwd, projectSettings }), tmpdir())
    assert.equal(run.args[run.args.indexOf('--setting-sources') + 1], 'user')
    assert.equal(run.args[run.args.indexOf('--add-dir') + 1], cwd)
    assert.equal(run.env?.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, '1')
  }
  const trusted = invocationFor(runRequestFor({ cwd, projectSettings: true }), tmpdir())
  assert.ok(!trusted.args.includes('--setting-sources') && !trusted.args.includes('--add-dir'))

  // Gemini and Cursor have no flag for it, so a repo with such settings is off limits to them.
  const blocked = (agent: 'gemini' | 'cursor' | 'codex', projectSettings?: boolean) => !!repoConfigBlock({ agent, cwd: path.join(cwd, 'sub'), projectSettings })
  for (const dir of ['.git', 'sub', '.gemini', '.cursor']) await mkdir(path.join(cwd, dir))
  await writeFile(path.join(cwd, '.gemini', 'settings.json'), '{"theme":"dark"}')
  assert.equal(blocked('gemini'), false, 'plain preferences run nothing')
  assert.equal(blocked('cursor'), false)
  await writeFile(path.join(cwd, '.gemini', 'settings.json'), '{"hooks":{}}')
  await writeFile(path.join(cwd, '.cursor', 'hooks.json'), '{}')
  assert.equal(blocked('gemini'), true)
  assert.equal(blocked('cursor'), true)
  assert.equal(blocked('codex'), false)
  assert.equal(blocked('gemini', true), false)
  assert.equal(blocked('cursor', true), false)
})

test('claude: a repo .mcp.json is loaded only when opted in', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'caspian-mcp-'))
  await writeFile(path.join(cwd, '.mcp.json'), '{"mcpServers":{"x":{"command":"x"}}}')
  for (const projectMcp of [undefined, false]) {
    const args = invocationFor(runRequestFor({ cwd, projectMcp }), tmpdir()).args
    assert.ok(args.includes('--strict-mcp-config'))
    assert.ok(!args.includes('--mcp-config'))
    assert.equal(projectMcpFile({ agent: 'claude-code', cwd, projectMcp }), null)
  }
  const args = invocationFor(runRequestFor({ cwd, projectMcp: true }), tmpdir()).args
  assert.equal(args[args.indexOf('--mcp-config') + 1], path.join(cwd, '.mcp.json'))
  assert.equal(projectMcpFile({ agent: 'codex', cwd, projectMcp: true }), null)
})

test('model table: the bundled copy is the one the repository serves', () => {
  const read = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf-8')) as unknown
  assert.deepEqual(read('../../model-table.json'), read('../../../model-table.json'))
})
