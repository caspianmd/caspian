import { app } from 'electron'
import { spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { CliStatus } from '../../shared/ipc'

/**
 * The `caspian` command-line tool (cli/ in this repo, also published to npm as
 * @caspianmd/caspian) ships inside the packaged app under resources/cli. This puts a `caspian`
 * command on the user's PATH that runs it on the app's own runtime (ELECTRON_RUN_AS_NODE), so
 * desktop users get the CLI without installing Node:
 *
 * - Windows: resources\bin (caspian.cmd + a sh launcher for Git Bash, from build/cli-bin) is
 *   appended to the *user* PATH in the registry. Appended, so an npm-installed caspian earlier
 *   on PATH still wins. The uninstaller takes it out again (build/installer.nsh).
 * - macOS / Linux: a small launcher script at ~/.local/bin/caspian with this install's absolute
 *   paths, rewritten when the app moves. A file there that Caspian didn't write is left alone.
 *
 * Runs on every launch of a packaged build and never throws — a failure only means the
 * Updates panel shows how to finish by hand.
 */

const MARKER = 'Installed by the Caspian desktop app'

function cliScript(): string {
  return path.join(process.resourcesPath, 'cli', 'dist', 'src', 'cli.js')
}

function winBinDir(): string {
  return path.join(process.resourcesPath, 'bin')
}

function unixLauncherPath(): string {
  return path.join(os.homedir(), '.local', 'bin', 'caspian')
}

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export function unixLauncher(execPath: string, script: string): string {
  return [
    '#!/bin/sh',
    `# ${MARKER}: runs its bundled caspian CLI on the app's own runtime.`,
    '# Rewritten whenever the app starts from a new location; delete it to opt out.',
    `ELECTRON_RUN_AS_NODE=1 exec ${shQuote(execPath)} ${shQuote(script)} "$@"`,
    ''
  ].join('\n')
}

/** PowerShell that adds (or removes) a folder in the user PATH, keeping the value's
 *  REG_EXPAND_SZ type so entries like %USERPROFILE%\bin keep working, then tells Explorer so new
 *  terminals see it. The folder comes in through $env:CASPIAN_BIN_DIR, never the command line. */
export function pathScript(mode: 'add' | 'remove', valueName = 'Path'): string {
  return [
    `$d = $env:CASPIAN_BIN_DIR.TrimEnd('\\')`,
    `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)`,
    `$p = [string]$k.GetValue('${valueName}', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
    `$parts = @($p -split ';' | Where-Object { $_ -ne '' })`,
    `$has = @($parts | Where-Object { $_.TrimEnd('\\') -ieq $d }).Count -gt 0`,
    mode === 'add'
      ? `if (-not $has) { $n = (@($parts) + $d) -join ';' } else { exit 0 }`
      : `if ($has) { $n = (@($parts | Where-Object { $_.TrimEnd('\\') -ine $d })) -join ';' } else { exit 0 }`,
    `$k.SetValue('${valueName}', $n, [Microsoft.Win32.RegistryValueKind]::ExpandString)`,
    `[Environment]::SetEnvironmentVariable('CASPIAN_PATH_REFRESH', $null, 'User')`
  ].join('; ')
}

function run(cmd: string, args: string[], env: Record<string, string> = {}, timeoutMs = 15_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = ''
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, windowsHide: true })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout?.on('data', (d) => (out += d))
    child.stderr?.on('data', (d) => (out += d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ code: null, out })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out })
    })
  })
}

/** The user PATH as stored (unexpanded), from the registry. */
async function winUserPath(): Promise<string> {
  const { out } = await run('reg', ['query', 'HKCU\\Environment', '/v', 'Path'])
  const m = /\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out)
  return m ? m[1].trim() : ''
}

export function pathHasDir(pathValue: string, dir: string): boolean {
  const want = dir.replace(/[\\/]+$/, '').toLowerCase()
  return pathValue.split(';').some((p) => p.trim().replace(/[\\/]+$/, '').toLowerCase() === want)
}

const bundled = (): boolean => app.isPackaged && existsSync(cliScript())

/** Puts `caspian` on PATH if it isn't already. Called once per launch. */
export async function ensureCliOnPath(): Promise<void> {
  if (!bundled()) return
  try {
    if (process.platform === 'win32') {
      if (pathHasDir(await winUserPath(), winBinDir())) return
      await run('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', pathScript('add')], {
        CASPIAN_BIN_DIR: winBinDir()
      })
      return
    }
    const file = unixLauncherPath()
    const want = unixLauncher(process.execPath, cliScript())
    const current = await fs.readFile(file, 'utf-8').catch(() => null)
    if (current !== null && !current.includes(MARKER)) return // someone else's caspian
    if (current === want) return
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, want, { mode: 0o755 })
    await fs.chmod(file, 0o755)
  } catch (err) {
    console.warn('[caspian] could not install the caspian command:', err)
  }
}

/** Is `dir` on the PATH a new terminal would get? GUI apps on macOS start with a minimal
 *  PATH, so ask the user's own login shell rather than trusting process.env.PATH. */
async function onShellPath(dir: string): Promise<boolean> {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  const { code, out } = await run(shell, ['-ilc', 'printf "%s" "$PATH"'], {}, 5000)
  const shellPath = code === 0 ? out : process.env.PATH ?? ''
  return shellPath.split(':').some((p) => p.replace(/\/+$/, '') === dir)
}

/** Runs the bundled CLI the way the installed command does. A missing file or package in the
 *  build shows up here rather than in the person's terminal. */
async function probeCli(): Promise<{ version: string } | { error: string }> {
  const { code, out } = await run(process.execPath, [cliScript(), '--version'], { ELECTRON_RUN_AS_NODE: '1' })
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (code === 0 && lines.length) return { version: lines[lines.length - 1].slice(0, 60) }
  const reason = lines.find((l) => /error/i.test(l)) ?? lines[0] ?? (code === null ? 'it did not finish' : `it exited with code ${code}`)
  return { error: reason.slice(0, 300) }
}

/** For the Updates panel: whether the command is set up and runs, and how to finish if not. */
export async function getCliStatus(): Promise<CliStatus> {
  if (!bundled()) return { bundled: false, installed: false, onPath: false }
  const [setup, ran] = await Promise.all([cliSetup(), probeCli()])
  return { ...setup, ...ran }
}

async function cliSetup(): Promise<CliStatus> {
  if (process.platform === 'win32') {
    const onPath = pathHasDir(await winUserPath(), winBinDir())
    return {
      bundled: true,
      installed: true,
      location: path.join(winBinDir(), 'caspian.cmd'),
      onPath,
      hint: onPath ? 'Open a new terminal and run caspian.' : 'Restart Caspian to add the command to your PATH.'
    }
  }
  const file = unixLauncherPath()
  const current = await fs.readFile(file, 'utf-8').catch(() => null)
  if (current !== null && !current.includes(MARKER)) {
    return { bundled: true, installed: false, onPath: false, location: file, hint: `${file} already exists and wasn't made by Caspian, so it was left as is.` }
  }
  const dir = path.dirname(file)
  const onPath = await onShellPath(dir)
  const rc = process.platform === 'darwin' ? '~/.zshrc' : '~/.bashrc'
  return {
    bundled: true,
    installed: current !== null,
    location: file,
    onPath,
    hint: onPath ? 'Open a new terminal and run caspian.' : `Add it to your PATH: echo 'export PATH="$HOME/.local/bin:$PATH"' >> ${rc}`
  }
}
