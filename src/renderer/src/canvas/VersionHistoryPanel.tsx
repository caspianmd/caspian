import { useEffect, useState } from 'react'
import type { InstalledCanvas } from '@shared/types'
import type { CanvasVersionsInfo, DataHistoryEntry } from '@shared/ipc'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon } from '../components/icons'
import { DrawerHeader } from '../panels/DrawerHeader'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

interface VersionHistoryPanelProps {
  activeCanvas: InstalledCanvas | null
  activeVersions: CanvasVersionsInfo | null
  onSwitchVersion: (canvasId: string, n: number) => void
  onDeleteVersionsFrom: (canvasId: string, n: number) => void
  /** Changes whenever the project's data history may have changed (Copilot changed the data). */
  dataHistoryToken: number
  /** A data change was restored — reload the canvas. */
  onDataRestored: (canvasId: string) => void
  onClose?: () => void
}

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

/** The version list that used to live in a popover under the canvas dock's header —
 *  moved to its own space beside the canvas, alongside Copilot. Click a past
 *  version to make it current; right-click to delete it and everything after it. Below the
 *  code versions, the changes Copilot made to the project's data (D1, D2…): click one to put
 *  the data back the way it was just before it. */
export function VersionHistoryPanel({
  activeCanvas,
  activeVersions,
  onSwitchVersion,
  onDeleteVersionsFrom,
  dataHistoryToken,
  onDataRestored,
  onClose
}: VersionHistoryPanelProps): JSX.Element {
  const [confirmDeleteFrom, setConfirmDeleteFrom] = useState<number | null>(null)
  const candidate = activeVersions?.candidate ?? null
  const hasHistory = !!activeVersions && activeVersions.count > 0

  const canvasId = activeCanvas?.manifest.id ?? null
  const [dataHistory, setDataHistory] = useState<DataHistoryEntry[]>([])
  const [confirmRestore, setConfirmRestore] = useState<DataHistoryEntry | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const [reloadData, setReloadData] = useState(0)
  useEffect(() => {
    setDataHistory([])
    setRestoreError(null)
    if (!canvasId) return
    let cancelled = false
    void api
      .canvasDataHistoryGet(canvasId)
      .then((list) => {
        if (!cancelled) setDataHistory(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [canvasId, dataHistoryToken, reloadData])

  async function restore(entry: DataHistoryEntry): Promise<void> {
    if (!canvasId) return
    setConfirmRestore(null)
    setRestoreError(null)
    try {
      await api.canvasDataHistoryRestore(canvasId, entry.n)
      onDataRestored(canvasId)
    } catch (err) {
      setRestoreError(ipcErrorMessage(err, 'Could not restore the data.'))
    } finally {
      setReloadData((t) => t + 1)
    }
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon="history" title="Version history" onClose={onClose} />

      <div className="scroll-region" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8 }}>
        {!activeCanvas ? (
          <div style={{ fontSize: 12, color: 'var(--text-faint)', textAlign: 'center', padding: '20px 10px' }}>
            Pick a project to see its version history.
          </div>
        ) : !hasHistory || !activeVersions ? (
          !dataHistory.length && (
            <div style={{ fontSize: 12, color: 'var(--text-faint)', textAlign: 'center', padding: '20px 10px' }}>
              No versions yet — ask Copilot for a change first.
            </div>
          )
        ) : (
          <>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', padding: '4px 8px 8px' }}>
              {candidate ? 'A proposed change is under review below.' : 'Click to switch · right-click to delete from here'}
            </div>
            {[...activeVersions.entries].reverse().map((entry) => {
              const isCurrent = entry.n === activeVersions.current && !candidate
              return (
                <button
                  key={entry.n}
                  onClick={() => {
                    if (!isCurrent) onSwitchVersion(activeCanvas.manifest.id, entry.n)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    if (entry.n >= 2) setConfirmDeleteFrom(entry.n)
                  }}
                  className="focus-ring"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    width: '100%',
                    textAlign: 'left',
                    padding: '7px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: isCurrent ? 'var(--cyan-glow)' : 'transparent',
                    color: 'var(--text)'
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                    v{entry.n}
                    {isCurrent && <Icon name="check" size={12} style={{ color: 'var(--cyan-bright)' }} />}
                    <span style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 10, color: 'var(--text-faint)' }}>
                      {timeAgo(entry.createdAt)}
                    </span>
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {entry.label}
                  </span>
                </button>
              )
            })}
          </>
        )}

        {activeCanvas && dataHistory.length > 0 && (
          <>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', padding: '14px 8px 8px', borderTop: hasHistory ? '1px solid var(--border-soft)' : undefined, marginTop: hasHistory ? 8 : 0 }}>
              Data changes · click to restore the data from before one
            </div>
            {restoreError && <div style={{ fontSize: 11, color: 'var(--danger)', padding: '0 8px 8px' }}>{restoreError}</div>}
            {[...dataHistory].reverse().map((entry) => (
              <button
                key={entry.n}
                disabled={!entry.restorable}
                title={entry.restorable ? `Changed: ${entry.files.join(', ')}` : 'Too old to restore — only the latest changes keep a copy.'}
                onClick={() => setConfirmRestore(entry)}
                className="focus-ring"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  width: '100%',
                  textAlign: 'left',
                  padding: '7px 8px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'transparent',
                  color: 'var(--text)',
                  opacity: entry.restorable ? 1 : 0.5
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                  D{entry.n}
                  {entry.kind === 'restore' && <span style={{ fontWeight: 400, fontSize: 10, color: 'var(--text-faint)' }}>restore</span>}
                  <span style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 10, color: 'var(--text-faint)' }}>
                    {timeAgo(entry.createdAt)}
                  </span>
                </span>
                <span style={{ fontSize: 11, color: 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {entry.label}
                </span>
              </button>
            ))}
          </>
        )}
      </div>

      {confirmRestore && (
        <ConfirmDialog
          title={`Restore the data from before D${confirmRestore.n}?`}
          body={
            `${confirmRestore.files.join(', ')} go${confirmRestore.files.length === 1 ? 'es' : ''} back to how ` +
            `${confirmRestore.files.length === 1 ? 'it was' : 'they were'} just before this change — including anything ` +
            'saved to them since. The restore is saved in History too, so you can undo it.'
          }
          confirmLabel="Restore"
          onConfirm={() => void restore(confirmRestore)}
          onCancel={() => setConfirmRestore(null)}
        />
      )}

      {confirmDeleteFrom !== null && activeVersions && activeCanvas && (
        <ConfirmDialog
          title={`Delete v${confirmDeleteFrom} and later?`}
          body={
            confirmDeleteFrom === activeVersions.count
              ? `Version v${confirmDeleteFrom} will be permanently removed. This can't be undone.`
              : `Versions v${confirmDeleteFrom}–v${activeVersions.count} will be permanently removed. This can't be undone.`
          }
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            onDeleteVersionsFrom(activeCanvas.manifest.id, confirmDeleteFrom)
            setConfirmDeleteFrom(null)
          }}
          onCancel={() => setConfirmDeleteFrom(null)}
        />
      )}
    </div>
  )
}
