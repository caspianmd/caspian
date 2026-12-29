// The project context file's change-log check (src/main/canvas/canvasContext.ts).
// Run: npm run test:context
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyContextSummary, contextForPrompt, contextSummaryInputs, ensureContextText, recordCanvasEvent, validateContext } from '../src/main/canvas/canvasContext'

async function main(): Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'caspian-context-'))
  try {
    const blank = await ensureContextText(dir, 'A brief.', 'Test')
    assert.deepEqual(validateContext(blank), [])
    const withLine = (line: string): string => blank.replace(/(## Change log\n(?:<!--.*-->\n)?)/, `$1${line}\n`)
    const entry = (date: string): string => `- ${date} · applied · Initial version.`

    const accepted = [
      '2026-09-19', '2026-09-19 11:42', '2026-09-19 (UTC)', '2026-09-19 UTC', '2026-09-19 11:42 (UTC)', '2026-09-19 11:42 UTC',
      '2026-09-19 11:42Z', '2026-09-19 11:42 Z', '2026-09-19 11:42 (GMT)', '2026-09-19 11:42 UTC+5', '2026-09-19 11:42 (UTC+05:00)',
      '2026-09-19 11:42+05:00', '2026-09-19 11:42 -0700', '2026-09-19 11:42 (+05)', '2026-09-19 11:42 PKT', '2026-09-19 11:42 (PDT)'
    ]
    for (const date of accepted) {
      assert.notEqual(withLine(entry(date)), blank)
      assert.deepEqual(validateContext(withLine(entry(date))), [], `should accept ${date}`)
    }
    const rejected = [
      entry('2026-09-19 (soon)'), entry('2026-09-19 11:42 (UTC'), entry('2026-09-19 11:42 UTC)'), entry('19 Sep 2026'),
      '- 2026-09-19: Initial version.', '- 2026-09-19 (2): Initial version.', '- 2026-09-19 (UTC) · Initial version.'
    ]
    for (const line of rejected) {
      const found = validateContext(withLine(line))
      assert.equal(found.length, 1, `should warn about ${line}`)
      assert.equal(found[0].warning, true)
    }

    // Adding an entry keeps the ones written with a time zone.
    const file = path.join(dir, 'versions', 'context.md')
    const kept = entry('2026-09-19 11:42 (UTC)')
    writeFileSync(file, withLine(kept))
    assert.equal(await recordCanvasEvent(dir, 'asked', 'where is it?'), true)
    const after = readFileSync(file, 'utf-8')
    assert.ok(after.includes(kept))
    assert.ok(after.includes('· asked · where is it?'))
    // A line with no status doesn't stop updates: it is kept, warned about, read as "noted"
    // and sorted by its date.
    const loose = '- 2026-09-20 (2): Added weather.\n  and ports'
    writeFileSync(file, withLine([entry('2026-09-21'), loose, entry('2026-09-18')].join('\n')))
    const warned = validateContext(readFileSync(file, 'utf-8'))
    assert.deepEqual(warned.map((p) => p.warning), [true])
    assert.match(readFileSync(file, 'utf-8').split('\n')[warned[0].line! - 1], /Added weather/)
    assert.equal(await recordCanvasEvent(dir, 'applied', 'next change'), true)
    assert.equal(await applyContextSummary(dir, { decisions: '- keep it simple', state: '- works' }), true)
    const updated = readFileSync(file, 'utf-8')
    assert.ok(updated.includes(loose))
    assert.ok(updated.includes('- keep it simple'))
    assert.ok(updated.indexOf('2026-09-18') < updated.indexOf('2026-09-20'))
    assert.ok(updated.indexOf('2026-09-20') < updated.indexOf('2026-09-21'))
    assert.ok(updated.indexOf('2026-09-21') < updated.indexOf('next change'))
    const prompt = await contextForPrompt(dir)
    assert.ok(!prompt.includes('shown raw'))
    assert.match(prompt, /Also noted in the change history:\n\n- 2026-09-20 \(2\): Added weather\./)
    assert.ok((await contextSummaryInputs(dir))!.recentLog.some((l) => l.includes('Added weather')))

    console.log('Context checks passed: change-log time zones accepted, malformed lines flagged, entries kept.')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
