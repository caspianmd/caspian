import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { cleanLines, collapseRepeats, compactOutput, groupSimilar, isTestRun, mainProgram, runCompact, shouldWrap, truncate } from '../src/compact.js'

const PUSH = `Enumerating objects: 15, done.
Counting objects: 100% (15/15), done.
Delta compression using up to 12 threads
Compressing objects: 100% (8/8), done.
Writing objects: 100% (8/8), 1.20 KiB | 1.20 MiB/s, done.
Total 8 (delta 6), reused 0 (delta 0), pack-reused 0
remote: Resolving deltas: 100% (6/6), completed with 6 local objects.
To https://github.com/caspianmd/caspian.git
   e088789..4f2a1b3  main -> main
`

test('git push that worked is one line', () => {
  assert.deepEqual(compactOutput('git push', PUSH, 0), { text: 'ok main', lossy: false })
  assert.equal(compactOutput('git push origin v1.2.3', 'To x\n * [new tag]         v1.2.3 -> v1.2.3\n', 0).text, 'ok v1.2.3')
  assert.equal(compactOutput('git push', 'Everything up-to-date\n', 0).text, 'ok (up to date)')
})

test('git push that failed keeps the reason, drops the progress', () => {
  const out = `To https://github.com/x/y.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://github.com/x/y.git'\nhint: Updates were rejected because the remote contains work that you do not have locally.\n`
  const c = compactOutput('git push', `Enumerating objects: 5, done.\n${out}`, 1)
  assert.match(c.text, /\[rejected\]/)
  assert.match(c.text, /hint: Updates were rejected/)
  assert.doesNotMatch(c.text, /Enumerating/)
})

const NODE_TEST_FAIL = [
  ...Array.from({ length: 13 }, (_, i) => `✔ case ${i + 1} works (0.${i}ms)`),
  '✖ parses the header (1.2ms)',
  '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
  "  'a' !== 'b'",
  '✖ routes to the fast model (0.8ms)',
  '  AssertionError: expected haiku, got opus',
  'ℹ tests 15',
  'ℹ suites 0',
  'ℹ pass 13',
  'ℹ fail 2',
  'ℹ cancelled 0',
  'ℹ duration_ms 278.2'
].join('\n')

test('failing tests: only the failures and the totals', () => {
  const c = compactOutput('npm test', NODE_TEST_FAIL, 1)
  assert.doesNotMatch(c.text, /✔/)
  assert.match(c.text, /✖ parses the header/)
  assert.match(c.text, /expected haiku, got opus/)
  assert.match(c.text, /ℹ fail 2/)
  assert.doesNotMatch(c.text, /cancelled 0|duration_ms/)
  assert.ok(c.lossy)
})

test('passing tests: just the totals', () => {
  const out = NODE_TEST_FAIL.replace(/✖.*\n(  .*\n)*/g, '').replace('ℹ fail 2', 'ℹ fail 0').replace('ℹ pass 13', 'ℹ pass 15')
  assert.equal(compactOutput('npm test', out, 0).text, 'ℹ tests 15\nℹ pass 15')
  assert.equal(compactOutput('pytest', 'collected 3 items\n\ntests/test_a.py ...\n\n===== 3 passed in 0.02s =====\n', 0).text, '===== 3 passed in 0.02s =====')
})

test('ls -l: names only, directories marked', () => {
  const out = `total 24\ndrwxr-xr-x  5 me  staff   160 Oct  7 10:00 .\ndrwxr-xr-x 12 me  staff   384 Oct  7 09:00 ..\ndrwxr-xr-x  3 me  staff    96 Oct  7 10:00 src\n-rw-r--r--  1 me  staff  1234 Oct  7 10:00 package.json\n`
  assert.equal(compactOutput('ls -la', out, 0).text, 'src/\npackage.json')
})

test('grep: grouped by file, a few hits each', () => {
  const hits = Array.from({ length: 12 }, (_, i) => `src/a.ts:${i + 1}:  const x${i} = 1`).join('\n')
  const c = compactOutput('grep -rn x src', `${hits}\nsrc/b.ts:4:x()\n`, 0)
  assert.equal(c.text.split('\n')[0], 'src/a.ts')
  assert.match(c.text, /  1: const x0 = 1/)
  assert.match(c.text, /… \+4 more\nsrc\/b\.ts\n  4: x\(\)/)
  assert.ok(c.lossy)
})

test('git status: the "(use git …)" hints go', () => {
  const out = `On branch main\nChanges not staged for commit:\n  (use "git add <file>..." to update what will be committed)\n  (use "git restore <file>..." to discard changes in working directory)\n\tmodified:   src/cli.ts\n`
  assert.equal(compactOutput('git status', out, 0).text, 'On branch main\nChanges not staged for commit:\n\tmodified:   src/cli.ts')
})

test('npm install: deprecations and funding go', () => {
  const out = `npm WARN deprecated inflight@1.0.6: leaks memory\n\nadded 212 packages, and audited 213 packages in 4s\n\n38 packages are looking for funding\n  run \`npm fund\` for details\n\nfound 0 vulnerabilities\n`
  assert.equal(compactOutput('npm install', out, 0).text, 'added 212 packages, and audited 213 packages in 4s\n\nfound 0 vulnerabilities')
})

test('the building blocks: colours, \\r progress, repeats, similar lines, truncation', () => {
  assert.deepEqual(cleanLines('\x1b[32mok\x1b[0m\r\nloading 10%\rloading 100%\n\n'), ['ok', 'loading 100%'])
  assert.deepEqual(collapseRepeats(['a', 'a', 'a', 'b']), ['a  (×3)', 'b'])
  const g = groupSimilar(['start', ...Array.from({ length: 7 }, (_, i) => `fetched chunk ${i} of 7`), 'end'])
  assert.deepEqual(g.lines, ['start', 'fetched chunk 0 of 7', 'fetched chunk 1 of 7', '  … +5 similar lines', 'end'])
  const t = truncate(Array.from({ length: 300 }, (_, i) => `line ${i}`))
  assert.equal(t.lines.length, 101)
  assert.match(t.lines[50], /… 200 lines omitted …/)
})

test('which commands get wrapped', () => {
  assert.equal(mainProgram('cd src && FOO=1 git status'), 'git')
  for (const c of ['git push', 'npm test', 'cd cli && npm test', 'ls -la', 'rg foo src', 'npm test 2>&1', 'pytest -x']) assert.ok(shouldWrap(c), c)
  for (const c of ['cat a.txt', 'npm run dev', 'npm test > out.txt', 'git log | head -5', 'npm start', 'sleep 5 & git status', 'npm test || exit 1', 'vitest --watch'])
    assert.ok(!shouldWrap(c), c)
})

test('runCompact: raw output kept only on failure or loss, exit code passed through', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'caspian-raw-'))
  const b64 = (s: string): string => Buffer.from(s).toString('base64')

  const ok = path.join(dir, 'ok.log')
  await writeFile(ok, PUSH)
  assert.deepEqual(await runCompact(ok, '0', b64('git push')), { text: 'ok main', code: 0 })
  await assert.rejects(readFile(ok))

  const bad = path.join(dir, 'bad.log')
  await writeFile(bad, NODE_TEST_FAIL)
  const r = await runCompact(bad, '1', b64('npm test'))
  assert.equal(r.code, 1)
  assert.match(r.text, /\[exit 1 · full output, 24 lines: .*bad\.log\]$/)
  assert.equal(await readFile(bad, 'utf-8'), NODE_TEST_FAIL)

  // Nothing left out: just the exit code, no copy of the same text.
  const short = path.join(dir, 'short.log')
  await writeFile(short, "error: pathspec 'x' did not match any file(s) known to git\n")
  assert.deepEqual(await runCompact(short, '1', b64('git checkout x')), {
    text: "error: pathspec 'x' did not match any file(s) known to git\n[exit 1]",
    code: 1
  })
  await assert.rejects(readFile(short))
})

test('only a real test-runner command counts as a test run', () => {
  for (const c of [
    'npm test', 'npm t', 'npm run test:unit', 'npm --prefix cli test', 'pnpm test', 'yarn test', 'bun test', 'cd cli && npm test 2>&1',
    'CI=1 npm test', 'npx jest', 'npx --yes vitest run', 'npx mocha', 'pytest -x', 'python -m pytest', 'go test ./...', 'cargo test',
    'dotnet test', 'mvn -q test', './gradlew :app:test', 'bundle exec rspec', 'rspec', 'vendor/bin/phpunit'
  ]) assert.ok(isTestRun(c), c)
  for (const c of [
    'cat test/config.json', 'ls test', 'grep -rn test src', 'git log --grep test', 'npm install jest', 'npm run build', 'echo pytest',
    'go build ./test', 'npm test | tee log', 'npm run build && npm test', 'cat test.log; npm test', 'python -c "import pytest"'
  ]) assert.ok(!isTestRun(c), c)
})

test('commands that only mention "test" keep their real output', () => {
  const config = '{\n  "retries": 2\n}'
  assert.equal(compactOutput('cat test/config.json', config, 0).text, config)
  assert.equal(compactOutput('ls test', 'config.json\nhelpers.ts', 0).text, 'config.json\nhelpers.ts')
  assert.match(compactOutput('grep -rn test src', "src/a.ts:3:run('test')\n", 0).text, /3: run\('test'\)/)
})

test('a test command whose output has no results is left as it is', () => {
  const out = 'no test specified\nwarning: nothing ran'
  assert.deepEqual(compactOutput('npm test', out, 0), { text: out, lossy: false })
})

test('a real test run, passing and failing, in both node reporters', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'caspian-run-'))
  const file = path.join(dir, 'sample.test.mjs')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT // otherwise the child reports to this runner instead of printing
  const run = async (expected: number, reporter: string): Promise<{ out: string; code: number }> => {
    await writeFile(file, `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nconsole.log('setup noise')\ntest('adds', () => assert.equal(1 + 1, ${expected}))\n`)
    const r = spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, file], { encoding: 'utf-8', env })
    return { out: r.stdout + r.stderr, code: r.status ?? 1 }
  }
  for (const reporter of ['spec', 'tap']) {
    const good = await run(2, reporter)
    assert.equal(good.code, 0, good.out)
    const passed = compactOutput('npm test', good.out, good.code)
    assert.match(passed.text, /pass 1$/m)
    assert.doesNotMatch(passed.text, /setup noise/)
    assert.ok(passed.lossy, 'lines were dropped, so the raw log must be kept')

    const bad = await run(3, reporter)
    assert.equal(bad.code, 1, bad.out)
    const failed = compactOutput('npm test', bad.out, bad.code)
    assert.match(failed.text, /adds/)
    assert.match(failed.text, /fail 1$/m)
    assert.match(failed.text, /2 !== 3/)
  }
})
