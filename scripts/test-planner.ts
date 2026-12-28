// Module tests for task-based step planning (src/main/canvas/stepPlanner.ts).
// Run: npm run test:planner
import assert from 'node:assert/strict'
import {
  callOutputBudget,
  estimateBuildOutputTokens,
  packTasks,
  pagesForStep,
  parsePlannedTasks,
  type PlannedTask
} from '../src/main/canvas/stepPlanner'

let passed = 0
function test(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`PASS  ${name}`)
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  }
}

const big = { contextWindow: 1_000_000, maxOutputTokens: 128_000 } // e.g. Claude Sonnet 5
const small = { contextWindow: 128_000, maxOutputTokens: 8_000 } // an unlisted model's default
const t = (label: string, size: PlannedTask['size'], files?: string[]): PlannedTask => ({ label, scope: `Build ${label}.`, size, files })

test('a project that fits one call is built in ONE step, named for the project', () => {
  const steps = packTasks([t('Parcel list', 'M'), t('Balances', 'M'), t('Sign-up', 'S')], big, {
    inputTokens: 20_000,
    baseOutput: 5_000,
    wholeLabel: 'Building “Road Ledger”'
  })
  assert.equal(steps.length, 1)
  assert.equal(steps[0].label, 'Building “Road Ledger”')
  assert.equal(steps[0].tasks.length, 3)
})

test('a small-output model gets the same parts packed, in order, into several named steps', () => {
  const tasks = [t('Parcel list', 'M'), t('Balances', 'S'), t('Treasurer console', 'L'), t('Owner sign-up', 'S')]
  const steps = packTasks(tasks, small, { inputTokens: 20_000, baseOutput: 5_000, wholeLabel: 'x' })
  assert.ok(steps.length > 1)
  assert.deepEqual(steps.flatMap((s) => s.tasks.map((x) => x.label)), tasks.map((x) => x.label))
  assert.ok(steps.every((s) => s.maxTokens === callOutputBudget(small)))
  assert.ok(steps.every((s) => !s.label.startsWith('Building')))
})

test('input too big for the context window forces a split even when output would fit', () => {
  const steps = packTasks([t('A', 'S'), t('B', 'S')], big, { inputTokens: 900_000, wholeLabel: 'Change' })
  assert.equal(steps.length, 2)
})

test('output budget follows the model: capped for huge models, floored for tiny ones', () => {
  assert.equal(callOutputBudget(big), 64_000)
  assert.equal(callOutputBudget(small), 6_400)
  assert.equal(callOutputBudget({ contextWindow: 32_000, maxOutputTokens: 2_000 }), 4_000)
})

test('a change on a project too big for the context window sends only the pages it touches', () => {
  const step = { label: 'x', tasks: [t('Report page', 'M', ['reports.html'])], maxTokens: 8_000 }
  const files = { 'renderer.html': 60_000, 'reports.html': 20_000, 'admin.html': 50_000 }
  const whole = pagesForStep(step, files, big, 10_000)
  assert.deepEqual(whole, { files: ['renderer.html', 'reports.html', 'admin.html'], partial: false })
  const tight = pagesForStep(step, files, small, 10_000)
  assert.deepEqual(tight, { files: ['renderer.html', 'reports.html'], partial: true })
})

test('planner replies are parsed leniently and validated', () => {
  const reply = 'Here you go:\n```json\n[{"label":"Parcel list","scope":"Show parcels.","size":"L","files":["renderer.html","ghost.html"]},{"label":"","scope":"x"},{"label":"Balances","scope":"Owner balances.","size":"XL"}]\n```'
  const tasks = parsePlannedTasks(reply, ['renderer.html'])!
  assert.equal(tasks.length, 2)
  assert.deepEqual(tasks[0], { label: 'Parcel list', scope: 'Show parcels.', size: 'L', files: ['renderer.html'] })
  assert.equal(tasks[1].size, 'M')
  assert.equal(parsePlannedTasks('no json here'), null)
})

test('the pre-build estimate grows with the brief, within sane bounds', () => {
  assert.ok(estimateBuildOutputTokens(400) >= 8_000)
  assert.ok(estimateBuildOutputTokens(8_000) > estimateBuildOutputTokens(2_000))
  assert.ok(estimateBuildOutputTokens(10_000_000) <= 90_000)
})

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
