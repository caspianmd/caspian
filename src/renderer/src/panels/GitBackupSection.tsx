import type { CSSProperties } from 'react'
import { useEffect, useState } from 'react'
import type { GitBackupCommit, GitBackupSettings, MissingTool } from '@shared/ipc'
import { parseMissingTool } from '@shared/ipc'
import { api } from '../lib/api'
import { MissingToolHelp } from '../components/MissingToolHelp'
import { tableStyle, thStyle, tdStyle } from './settingsShared'

const field: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  fontSize: 13,
  padding: '7px 10px',
  outline: 'none'
}
const label: CSSProperties = { fontSize: 12, color: 'var(--text-faint)', display: 'block' }

function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function hourLabel(h: number): string {
  const d = new Date(2000, 0, 1, h)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** Restore-target chooser for one commit: overwrite this folder, or restore to a new one. */
function RestoreCommitDialog({
  commit,
  busy,
  error,
  onChoose,
  onCancel
}: {
  commit: GitBackupCommit
  busy: boolean
  error: string | null
  onChoose: (mode: 'overwrite' | 'new-vault') => void
  onCancel: () => void
}): JSX.Element {
  const hint: CSSProperties = { fontSize: 11, color: 'var(--text-faint)', margin: '2px 0 6px', lineHeight: 1.5 }
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(6, 10, 13, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 280 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div style={{ width: 430, background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-md)', padding: 22 }}>
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 8 }}>Restore this backup?</div>
        <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '0 0 14px', lineHeight: 1.5 }}>
          {commit.message || 'Caspian backup'} — {fmtDate(commit.createdAt)}. Choose where to put it.
        </p>

        <button className="btn" style={{ width: '100%', justifyContent: 'center' }} disabled={busy} onClick={() => onChoose('new-vault')}>
          Restore to a new folder
        </button>
        <p style={hint}>Unpacks into a new folder next to your current folder and opens it. Your current folder is left untouched.</p>

        <button
          className="btn"
          style={{ width: '100%', justifyContent: 'center', marginTop: 8, background: 'var(--danger)', borderColor: 'var(--danger)', color: '#2b0a0a' }}
          disabled={busy}
          onClick={() => onChoose('overwrite')}
        >
          Overwrite this folder
        </button>
        <p style={hint}>Makes the currently open folder match this backup. Files the backup doesn't have, or has differently, are moved into the folder's .caspian/trash, not deleted.</p>

        {error && <p style={{ color: 'var(--danger)', fontSize: 12, margin: '8px 0 0' }}>{error}</p>}
        {busy && <p style={{ color: 'var(--text-faint)', fontSize: 12, margin: '8px 0 0' }}>Restoring… the app will reload when it's done.</p>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

/** Backups into the user's own git repository, inside the Backups drawer. */
export function GitBackupSection(): JSX.Element {
  const [settings, setSettings] = useState<GitBackupSettings | null>(null)
  const [saved, setSaved] = useState<GitBackupSettings | null>(null)
  const [commits, setCommits] = useState<GitBackupCommit[]>([])
  const [commitsLoaded, setCommitsLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [backingUp, setBackingUp] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [missingTool, setMissingTool] = useState<{ tool: MissingTool; message: string } | null>(null)

  const [restoreTarget, setRestoreTarget] = useState<GitBackupCommit | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  useEffect(() => {
    void api.appGetPrefs().then((p) => {
      setSettings(p.gitBackup)
      setSaved(p.gitBackup)
      if (p.gitBackup.repoUrl && p.gitBackup.token) void loadCommits()
    })
  }, [])

  async function loadCommits(): Promise<void> {
    setCommitsLoaded(false)
    try {
      setCommits(await api.gitBackupList())
    } catch {
      /* best effort — the form's own errors cover the user-facing side of this */
    } finally {
      setCommitsLoaded(true)
    }
  }

  function reportError(err: unknown, fallback: string): void {
    const raw = err instanceof Error ? err.message : fallback
    const { tool, message } = parseMissingTool(raw)
    if (tool) {
      setMissingTool({ tool, message })
      setMsg(null)
    } else {
      setMissingTool(null)
      setMsg({ kind: 'err', text: message })
    }
  }

  if (!settings || !saved) {
    return <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading…</p>
  }

  const dirty = JSON.stringify(settings) !== JSON.stringify(saved)
  const configured = !!saved.repoUrl.trim() && !!saved.token.trim()
  const ready = !!settings.repoUrl.trim() && !!settings.token.trim()

  function patch(p: Partial<GitBackupSettings>): void {
    setMsg(null)
    setMissingTool(null)
    setSettings((cur) => (cur ? { ...cur, ...p } : cur))
  }

  async function save(): Promise<void> {
    if (!settings) return
    setSaving(true)
    setMsg(null)
    setMissingTool(null)
    try {
      const next = await api.appSetPrefs({ gitBackup: settings })
      setSettings(next.gitBackup)
      setSaved(next.gitBackup)
      setMsg({ kind: 'ok', text: 'Saved.' })
      void loadCommits()
    } catch (err) {
      reportError(err, 'Could not save.')
    } finally {
      setSaving(false)
    }
  }

  async function test(): Promise<void> {
    setTesting(true)
    setMsg(null)
    setMissingTool(null)
    try {
      await api.gitBackupTest()
      setMsg({ kind: 'ok', text: 'Connected — the repository and token both work.' })
    } catch (err) {
      reportError(err, 'Could not connect.')
    } finally {
      setTesting(false)
    }
  }

  async function backupNow(): Promise<void> {
    setBackingUp(true)
    setMsg(null)
    setMissingTool(null)
    try {
      const result = await api.gitBackupNow()
      setMsg({ kind: 'ok', text: result.unchanged ? 'Nothing has changed since the last backup.' : 'Backup pushed.' })
      void loadCommits()
    } catch (err) {
      reportError(err, 'Backup failed.')
    } finally {
      setBackingUp(false)
    }
  }

  async function doRestore(mode: 'overwrite' | 'new-vault'): Promise<void> {
    if (!restoreTarget) return
    setRestoring(true)
    setRestoreError(null)
    try {
      await api.gitBackupRestore(restoreTarget.sha, mode)
      window.location.reload()
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : 'Restore failed.')
      setRestoring(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

      <div style={{ fontSize: 12, color: 'var(--text-faint)', lineHeight: 1.6 }}>
        Back this folder up to your own git repository instead. Everything is committed and
        pushed to the branch below; the token is stored on this machine only.
      </div>

      <label style={label}>
        Repository URL
        <input
          type="text"
          value={settings.repoUrl}
          placeholder="https://github.com/you/backups.git"
          autoComplete="off"
          onChange={(e) => patch({ repoUrl: e.target.value })}
          style={{ ...field, marginTop: 4 }}
        />
      </label>

      <div style={{ display: 'flex', gap: 10 }}>
        <label style={{ ...label, flex: 1 }}>
          Branch
          <input
            type="text"
            value={settings.branch}
            placeholder="main"
            autoComplete="off"
            onChange={(e) => patch({ branch: e.target.value })}
            style={{ ...field, marginTop: 4 }}
          />
        </label>
        <label style={{ ...label, flex: 1 }}>
          Access token
          <input
            type="password"
            value={settings.token}
            placeholder="Personal access token"
            autoComplete="off"
            onChange={(e) => patch({ token: e.target.value })}
            style={{ ...field, marginTop: 4 }}
          />
        </label>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 500 }}>Automatic daily backup</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>
            Pushes a backup once a day around the chosen hour, while Caspian is open.
          </div>
        </div>
        <input
          type="checkbox"
          className="toggle"
          checked={settings.enabled}
          onChange={(e) => patch({ enabled: e.target.checked })}
        />
      </div>

      <label style={label}>
        Hour (this computer's local time)
        <select
          value={settings.hour}
          disabled={!settings.enabled}
          onChange={(e) => patch({ hour: Number(e.target.value) })}
          style={{ ...field, marginTop: 4 }}
        >
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {hourLabel(h)}
            </option>
          ))}
        </select>
      </label>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" disabled={saving || !dirty} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button className="btn btn-ghost" disabled={testing || !ready} onClick={() => void test()}>
          {testing ? 'Testing…' : 'Test connection'}
        </button>
        <button className="btn" disabled={backingUp || !configured || dirty} onClick={() => void backupNow()}>
          {backingUp ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      {dirty && <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>Unsaved changes — hit Save first.</div>}
      {msg && <div style={{ fontSize: 12, color: msg.kind === 'ok' ? 'var(--text-faint)' : 'var(--danger)' }}>{msg.text}</div>}
      {missingTool && <MissingToolHelp tool={missingTool.tool} message={missingTool.message} />}

      {configured && (
        <div>
          <table style={tableStyle}>
            <thead>
              <tr>
                <th style={thStyle}>Commit</th>
                <th style={thStyle}>Date</th>
                <th style={{ ...thStyle, textAlign: 'right' }} />
              </tr>
            </thead>
            <tbody>
              {!commitsLoaded ? (
                <tr><td style={tdStyle} colSpan={3}>Loading…</td></tr>
              ) : commits.length === 0 ? (
                <tr><td style={{ ...tdStyle, color: 'var(--text-faint)' }} colSpan={3}>Nothing backed up yet.</td></tr>
              ) : (
                commits.map((c) => (
                  <tr key={c.sha}>
                    <td style={tdStyle}>
                      {c.message || 'Caspian backup'}
                      <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{c.sha.slice(0, 7)}</div>
                    </td>
                    <td style={tdStyle}>{fmtDate(c.createdAt)}</td>
                    <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button className="btn btn-ghost" onClick={() => { setRestoreError(null); setRestoreTarget(c) }}>
                        Restore
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {restoreTarget && (
        <RestoreCommitDialog
          commit={restoreTarget}
          busy={restoring}
          error={restoreError}
          onChoose={(mode) => void doRestore(mode)}
          onCancel={() => setRestoreTarget(null)}
        />
      )}
    </div>
  )
}
