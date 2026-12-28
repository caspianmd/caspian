import { spawn } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { caspianHome, writeFileAtomic } from './store/paths.js'
import { cliScript, heartbeatFile, tasksDir } from './tasks.js'
import { isBundled } from './update.js'

/**
 * The OS side of background tasks: one entry that runs `caspian tasks tick` every minute, so
 * scheduled tasks run with no caspian open and after a reboot — no daemon to keep alive.
 *
 * - Windows: a Task Scheduler task, "Caspian\Background tasks", that starts `wscript` on a
 *   tiny .vbs which runs tick.cmd with no window (a .cmd on its own flashes a console every
 *   minute). Imported from XML so it also runs on battery.
 * - macOS: a LaunchAgent, ~/Library/LaunchAgents/md.caspian.tasks.plist (StartInterval 60).
 * - Linux and the rest: a line in the user's crontab, tagged `# caspian-tasks`.
 *
 * Each runs a wrapper script in ~/.caspian/tasks/ (tick.cmd or tick.sh) that this caspian
 * writes with its own absolute paths and the PATH it was installed from — the scheduler starts
 * things with a bare environment, and the AI tools have to be found. Running any
 * `caspian tasks` command rewrites the wrapper when those have changed (`refreshRunner`), so
 * an upgrade or a moved app keeps working.
 */

export const WIN_TASK_NAME = 'Caspian\\Background tasks'
export const MAC_LABEL = 'md.caspian.tasks'
export const CRON_TAG = '# caspian-tasks'

const macPlist = (): string => path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`)
const wrapperPath = (home: string, platform = process.platform): string => path.join(tasksDir(home), platform === 'win32' ? 'tick.cmd' : 'tick.sh')
const vbsPath = (home: string): string => path.join(tasksDir(home), 'tick.vbs')
export const tickLog = (home = caspianHome()): string => path.join(tasksDir(home), 'tick.log')

interface Exec {
  code: number | null
  out: string
}

function run(cmd: string, args: string[], input?: string, timeoutMs = 20_000): Promise<Exec> {
  return new Promise((resolve) => {
    let out = ''
    const child = spawn(cmd, args, { windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout?.on('data', (d) => (out += d))
    child.stderr?.on('data', (d) => (out += d))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ code: null, out: err.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out: out.trim() })
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

export interface WrapperOpts {
  execPath: string
  script: string
  /** The PATH the AI tools are found on. */
  pathEnv: string
  /** Running on the desktop app's Electron (ELECTRON_RUN_AS_NODE). */
  bundled: boolean
  /** CASPIAN_HOME, when it isn't the default. */
  home?: string
  log: string
}

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
/** A cmd `set "X=…"` value: % doubled (cmd would expand it); a " can't appear in one. */
const cmdValue = (s: string): string => s.replace(/%/g, '%%').replace(/"/g, '')

/** tick.sh / tick.cmd: this caspian's runtime and script, with the environment it needs. */
export function wrapperScript(o: WrapperOpts, platform = process.platform): string {
  if (platform === 'win32') {
    return [
      '@echo off',
      'rem Written by caspian (caspian tasks install): runs due background tasks. Task Scheduler',
      'rem starts it every minute; `caspian tasks uninstall` removes both.',
      'chcp 65001 >nul',
      'setlocal',
      `set "PATH=${cmdValue(o.pathEnv)}"`,
      ...(o.bundled ? ['set "ELECTRON_RUN_AS_NODE=1"'] : []),
      ...(o.home ? [`set "CASPIAN_HOME=${cmdValue(o.home)}"`] : []),
      `"${o.execPath}" "${o.script}" tasks tick >> "${o.log}" 2>&1`,
      ''
    ].join('\r\n')
  }
  return [
    '#!/bin/sh',
    '# Written by caspian (caspian tasks install): runs due background tasks. The OS scheduler',
    '# starts it every minute; `caspian tasks uninstall` removes both.',
    `export PATH=${shQuote(o.pathEnv)}`,
    ...(o.bundled ? ['export ELECTRON_RUN_AS_NODE=1'] : []),
    ...(o.home ? [`export CASPIAN_HOME=${shQuote(o.home)}`] : []),
    `exec ${shQuote(o.execPath)} ${shQuote(o.script)} tasks tick >> ${shQuote(o.log)} 2>&1`,
    ''
  ].join('\n')
}

/** Runs tick.cmd with no window. */
export const vbsScript = (cmdFile: string): string => `CreateObject("WScript.Shell").Run """${cmdFile.replace(/"/g, '""')}""", 0, False\r\n`

const xmlEscape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The Task Scheduler task: every minute, forever; on battery too; one at a time; and a missed
 *  tick (asleep, logged out) runs when the machine is back. */
export function windowsTaskXml(vbs: string, start = new Date()): string {
  const boundary = new Date(start.getTime() - start.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Runs due caspian background tasks every minute. Remove with: caspian tasks uninstall</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition>
        <Interval>PT1M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>${boundary}</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>wscript.exe</Command>
      <Arguments>//B //Nologo "${xmlEscape(vbs)}"</Arguments>
    </Exec>
  </Actions>
</Task>
`
}

export function macPlistXml(wrapper: string, log: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MAC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>${xmlEscape(wrapper)}</string>
  </array>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(log)}</string>
</dict>
</plist>
`
}

/** The crontab with our line in place (or taken out, with `line` null); others' lines untouched. */
export function withCronLine(crontab: string, line: string | null): string {
  const kept = crontab.split('\n').filter((l) => l.trim() && !l.includes(CRON_TAG))
  if (line) kept.push(`${line} ${CRON_TAG}`)
  return kept.length ? `${kept.join('\n')}\n` : ''
}

const UTF16_BOM = '﻿'

/** Writes the files only this machine's caspian should change: the wrapper (and the .vbs on
 *  Windows). Returns whether anything was different. */
async function writeWrapper(home: string): Promise<boolean> {
  const want = wrapperScript({
    execPath: process.execPath,
    script: cliScript(),
    pathEnv: process.env.PATH ?? process.env.Path ?? '',
    bundled: isBundled(),
    home: process.env.CASPIAN_HOME || undefined,
    log: tickLog(home)
  })
  const file = wrapperPath(home)
  const current = await fs.readFile(file, 'utf-8').catch(() => null)
  let changed = current !== want
  if (changed) {
    await writeFileAtomic(file, want)
    if (process.platform !== 'win32') await fs.chmod(file, 0o755)
  }
  if (process.platform === 'win32') {
    const vbs = UTF16_BOM + vbsScript(file)
    const curVbs = await fs.readFile(vbsPath(home), 'utf16le').catch(() => null)
    if (curVbs !== vbs) {
      await fs.writeFile(vbsPath(home), vbs, 'utf16le')
      changed = true
    }
  }
  return changed
}

/** Whether the OS entry is there (not whether it's been ticking — see `runnerStatus`). */
export async function runnerInstalled(home = caspianHome()): Promise<boolean> {
  if (process.platform === 'win32') return (await run('schtasks', ['/Query', '/TN', WIN_TASK_NAME])).code === 0
  if (process.platform === 'darwin') return fs.access(macPlist()).then(() => true, () => false)
  const tab = await run('crontab', ['-l'])
  return tab.code === 0 && tab.out.includes(CRON_TAG) && tab.out.includes(wrapperPath(home))
}

/** Puts the every-minute entry in place (replacing an earlier one). Throws with the OS's words. */
export async function installRunner(home = caspianHome()): Promise<string> {
  await fs.mkdir(tasksDir(home), { recursive: true })
  await writeWrapper(home)
  const wrapper = wrapperPath(home)
  if (process.platform === 'win32') {
    const xml = path.join(tasksDir(home), 'task.xml')
    await fs.writeFile(xml, UTF16_BOM + windowsTaskXml(vbsPath(home)), 'utf16le')
    const r = await run('schtasks', ['/Create', '/F', '/TN', WIN_TASK_NAME, '/XML', xml])
    await fs.rm(xml, { force: true })
    if (r.code !== 0) throw new Error(`Task Scheduler said: ${r.out || `exit ${r.code}`}`)
    return `Task Scheduler task "${WIN_TASK_NAME}"`
  }
  if (process.platform === 'darwin') {
    const plist = macPlist()
    await fs.mkdir(path.dirname(plist), { recursive: true })
    await fs.writeFile(plist, macPlistXml(wrapper, tickLog(home)))
    const domain = `gui/${process.getuid?.() ?? ''}`
    await run('launchctl', ['bootout', domain, plist])
    let r = await run('launchctl', ['bootstrap', domain, plist])
    if (r.code !== 0) r = await run('launchctl', ['load', '-w', plist])
    if (r.code !== 0) throw new Error(`launchctl said: ${r.out || `exit ${r.code}`}`)
    return `LaunchAgent ${plist}`
  }
  const tab = await run('crontab', ['-l'])
  if (tab.code === null) throw new Error('No crontab on this machine — install cron, or run `caspian tasks tick` every minute some other way.')
  const r = await run('crontab', ['-'], withCronLine(tab.code === 0 ? tab.out : '', `* * * * * /bin/sh ${shQuote(wrapper)}`))
  if (r.code !== 0) throw new Error(`crontab said: ${r.out || `exit ${r.code}`}`)
  return 'a line in your crontab'
}

/** Takes the entry and its wrapper away. Tasks and their history stay. */
export async function uninstallRunner(home = caspianHome()): Promise<void> {
  if (process.platform === 'win32') {
    await run('schtasks', ['/Delete', '/F', '/TN', WIN_TASK_NAME])
    await fs.rm(vbsPath(home), { force: true })
  } else if (process.platform === 'darwin') {
    await run('launchctl', ['bootout', `gui/${process.getuid?.() ?? ''}`, macPlist()])
    await fs.rm(macPlist(), { force: true })
  } else {
    const tab = await run('crontab', ['-l'])
    if (tab.code === 0 && tab.out.includes(CRON_TAG)) await run('crontab', ['-'], withCronLine(tab.out, null))
  }
  await fs.rm(wrapperPath(home), { force: true })
}

/** Keeps the wrapper pointing at this caspian (and its PATH) once the runner is installed. */
export async function refreshRunner(home = caspianHome()): Promise<void> {
  if (!(await fs.access(wrapperPath(home)).then(() => true, () => false))) return
  await writeWrapper(home).catch(() => undefined)
}

export interface RunnerStatus {
  installed: boolean
  /** When it last ticked; null if never. */
  lastTick: Date | null
  /** Ticks are overdue: none for 5 minutes since the last one, or since it was installed. */
  stale: boolean
}

export async function runnerStatus(home = caspianHome()): Promise<RunnerStatus> {
  const beat = await fs.readFile(heartbeatFile(home), 'utf-8').catch(() => '')
  const at = beat ? new Date(beat.trim()) : null
  const lastTick = at && !Number.isNaN(at.getTime()) ? at : null
  const since = lastTick?.getTime() ?? (await fs.stat(wrapperPath(home)).then((st) => st.mtimeMs, () => 0))
  return { installed: await runnerInstalled(home), lastTick, stale: Date.now() - since > 5 * 60_000 }
}
