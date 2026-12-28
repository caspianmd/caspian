import type { UpdateInfo, UpdateStatus } from '@shared/ipc'
import { api } from '../lib/api'

/** electron-updater's `releaseNotes` comes straight from the GitHub release body,
 *  which — depending on how the release was authored — can be raw HTML (e.g.
 *  `<p>Fixed a bug</p><ul><li>...</li></ul>`) rather than plain text. This was
 *  rendered as-is inside a plain `<p>`, so React text-escaped it and the tags
 *  showed up literally (a visible "<p>" in the UI) instead of being parsed. Strips
 *  markup to plain text instead: block-level tags become newlines, everything else
 *  is dropped, and the handful of entities a release body could plausibly contain
 *  are decoded. Plain-text/Markdown input passes through unchanged (no `<...>` to
 *  strip), so this is safe regardless of which format a given release used. */
function releaseNotesToPlainText(raw: string): string {
  return raw
    .replace(/<\s*(p|div|li|h[1-6])[^>]*>/gi, '')
    .replace(/<\s*\/\s*(p|div|li|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

interface UpdateAvailableModalProps {
  info: UpdateInfo
  status: UpdateStatus
  installing: boolean
  onInstall: () => void
  onIgnore: () => void
}

/** Shown app-wide (not scoped to a vault) the moment the updater reports a new version —
 *  whether that check ran silently at startup or was fired manually from Settings. */
export function UpdateAvailableModal({ info, status, installing, onInstall, onIgnore }: UpdateAvailableModalProps): JSX.Element {
  const percent = status.state === 'downloading' ? status.percent : null
  const errorMessage = status.state === 'error' ? status.message : null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 13, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 260
      }}
    >
      <div
        style={{
          width: 400,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          padding: 22
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 8 }}>Update available</div>
        <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: 0 }}>
          Caspian {info.version} is ready to install.
        </p>
        {info.releaseNotes && (
          <p style={{ color: 'var(--text-faint)', fontSize: 12, marginTop: 10, whiteSpace: 'pre-wrap' }}>
            {releaseNotesToPlainText(info.releaseNotes)}
          </p>
        )}

        {installing && (
          <div style={{ marginTop: 16 }}>
            <div style={{ height: 6, borderRadius: 999, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${percent ?? 0}%`,
                  background: 'var(--cyan)',
                  transition: 'width 160ms linear'
                }}
              />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 6 }}>
              {errorMessage ?? (percent !== null ? `Downloading… ${percent}%` : 'Preparing to install…')}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
          <button className="btn btn-ghost" onClick={onIgnore} disabled={installing && !errorMessage}>
            Ignore
          </button>
          <button
            className="btn btn-primary"
            disabled={installing && !errorMessage}
            onClick={() => {
              onInstall()
              void api.appInstallUpdate()
            }}
          >
            {installing ? 'Installing…' : 'Install and restart'}
          </button>
        </div>
      </div>
    </div>
  )
}
