import { app, dialog } from 'electron'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import { promisify } from 'util'
import { listBackupFiles, overwriteFromBackup, restoredPath, uniqueSiblingDir, type Overwritten } from './backupFiles'
import { gitAuthEnv, redactedUrl, scrubCredentials } from './gitToken'
import { readAppSettings, recordVaultOpened, resolveGitBackupSettings, writeAppSettings } from '../appSettings'
import { missingToolError, type GitBackupCommit, type GitBackupSettings, type RestoreMode } from '../../../shared/ipc'
import type { VaultInfo } from '../../../shared/types'
import type { VaultManager } from '../vault/vaultManager'
import type { AppState } from '../state'

/**
 * Backups into the user's own git repository.
 *
 * Each backup: the local mirror clone is reset to match the remote branch (so a
 * second machine backing up the same repo never races), the vault's files are
 * synced into it wholesale, and any changes are committed and pushed. The commit
 * history *is* the version list.
 */

const execFileAsync = promisify(execFile)
const GIT_TIMEOUT_MS = 30_000
const COMMIT_LOG_LIMIT = 50
// \x1f (unit separator) / \x1e (record separator) as field/record delimiters for
// `git log --pretty` — control characters a commit message can't itself contain,
// so parsing never has to worry about a `%s` that happens to contain the delimiter.
const LOG_FORMAT = '%H%x1f%cI%x1f%s%x1e'

function mirrorRoot(): string {
  return path.join(app.getPath('userData'), 'git-backup-mirrors')
}

/** One mirror per (repoUrl, branch) pair, keyed by a hash so arbitrary repo URLs
 *  and branch names always make a safe directory name. Switching the repo URL or
 *  branch in settings just starts a fresh mirror; the old one is orphaned on disk
 *  (harmless, and cheap enough not to bother garbage-collecting). */
function mirrorDirFor(repoUrl: string, branch: string): string {
  const key = createHash('sha1').update(`${repoUrl}#${branch}`).digest('hex').slice(0, 20)
  return path.join(mirrorRoot(), key)
}

async function git(
  args: string[],
  opts: { cwd?: string; timeout?: number; auth?: Record<string, string> }
): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: opts.cwd,
      timeout: opts.timeout ?? GIT_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      // Never prompt — a bad/missing token must fail fast, not hang on a credential dialog.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...opts.auth },
      windowsHide: true
    })
    return stdout.trim()
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string }
    if (e.code === 'ENOENT') throw new Error(missingToolError('git', 'Git backups need Git installed.'))
    const stderr = (e.stderr ?? '').toString().trim()
    throw new Error(scrubCredentials(stderr || e.message || 'git failed'))
  }
}

function requireSettings(settings: GitBackupSettings): asserts settings is GitBackupSettings & { repoUrl: string; token: string } {
  if (!settings.repoUrl.trim()) throw new Error('Add a repository URL first.')
  if (!settings.token.trim()) throw new Error('Add an access token first.')
}

async function readGitBackupSettings(): Promise<GitBackupSettings> {
  return resolveGitBackupSettings(await readAppSettings())
}

/** Ensures git is installed, the mirror clone exists, and its local `branch` is
 *  reset to match the remote tip (or freshly created if the remote branch/repo is
 *  empty). Always leaves the mirror checked out on `branch`, not detached. */
async function ensureMirror(settings: GitBackupSettings): Promise<string> {
  try {
    await git(['--version'], { timeout: 8000 })
  } catch {
    throw new Error(missingToolError('git', 'Git backups need Git installed.'))
  }

  const dir = mirrorDirFor(settings.repoUrl, settings.branch)
  await fs.mkdir(dir, { recursive: true })
  const remote = redactedUrl(settings.repoUrl)
  const auth = gitAuthEnv(settings.repoUrl, settings.token)

  const hasGit = await fs
    .access(path.join(dir, '.git'))
    .then(() => true)
    .catch(() => false)

  if (!hasGit) {
    await git(['init'], { cwd: dir })
    await git(['config', 'user.name', 'Caspian Backup'], { cwd: dir })
    await git(['config', 'user.email', 'backup@caspian.md'], { cwd: dir })
    await git(['remote', 'add', 'origin', remote], { cwd: dir })
  } else {
    await git(['remote', 'set-url', 'origin', remote], { cwd: dir })
  }

  let remoteHasBranch = false
  try {
    await git(['fetch', 'origin', settings.branch], { cwd: dir, timeout: 60_000, auth })
    remoteHasBranch = true
  } catch {
    // New/empty repo, or the branch doesn't exist there yet — the branch is
    // created locally below and the first push will create it upstream too.
  }

  if (remoteHasBranch) {
    await git(['checkout', '-B', settings.branch, `origin/${settings.branch}`], { cwd: dir })
  } else {
    // `checkout -B` on an unborn repo (no commits yet anywhere) still works —
    // it just points HEAD at the new branch name for the first commit to land on.
    await git(['checkout', '-B', settings.branch], { cwd: dir })
  }

  return dir
}

/** Empties the mirror's working tree (keeping `.git`) and copies in the vault's
 *  current contents (canvas types included) —
 *  see `listBackupFiles`. */
async function syncMirrorFromVault(vault: VaultManager, mirrorDir: string): Promise<void> {
  for (const entry of await fs.readdir(mirrorDir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    await fs.rm(path.join(mirrorDir, entry.name), { recursive: true, force: true })
  }

  for (const rel of await listBackupFiles(vault.vaultPath)) {
    const from = path.join(vault.vaultPath, ...rel.split('/'))
    const to = path.join(mirrorDir, ...rel.split('/'))
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to)
  }
}

/** The mirror's working tree (at whatever commit it's checked out to) as copies to make into
 *  `destRoot`, with the legacy canvas-types mapping (see backupFiles.ts). */
async function mirrorFiles(mirrorDir: string, destRoot: string): Promise<{ from: string; to: string }[]> {
  const out: { from: string; to: string }[] = []
  async function walk(rel: string): Promise<void> {
    for (const entry of await fs.readdir(path.join(mirrorDir, rel), { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(entryRel)
      else out.push({ from: path.join(mirrorDir, entryRel), to: restoredPath(destRoot, entryRel) })
    }
  }
  await walk('')
  return out
}

async function copyMirrorTreeInto(mirrorDir: string, destRoot: string): Promise<void> {
  for (const { from, to } of await mirrorFiles(mirrorDir, destRoot)) {
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to)
  }
}

function parseLog(raw: string): GitBackupCommit[] {
  return raw
    .split('\x1e')
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha, createdAt, message] = rec.split('\x1f')
      return { sha, createdAt, message: message ?? '' }
    })
}

/** Zips (well — copies) the open vault into the git-backup repo and pushes it.
 *  Returns `unchanged: true` instead of a fresh commit if nothing changed since
 *  the last backup, rather than creating an empty commit. */
export async function gitBackupNow(state: AppState): Promise<GitBackupCommit & { unchanged?: boolean }> {
  const vault = state.vault
  if (!vault) throw new Error('No folder is open.')
  const settings = await readGitBackupSettings()
  requireSettings(settings)

  const dir = await ensureMirror(settings)
  await syncMirrorFromVault(vault, dir)
  await git(['add', '-A'], { cwd: dir })

  const status = await git(['status', '--porcelain'], { cwd: dir })
  if (!status) {
    const raw = await git(['log', '-1', `--pretty=format:${LOG_FORMAT}`], { cwd: dir }).catch(() => '')
    const [last] = parseLog(raw)
    return last ? { ...last, unchanged: true } : { sha: '', message: '', createdAt: new Date().toISOString(), unchanged: true }
  }

  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19)
  await git(['commit', '-m', `Caspian backup — ${stamp}`], { cwd: dir })

  try {
    await git(['push', 'origin', `HEAD:${settings.branch}`], {
      cwd: dir,
      timeout: 60_000,
      auth: gitAuthEnv(settings.repoUrl, settings.token)
    })
  } catch (err) {
    throw new Error(
      `Push to ${redactedUrl(settings.repoUrl)} failed: ${err instanceof Error ? err.message : 'unknown error'}. ` +
        'Back up again to retry — a concurrent backup from elsewhere may have moved the branch.'
    )
  }

  const current = await readAppSettings()
  const now = new Date()
  const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  await writeAppSettings({ ...current, lastGitBackupDate: localDate })

  const raw = await git(['log', '-1', `--pretty=format:${LOG_FORMAT}`], { cwd: dir })
  const [head] = parseLog(raw)
  return head
}

/** Up to `COMMIT_LOG_LIMIT` most recent backup commits, newest first. Empty if the
 *  repo/branch has never been backed up to, or isn't configured yet. */
export async function listGitBackups(): Promise<GitBackupCommit[]> {
  const settings = await readGitBackupSettings()
  if (!settings.repoUrl.trim() || !settings.token.trim()) return []

  const dir = mirrorDirFor(settings.repoUrl, settings.branch)
  const hasGit = await fs
    .access(path.join(dir, '.git'))
    .then(() => true)
    .catch(() => false)
  if (!hasGit) {
    // Nothing backed up from *this* machine yet — but the remote might already have
    // history from another one. A cheap ensureMirror (clone/fetch) picks that up.
    try {
      await ensureMirror(settings)
    } catch {
      return []
    }
  } else {
    await git(['fetch', 'origin', settings.branch], {
      cwd: dir,
      timeout: 60_000,
      auth: gitAuthEnv(settings.repoUrl, settings.token)
    }).catch(() => {})
  }

  const ref = (await git(['rev-parse', '--verify', `origin/${settings.branch}`], { cwd: dir }).catch(() => '')) || 'HEAD'
  const raw = await git(['log', ref, `--pretty=format:${LOG_FORMAT}`, '-n', String(COMMIT_LOG_LIMIT)], { cwd: dir }).catch(() => '')
  return parseLog(raw)
}

/** Checks out commit `sha` from the git-backup repo and restores it into the vault,
 *  with `overwrite` / `new-vault` semantics. */
export async function restoreGitBackup(state: AppState, sha: string, mode: RestoreMode): Promise<VaultInfo> {
  const settings = await readGitBackupSettings()
  requireSettings(settings)
  const dir = await ensureMirror(settings)

  try {
    await git(['checkout', sha], { cwd: dir })
  } catch (err) {
    throw new Error(`Could not check out that backup: ${err instanceof Error ? err.message : 'unknown error'}`)
  }

  let target: string
  let aside: Overwritten | null = null
  try {
    if (mode === 'overwrite') {
      if (!state.vault) throw new Error('Open a folder first, or restore to a new folder.')
      target = state.vault.vaultPath
      await state.withoutWatcher(async () => {
        aside = await overwriteFromBackup(target, await mirrorFiles(dir, target))
      })
    } else {
      const parent = state.vault ? path.dirname(state.vault.vaultPath) : app.getPath('documents')
      const baseName = state.vault ? path.basename(state.vault.vaultPath) : 'Caspian Folder'
      const stamp = new Date().toISOString().slice(0, 10)
      target = await uniqueSiblingDir(parent, `${baseName} (restored ${stamp})`)
      await fs.mkdir(target, { recursive: true })
      await copyMirrorTreeInto(dir, target)
    }
  } finally {
    // Leave the mirror back on its branch tip (not detached at `sha`) so the next
    // backup's `ensureMirror` finds it in the state it expects.
    await git(['checkout', '-B', settings.branch], { cwd: dir }).catch(() => {})
  }

  await state.openVault(target)
  await recordVaultOpened(target)
  await state.rescanAndBroadcast()
  const kept = aside as Overwritten | null
  if (kept?.folder && state.mainWindow) {
    // Not awaited: the window reloads as soon as this call returns.
    void dialog.showMessageBox(state.mainWindow, {
      type: 'info',
      message: `Restored. ${kept.moved} file${kept.moved === 1 ? '' : 's'} that the backup didn't have, or had differently, were kept.`,
      detail: `You'll find them in ${path.join(target, kept.folder)}`
    })
  }
  return { path: target, name: path.basename(target) }
}

/** Verifies the saved repo URL + token can be reached and authenticated, without
 *  touching the vault or the mirror clone. Used by the "Test connection" button so
 *  a bad token surfaces immediately rather than only at the next scheduled backup. */
export async function testGitBackupConnection(): Promise<{ ok: true }> {
  const settings = await readGitBackupSettings()
  requireSettings(settings)
  const auth = gitAuthEnv(settings.repoUrl, settings.token)
  try {
    await git(['ls-remote', redactedUrl(settings.repoUrl), `refs/heads/${settings.branch}`], { timeout: 20_000, auth })
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('[[tool:git]]')) throw err
    throw new Error(
      `Could not reach ${redactedUrl(settings.repoUrl)}: ${err instanceof Error ? err.message : 'unknown error'}`
    )
  }
  return { ok: true }
}

// --------------------------------------------------------------------------- #
// Automatic daily backup
// --------------------------------------------------------------------------- #

/** No-op unless git-backup is on, configured, a vault is open, the local clock is
 *  in the chosen hour, and today hasn't already run one. All failures are
 *  swallowed (logged) — a missed automatic backup must never interrupt the app. */
export async function maybeGitAutoBackup(state: AppState): Promise<void> {
  try {
    const settings = await readAppSettings()
    const g = settings.gitBackup
    if (!g?.enabled || !g.repoUrl.trim() || !g.token.trim() || !state.vault) return

    const now = new Date()
    if (now.getHours() !== g.hour) return
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    if (settings.lastGitBackupDate === localDate) return

    await gitBackupNow(state)
  } catch (err) {
    console.warn('[caspian] git auto-backup skipped:', err instanceof Error ? err.message : err)
  }
}
