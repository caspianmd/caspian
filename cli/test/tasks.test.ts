import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { describeSchedule, nextCron, nextRun, parseClock, parseDuration, parseWhen, scheduleFromFlags, scheduleFromWhen } from '../src/schedule.js'
import { macPlistXml, vbsScript, windowsTaskXml, withCronLine, wrapperScript } from '../src/scheduler.js'
import { splitArgs } from '../src/taskCommands.js'
import { addTask, claimRun, findTask, parseLink, sameLink, readRuns, readTasks, recordRun, runningOf, summaryOf, tick, titleFrom, type Task } from '../src/tasks.js'

// Mon 19 Oct 2026, 10:30 local time.
const NOW = new Date(2026, 9, 19, 10, 30)
const local = (y: number, mo: number, d: number, h: number, mi: number): string => new Date(y, mo - 1, d, h, mi).toISOString()

test('parseDuration and parseClock', () => {
  assert.equal(parseDuration('30m'), 30)
  assert.equal(parseDuration('2h'), 120)
  assert.equal(parseDuration('1d'), 1440)
  assert.equal(parseDuration('90 minutes'), 90)
  assert.equal(parseDuration('soon'), null)
  assert.deepEqual(parseClock('09:00'), { hour: 9, minute: 0 })
  assert.deepEqual(parseClock('9:30pm'), { hour: 21, minute: 30 })
  assert.deepEqual(parseClock('12am'), { hour: 0, minute: 0 })
  assert.equal(parseClock('25:00'), null)
})

test('parseWhen: relative, clock, day names and dates', () => {
  assert.equal(parseWhen('in 2h', NOW)?.toISOString(), local(2026, 10, 19, 12, 30))
  assert.equal(parseWhen('9am', NOW)?.toISOString(), local(2026, 10, 20, 9, 0)) // passed today → tomorrow
  assert.equal(parseWhen('17:00', NOW)?.toISOString(), local(2026, 10, 19, 17, 0))
  assert.equal(parseWhen('tomorrow 8:15', NOW)?.toISOString(), local(2026, 10, 20, 8, 15))
  assert.equal(parseWhen('fri 17:00', NOW)?.toISOString(), local(2026, 10, 23, 17, 0))
  assert.equal(parseWhen('mon 9am', NOW)?.toISOString(), local(2026, 10, 26, 9, 0)) // today's has passed
  assert.equal(parseWhen('2026-11-02 14:00', NOW)?.toISOString(), local(2026, 11, 2, 14, 0))
  assert.equal(parseWhen('whenever', NOW), null)
})

test('nextCron: steps, ranges, names, and day-of-month OR day-of-week', () => {
  assert.equal(nextCron('*/15 * * * *', NOW)?.toISOString(), local(2026, 10, 19, 10, 45))
  assert.equal(nextCron('0 9 * * 1-5', NOW)?.toISOString(), local(2026, 10, 20, 9, 0))
  assert.equal(nextCron('0 9 * * sat', NOW)?.toISOString(), local(2026, 10, 24, 9, 0))
  assert.equal(nextCron('0 0 1 * *', NOW)?.toISOString(), local(2026, 11, 1, 0, 0))
  // Both day fields given: the 25th or a Wednesday, whichever comes first.
  assert.equal(nextCron('0 6 25 * wed', NOW)?.toISOString(), local(2026, 10, 21, 6, 0))
  assert.equal(nextCron('0 6 30 2 *', NOW), null) // never
  assert.throws(() => nextCron('0 9 * *', NOW), /five fields/)
  assert.throws(() => nextCron('61 * * * *', NOW), /out of range/)
})

test('scheduleFromFlags: one schedule, read into its kind; nextRun and describeSchedule', () => {
  assert.equal(scheduleFromFlags({}, NOW), null)
  const daily = scheduleFromFlags({ daily: '9am' }, NOW)!
  assert.deepEqual(daily, { kind: 'cron', expr: '0 9 * * *' })
  assert.equal(describeSchedule(daily), 'daily 09:00')
  assert.equal(describeSchedule(scheduleFromFlags({ weekdays: '18:30' }, NOW)), 'weekdays 18:30')
  assert.equal(describeSchedule(scheduleFromFlags({ weekly: 'mon 07:00' }, NOW)), 'Mondays 07:00')
  const every = scheduleFromFlags({ every: '2h' }, NOW)!
  assert.equal(describeSchedule(every), 'every 2h')
  // Keeps its rhythm: 5h after the start, the next is at 6h, not 7h.
  assert.equal(nextRun(every, new Date(NOW.getTime() + 5 * 3600_000))?.toISOString(), new Date(NOW.getTime() + 6 * 3600_000).toISOString())
  const once = scheduleFromFlags({ at: 'in 1h' }, NOW)!
  assert.equal(once.kind, 'at')
  assert.equal(nextRun(once, new Date(NOW.getTime() + 2 * 3600_000)), null)
  assert.throws(() => scheduleFromFlags({ daily: '9am', every: '1h' }, NOW), /Pick one/)
  assert.throws(() => scheduleFromFlags({ every: '1m' }, NOW), /at least 5m/)
  assert.throws(() => scheduleFromFlags({ cron: 'nope' }, NOW), /five fields/)
})

test('splitArgs, titleFrom and summaryOf', () => {
  assert.deepEqual(splitArgs('add "check the deps" --daily 9am --title \'Dep check\''), ['add', 'check the deps', '--daily', '9am', '--title', 'Dep check'])
  assert.equal(titleFrom('fix the build'), 'fix the build')
  assert.ok(titleFrom('a'.repeat(30) + ' ' + 'b'.repeat(40)).endsWith('…'))
  assert.equal(summaryOf('\n## Report\nAll good.'), 'Report')
})

const base = (cwd: string): Omit<Task, 'id' | 'createdAt' | 'nextRunAt' | 'status' | 'scheduleText'> => ({
  title: 't',
  request: 'r',
  cwd,
  schedule: null,
  edits: false,
  shell: false,
  timeoutMinutes: 30,
  notify: false
})

test('tasks store: add, find, record a run; a one-off is done once it has run', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-tasks-'))
  const backlog = await addTask({ ...base(home), title: 'Weekly report' }, NOW, home)
  const once = await addTask({ ...base(home), schedule: { kind: 'at', at: local(2026, 10, 19, 11, 0) } }, NOW, home)
  assert.equal(backlog.nextRunAt, null)
  assert.equal(once.nextRunAt, local(2026, 10, 19, 11, 0))
  const tasks = await readTasks(home)
  assert.equal(findTask(tasks, backlog.id.slice(0, 4)).id, backlog.id)
  assert.equal(findTask(tasks, 'weekly report').id, backlog.id)
  assert.throws(() => findTask(tasks, 'zzz'), /No task/)
  await recordRun({ id: 'r1', taskId: once.id, trigger: 'schedule', start: NOW.toISOString(), end: NOW.toISOString(), status: 'ok', files: [], answer: 'Fine.', summary: 'Fine.' }, home)
  assert.equal((await readRuns(once.id, home)).length, 1)
  const after = findTask(await readTasks(home), once.id)
  assert.equal(after.status, 'done')
  assert.equal(after.lastRun?.status, 'ok')
})

test('tick: starts what is due once, moves its next run on, skips running and paused tasks', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-tick-'))
  const due = await addTask({ ...base(home), schedule: { kind: 'cron', expr: '0 9 * * *' } }, new Date(2026, 9, 18, 10, 0), home) // next: 19 Oct 09:00
  const later = await addTask({ ...base(home), schedule: { kind: 'cron', expr: '0 12 * * *' } }, NOW, home)
  const busy = await addTask({ ...base(home), schedule: { kind: 'every', minutes: 5, from: local(2026, 10, 19, 9, 0) } }, new Date(2026, 9, 19, 9, 0), home)
  const release = await claimRun(busy.id, 'run-x', home)
  assert.ok(release)
  assert.equal(await claimRun(busy.id, 'run-y', home), null) // one run at a time
  const started: string[] = []
  assert.deepEqual(await tick(NOW, (t) => started.push(t.id), home), [due.id])
  assert.deepEqual(started, [due.id])
  // A missed slot runs once; the next is worked out from now.
  assert.equal(findTask(await readTasks(home), due.id).nextRunAt, local(2026, 10, 20, 9, 0))
  assert.deepEqual(await tick(NOW, () => undefined, home), [])
  assert.equal(findTask(await readTasks(home), later.id).nextRunAt, local(2026, 10, 19, 12, 0))
  await release!()
  assert.equal(await runningOf(busy.id, home), null)
  assert.ok(await fs.stat(path.join(home, 'tasks', 'heartbeat')))
})

test('runningOf: a dead process\'s lock is cleared', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-lock-'))
  const file = path.join(home, 'tasks', 'running', 'abc.json')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ pid: 2 ** 22 + 12345, runId: 'r', start: NOW.toISOString() }))
  assert.equal(await runningOf('abc', home), null)
  await assert.rejects(fs.access(file))
})

test('scheduler files: the wrapper carries PATH and the runtime; crontab keeps other lines', () => {
  const sh = wrapperScript({ execPath: '/opt/Caspian', script: "/a b/cli.js", pathEnv: "/usr/bin:/it's", bundled: true, log: '/l.log' }, 'linux')
  assert.match(sh, /export PATH='\/usr\/bin:\/it'\\''s'/)
  assert.match(sh, /export ELECTRON_RUN_AS_NODE=1/)
  assert.match(sh, /exec '\/opt\/Caspian' '\/a b\/cli.js' tasks tick >> '\/l.log' 2>&1/)
  const cmd = wrapperScript({ execPath: 'C:\\node.exe', script: 'C:\\cli.js', pathEnv: 'C:\\100%\\bin', bundled: false, home: 'D:\\h', log: 'C:\\t.log' }, 'win32')
  assert.match(cmd, /set "PATH=C:\\100%%\\bin"/)
  assert.match(cmd, /set "CASPIAN_HOME=D:\\h"/)
  assert.doesNotMatch(cmd, /ELECTRON_RUN_AS_NODE/)
  assert.equal(vbsScript('C:\\a "b"\\tick.cmd'), 'CreateObject("WScript.Shell").Run """C:\\a ""b""\\tick.cmd""", 0, False\r\n')
  const xml = windowsTaskXml('C:\\x & y\\tick.vbs', NOW)
  assert.match(xml, /<Interval>PT1M<\/Interval>/)
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/)
  assert.match(xml, /"C:\\x &amp; y\\tick.vbs"/)
  assert.match(macPlistXml('/w.sh', '/l.log'), /<integer>60<\/integer>/)
  const tab = withCronLine('0 1 * * * backup\n* * * * * old # caspian-tasks\n', '* * * * * /bin/sh /t.sh')
  assert.equal(tab, '0 1 * * * backup\n* * * * * /bin/sh /t.sh # caspian-tasks\n')
  assert.equal(withCronLine(tab, null), '0 1 * * * backup\n')
})

test('scheduleFromWhen: the schedule in words, as the app and its Copilot send it', () => {
  assert.equal(scheduleFromWhen('backlog', NOW), null)
  assert.equal(describeSchedule(scheduleFromWhen('daily 9am', NOW)), 'daily 09:00')
  assert.equal(describeSchedule(scheduleFromWhen('every 2h', NOW)), 'every 2h')
  assert.equal(describeSchedule(scheduleFromWhen('weekdays 18:00', NOW)), 'weekdays 18:00')
  assert.equal(describeSchedule(scheduleFromWhen('weekly fri 17:00', NOW)), 'Fridays 17:00')
  assert.equal(describeSchedule(scheduleFromWhen('mondays 07:30', NOW)), 'Mondays 07:30')
  assert.equal(describeSchedule(scheduleFromWhen('cron 0 8,17 * * *', NOW)), 'cron 0 8,17 * * *')
  const once = scheduleFromWhen('at tomorrow 9am', NOW)
  assert.equal(once?.kind === 'at' && once.at, local(2026, 10, 20, 9, 0))
  assert.equal(scheduleFromWhen('in 2h', NOW)?.kind, 'at')
  assert.throws(() => scheduleFromWhen('sometime', NOW), /Can't read --at/)
})

test('parseLink and sameLink: drafts by id, projects by id and folder', () => {
  assert.deepEqual(parseLink('draft:20261019-abc'), { kind: 'draft', id: '20261019-abc' })
  const c = parseLink('canvas:webpage__Shop site (2)|/work/vault')
  assert.deepEqual(c, { kind: 'canvas', id: 'webpage__Shop site (2)', vault: path.resolve('/work/vault') })
  assert.ok(sameLink(c, parseLink('canvas:webpage__Shop site (2)|/work/vault/')))
  assert.ok(!sameLink(c, parseLink('canvas:webpage__Shop site (2)|/other')))
  assert.ok(!sameLink(parseLink('draft:p1'), parseLink('canvas:p1|/work/vault')))
  assert.throws(() => parseLink('canvas:p1'), /needs its folder/)
  assert.throws(() => parseLink('draft:has space'), /Can't read the link/)
  assert.throws(() => parseLink('project:x'), /Can't read the link/)
})
