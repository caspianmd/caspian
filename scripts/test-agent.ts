// Module tests for the project agent (src/main/canvas/projectAgent.ts), driven by a scripted model.
// Run: npm run test:agent
import assert from 'node:assert/strict'
import {
  AgentToolsUnsupported,
  checkProject,
  compact,
  estimateAgentRun,
  runProjectAgent,
  type AgentMessage,
  type AgentTurn,
  type ProjectFiles,
  type RunTurn
} from '../src/main/canvas/projectAgent'
import { newBill } from '../cli/src/hostedEstimate'
import { meterRunCost, noteRunCall, noteRunCost, noteRunRejected } from '../src/main/canvas/runCost'

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`PASS  ${name}`)
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.stack : String(err)}`)
    process.exitCode = 1
  }
}

const MANIFEST = JSON.stringify({ id: 'x', name: 'X', capabilities: [] }, null, 2)
const HTML = `<!doctype html>
<html><body>
<h1>Hello</h1>
<button id="a">Save</button>
<button id="b">Save</button>
<script>
  const total = 1
  document.querySelector('h1').textContent = 'Hi'
</script>
</body></html>`

function project(extra: Record<string, string> = {}): ProjectFiles {
  return new Map(Object.entries({ 'canvas.json': MANIFEST, 'dist/renderer.html': HTML, ...extra }))
}

let callSeq = 0
const call = (name: string, args: Record<string, unknown>): AgentTurn['toolCalls'][number] => ({
  id: `c${++callSeq}`,
  name,
  arguments: JSON.stringify(args)
})

/** A model that plays back `turns`, recording what it was shown before each. */
function scripted(turns: AgentTurn['toolCalls'][]): { runTurn: RunTurn; seen: AgentMessage[][] } {
  const seen: AgentMessage[][] = []
  let i = 0
  const runTurn: RunTurn = async (messages) => {
    seen.push(messages.map((m) => ({ ...m })))
    const toolCalls = turns[i++] ?? []
    return { text: '', toolCalls, truncated: false }
  }
  return { runTurn, seen }
}

const base = {
  system: 'sys',
  task: 'task',
  validateManifest: (json: Record<string, unknown>): void => {
    if (!Array.isArray(json.capabilities)) throw new Error('capabilities must be an array')
  },
  contextWindowTokens: 200_000,
  maxTokensPerTurn: 8_000
}

/** The tool result the model saw for call `id` on a later turn. */
function resultOf(seen: AgentMessage[][], id: string): string {
  for (const turn of seen) {
    const m = turn.find((x) => x.role === 'tool' && x.tool_call_id === id)
    if (m) return m.content as string
  }
  throw new Error(`no result for ${id}`)
}

async function main(): Promise<void> {
  await test('edits must follow a read, match exactly once, and failures come back as errors', async () => {
    const editBeforeRead = call('edit_file', { path: 'dist/renderer.html', old_string: 'Hello', new_string: 'Howdy' })
    const read = call('read_file', { path: 'dist/renderer.html' })
    const ambiguous = call('edit_file', { path: 'dist/renderer.html', old_string: 'Save', new_string: 'Store' })
    const missing = call('edit_file', { path: 'dist/renderer.html', old_string: '<h2>Hello</h2>', new_string: 'x' })
    const good = call('edit_file', { path: 'dist/renderer.html', old_string: '<h1>Hello</h1>', new_string: '<h1>Howdy</h1>' })
    const finish = call('finish', { summary: 'Renamed the heading.' })
    const { runTurn, seen } = scripted([[editBeforeRead], [read], [ambiguous, missing, good], [finish], []])
    const r = await runProjectAgent({ ...base, runTurn, files: project() })
    assert.match(resultOf(seen, editBeforeRead.id), /read .* before editing/)
    assert.match(resultOf(seen, read.id), /^1\t<!doctype html>/)
    assert.match(resultOf(seen, ambiguous.id), /occurs 2 times in dist\/renderer.html \(lines 4, 5\)/)
    assert.match(resultOf(seen, missing.id), /not found/)
    assert.match(resultOf(seen, good.id), /Edited dist\/renderer.html at line 3/)
    assert.equal(r.summary, 'Renamed the heading.')
    assert.deepEqual([...r.changed], ['dist/renderer.html'])
    assert.ok(r.files.get('dist/renderer.html')!.includes('<h1>Howdy</h1>'))
  })

  await test('finish is refused while check_project finds a syntax error, then accepted once fixed', async () => {
    const read = call('read_file', { path: 'dist/renderer.html' })
    const breakIt = call('edit_file', { path: 'dist/renderer.html', old_string: 'const total = 1', new_string: 'const total = (1' })
    const finish1 = call('finish', { summary: 'done' })
    const fix = call('edit_file', { path: 'dist/renderer.html', old_string: 'const total = (1', new_string: 'const total = 2' })
    const finish2 = call('finish', { summary: 'Set the total.' })
    const { runTurn, seen } = scripted([[read, breakIt], [finish1], [fix], [finish2]])
    const r = await runProjectAgent({ ...base, runTurn, files: project() })
    assert.match(resultOf(seen, finish1.id), /Not finished[\s\S]*Syntax error in a <script> of dist\/renderer.html:8: Unexpected identifier/)
    assert.equal(r.summary, 'Set the total.')
    assert.deepEqual(r.unresolved, [])
  })

  await test('a model that never uses the tools is reported as unsupported (the caller falls back)', async () => {
    const runTurn: RunTurn = async () => ({ text: '===CANVAS_JSON===\n{}', toolCalls: [], truncated: false })
    await assert.rejects(runProjectAgent({ ...base, runTurn, files: project() }), AgentToolsUnsupported)
  })

  await test('write_file: only allowed paths, existing files must be read first, and new pages must be listed', async () => {
    const bad = call('write_file', { path: 'src/app.js', content: 'x' })
    const overwrite = call('write_file', { path: 'canvas.json', content: '{}' })
    const page = call('write_file', { path: 'dist/report.html', content: '<p>Report</p>' })
    const check = call('check_project', {})
    const readOnlyEdit = call('write_file', { path: 'dist/lib.js', content: 'y' })
    const { runTurn, seen } = scripted([[bad, overwrite, page, check, readOnlyEdit], []])
    const files = project({ 'dist/lib.js': 'export const a = 1' })
    const r = await runProjectAgent({ ...base, runTurn, files, readOnly: new Set(['dist/lib.js']), maxTurns: 2 })
    assert.match(resultOf(seen, bad.id), /isn't a file you can write/)
    assert.match(resultOf(seen, overwrite.id), /already exists — read it first/)
    assert.match(resultOf(seen, page.id), /Created dist\/report.html/)
    assert.match(resultOf(seen, check.id), /dist\/report.html isn't listed in canvas.json "pages"/)
    assert.match(resultOf(seen, readOnlyEdit.id), /read-only/)
    assert.match(r.summary, /Stopped before finishing/)
    assert.ok(r.changed.has('dist/report.html'))
  })

  await test('search finds lines across files; read_file pages long files', async () => {
    const long = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n')
    const search = call('search', { pattern: 'save', ignore_case: true })
    const read = call('read_file', { path: 'dist/long.html' })
    const read2 = call('read_file', { path: 'dist/long.html', offset: 990, limit: 5 })
    const { runTurn, seen } = scripted([[search, read, read2], []])
    await runProjectAgent({ ...base, runTurn, files: project({ 'dist/long.html': long }), maxTurns: 2 }).catch(() => undefined)
    assert.equal(resultOf(seen, search.id), 'dist/renderer.html:4: <button id="a">Save</button>\ndist/renderer.html:5: <button id="b">Save</button>')
    assert.match(resultOf(seen, read.id), /lines 1-800 of 1000 — pass offset 801/)
    assert.equal(resultOf(seen, read2.id), '990\tline 990\n991\tline 991\n992\tline 992\n993\tline 993\n994\tline 994\n(lines 990-994 of 1000 — pass offset 995 to read on)')
  })

  await test('compaction clears old tool output first and keeps recent turns', () => {
    const big = 'x'.repeat(10_000)
    const messages: AgentMessage[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' }
    ]
    for (let i = 0; i < 12; i++) {
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id: `r${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] })
      messages.push({ role: 'tool', tool_call_id: `r${i}`, content: big })
    }
    compact(messages, 20_000) // limit: 20k tokens * 4 chars * 0.5 = 40k chars; we hold 120k
    const cleared = messages.filter((m) => m.role === 'tool' && m.content.startsWith('[Output cleared'))
    assert.ok(cleared.length >= 8, `cleared ${cleared.length}`)
    assert.equal(messages[messages.length - 1].content, big)
    assert.equal(messages[messages.length - 3].content, big)
  })

  await test('check_project: backend capability and files must agree; package.json and index.js must parse', () => {
    const files = project({
      'canvas.json': JSON.stringify({ capabilities: ['backend'] }),
      'backend/index.js': 'caspian.handle("x", async () => {',
      'backend/package.json': '{ nope'
    })
    const problems = checkProject(files, () => undefined)
    assert.ok(problems.some((p) => p.startsWith('backend/package.json:')), problems.join('\n'))
    assert.ok(problems.some((p) => p.startsWith('Syntax error in backend/index.js')), problems.join('\n'))
    const noCap = checkProject(project({ 'backend/main.py': 'x' }), () => undefined)
    assert.ok(noCap.some((p) => p.includes('"backend" isn\'t in canvas.json capabilities')), noCap.join('\n'))
    assert.deepEqual(checkProject(project(), () => undefined), [])
  })

  await test('the runtime check runs only after the static checks pass, and blocks finish until fixed', async () => {
    let runs = 0
    const runtimeCheck = async (files: ProjectFiles): Promise<string[]> => {
      runs++
      return files.get('dist/renderer.html')!.includes('Hi') ? ['dist/renderer.html: Uncaught TypeError: x is not a function'] : []
    }
    const read = call('read_file', { path: 'dist/renderer.html' })
    const check = call('check_project', {})
    const finish1 = call('finish', { summary: 'done' })
    const fix = call('edit_file', { path: 'dist/renderer.html', old_string: "'Hi'", new_string: "'Hey'" })
    const finish2 = call('finish', { summary: 'Fixed the greeting.' })
    const { runTurn, seen } = scripted([[read, check], [finish1], [fix], [finish2]])
    const r = await runProjectAgent({ ...base, runTurn, files: project(), runtimeCheck })
    assert.match(resultOf(seen, check.id), /Uncaught TypeError/)
    assert.match(resultOf(seen, finish1.id), /Not finished/)
    assert.equal(r.summary, 'Fixed the greeting.')
    assert.equal(runs, 2)

    // A static problem is reported without running the pages.
    runs = 0
    const broken = project({ 'canvas.json': '{ nope' })
    const check2 = call('check_project', {})
    const s2 = scripted([[check2], []])
    await runProjectAgent({ ...base, runTurn: s2.runTurn, files: broken, runtimeCheck, maxTurns: 2 }).catch(() => undefined)
    assert.match(resultOf(s2.seen, check2.id), /canvas.json/)
    assert.equal(runs, 0)
  })

  await test('minified files: read_file cuts long lines, search shows the text around a match, edits still apply', async () => {
    const min = `"use strict";(()=>{${'var a=1;'.repeat(600)}function greet(){return"hello there"}${'var b=2;'.repeat(600)}})();`
    const read = call('read_file', { path: 'dist/app.js' })
    const search = call('search', { pattern: 'hello there' })
    const edit = call('edit_file', { path: 'dist/app.js', old_string: 'return"hello there"', new_string: 'return"hi there"' })
    const check = call('check_project', {})
    const { runTurn, seen } = scripted([[read, search, edit, check], []])
    const r = await runProjectAgent({ ...base, runTurn, files: project({ 'dist/app.js': min }), maxTurns: 2 })
    assert.match(resultOf(seen, read.id), /line cut at 2000 of \d+ chars/)
    const hit = resultOf(seen, search.id)
    assert.match(hit, /^dist\/app.js:1: ….*function greet\(\)\{return"hello there"\}.*…$/)
    assert.ok(hit.length < 400, `search line is ${hit.length} chars`)
    assert.match(resultOf(seen, edit.id), /Edited dist\/app.js/)
    assert.equal(resultOf(seen, check.id), 'No problems found.')
    assert.ok(r.files.get('dist/app.js')!.includes('return"hi there"'))
  })

  await test('check_project syntax-checks dist scripts (skipping modules) and dist JSON', () => {
    const problems = checkProject(
      project({ 'dist/app.js': 'function (', 'dist/mod.js': 'export const a = 1', 'dist/data.json': '{ bad' }),
      () => undefined
    )
    assert.ok(problems.some((p) => p.startsWith('Syntax error in dist/app.js')), problems.join('\n'))
    assert.ok(!problems.some((p) => p.includes('mod.js')), problems.join('\n'))
    assert.ok(problems.some((p) => p.startsWith('dist/data.json:')), problems.join('\n'))
  })

  await test('estimateAgentRun: a change is a few short turns; history stops growing past compaction', () => {
    const change = estimateAgentRun({ kind: 'change', fixedInputTokens: 20_000, readTokens: 6_000, outputTokens: 3_000, contextWindowTokens: 1_000_000 })
    assert.equal(change.turns, 7)
    assert.ok(change.inputTokens > 7 * 20_000 && change.inputTokens < 7 * 30_000, String(change.inputTokens))
    const build = estimateAgentRun({ kind: 'build', fixedInputTokens: 20_000, readTokens: 12_000, outputTokens: 40_000, contextWindowTokens: 1_000_000 })
    assert.equal(build.turns, 24)
    assert.ok(build.outputTokens >= 40_000)
    // A small window: the per-turn history is capped at half of it, so input grows linearly.
    const small = estimateAgentRun({ kind: 'build', fixedInputTokens: 10_000, readTokens: 200_000, outputTokens: 200_000, contextWindowTokens: 40_000 })
    assert.ok(small.inputTokens <= small.turns * (10_000 + 20_000), String(small.inputTokens))
  })

  await test('a run’s OpenRouter cost is summed, survives a failure, and overlapping runs stay apart', async () => {
    const spend = async (costs: unknown[], fail = false) => {
      const bill = newBill()
      await meterRunCost(bill, async () => {
        for (const c of costs) {
          noteRunCall()
          await new Promise((r) => setTimeout(r, 1))
          if (c === 'refused') noteRunRejected()
          else noteRunCost(c)
        }
        if (fail) throw new Error('stopped')
      }).catch(() => undefined)
      return bill
    }
    const [a, b, partial] = await Promise.all([spend([0.01, 0.02, 'refused']), spend([0.5], true), spend([0.1, undefined], true)])
    assert.deepEqual([a.usd.toFixed(2), a.reported, a.open], ['0.03', 2, 0])
    assert.deepEqual([b.usd, b.reported, b.open], [0.5, 1, 0])
    assert.deepEqual([partial.usd, partial.reported, partial.open], [0.1, 1, 1])
  })

  console.log(`\n${passed} passed`)
}

void main()
