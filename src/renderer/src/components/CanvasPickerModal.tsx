import { useState } from 'react'
import type { InstalledCanvas } from '@shared/types'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon, type IconName } from './icons'

interface CanvasPickerModalProps {
  canvases: InstalledCanvas[]
  activeCanvasId: string | null
  onPick: (id: string) => void
  onClose: () => void
  onCreateProject: () => void
  onDeleteCanvas: (canvasId: string) => void
  onApproveCanvas?: (canvasId: string) => void
}

function isUsable(canvas: InstalledCanvas): boolean {
  return canvas.approvedCapabilities.length > 0 || canvas.manifest.capabilities.length === 0
}

function needsBackendApproval(canvas: InstalledCanvas): boolean {
  return canvas.manifest.capabilities.includes('backend') && !canvas.approvedCapabilities.includes('backend')
}

/** The underlying template a canvas (or an instance of one) is built on — used only to
 *  pick a sensible fallback icon when there's no real thumbnail to show. */
function fallbackIcon(canvas: InstalledCanvas): IconName {
  const typeId = canvas.manifest.id.split('__')[0]
  if (typeId === 'model-viewer') return 'cube'
  if (typeId === 'image-anchor') return 'image'
  if (typeId === 'map') return 'map'
  if (typeId === 'webpage') return 'globe'
  return 'layers'
}

/** Same list-and-pick pattern as FolderPickerModal, restyled as an
 *  image/title/description card grid — the center "Select canvas" button in the empty
 *  dock state and the header dropdown both open this. */
export function CanvasPickerModal({ canvases, activeCanvasId, onPick, onClose, onCreateProject, onDeleteCanvas, onApproveCanvas }: CanvasPickerModalProps): JSX.Element {
  const [selected, setSelected] = useState<string | null>(activeCanvasId)
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; label: string } | null>(null)
  const [confirmBackendApproval, setConfirmBackendApproval] = useState<{ id: string; label: string } | null>(null)

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(6, 10, 13, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 250 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        style={{
          width: 560,
          maxHeight: 560,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Select a project</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>Choose how you want to navigate this folder.</div>
        </div>

        <div className="scroll-region" style={{ flex: 1, padding: 14, minHeight: 160 }}>
          {canvases.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-faint)', padding: 10 }}>No projects yet.</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 12 }}>
            {canvases.map((c) => {
              const usable = isUsable(c)
              const missing = !!c.missingType
              const isSelected = selected === c.manifest.id
              const isActive = c.manifest.id === activeCanvasId
              return (
                <button
                  key={c.manifest.id}
                  onClick={() => {
                    if (!missing) setSelected(c.manifest.id)
                  }}
                  onDoubleClick={() => {
                    if (!missing) onPick(c.manifest.id)
                  }}
                  className="focus-ring"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    textAlign: 'left',
                    borderRadius: 'var(--radius-md)',
                    border: `1px solid ${missing ? 'var(--danger)' : isSelected ? 'var(--cyan)' : 'var(--border-soft)'}`,
                    background: isSelected && !missing ? 'var(--cyan-glow)' : 'var(--bg-elevated)',
                    opacity: missing ? 0.7 : 1,
                    overflow: 'hidden'
                  }}
                >
                  <div
                    style={{
                      position: 'relative',
                      height: 88,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'var(--bg-deep)',
                      flexShrink: 0
                    }}
                  >
                    {missing ? (
                      <Icon name="help-circle" size={30} style={{ color: 'var(--danger)' }} />
                    ) : c.thumbnailUrl ? (
                      <img src={c.thumbnailUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : (
                      <Icon name={fallbackIcon(c)} size={30} style={{ color: 'var(--text-faint)' }} />
                    )}
                    <span
                      role="button"
                      title="Delete project"
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmDelete({ id: c.manifest.id, label: c.manifest.name })
                      }}
                      className="focus-ring"
                      style={{
                        position: 'absolute',
                        top: 5,
                        right: 5,
                        display: 'flex',
                        padding: 5,
                        borderRadius: 'var(--radius-sm)',
                        background: 'rgba(6, 10, 13, 0.6)',
                        color: 'var(--text-faint)',
                        cursor: 'pointer'
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.color = 'var(--danger)'
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.color = 'var(--text-faint)'
                      }}
                    >
                      <Icon name="trash" size={13} />
                    </span>
                  </div>
                  <div style={{ padding: '8px 10px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: isSelected ? 'var(--cyan-bright)' : 'var(--text)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {c.manifest.name}
                      </span>
                      {isActive && <Icon name="check" size={12} style={{ color: 'var(--cyan-bright)', flexShrink: 0 }} />}
                    </div>
                    {missing && (
                      <div style={{ fontSize: 10, color: 'var(--danger)', marginTop: 1 }}>Canvas type missing — delete or reinstall it</div>
                    )}
                    {!missing && !usable && <div style={{ fontSize: 10, color: 'var(--text-faint)', marginTop: 1 }}>Needs approval</div>}
                    {c.manifest.description && (
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--text-faint)',
                          marginTop: 4,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden'
                        }}
                      >
                        {c.manifest.description}
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <button className="btn btn-ghost" onClick={() => { onClose(); onCreateProject() }}>
            <Icon name="plus" size={14} />
            Create new project
          </button>
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={!selected} onClick={() => {
              if (selected) {
                const canvas = canvases.find(c => c.manifest.id === selected)
                if (canvas && needsBackendApproval(canvas)) {
                  setConfirmBackendApproval({ id: selected, label: canvas.manifest.name })
                } else {
                  onPick(selected)
                }
              }
            }}>
              Select
            </button>
          </div>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          title={`Delete project "${confirmDelete.label}"?`}
          body="This deletes the project and everything saved in it. This action cannot be undone."
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete
            setConfirmDelete(null)
            setSelected((cur) => (cur === target.id ? null : cur))
            onDeleteCanvas(target.id)
          }}
        />
      )}

      {confirmBackendApproval && (
        <ConfirmDialog
          title={`Approve backend for "${confirmBackendApproval.label}"?`}
          body="This project runs its own local program with full access to your files and network, not the sandboxed preview everything else uses."
          confirmLabel="Approve"
          onCancel={() => setConfirmBackendApproval(null)}
          onConfirm={() => {
            const target = confirmBackendApproval
            setConfirmBackendApproval(null)
            if (onApproveCanvas) {
              onApproveCanvas(target.id)
            }
            onPick(target.id)
          }}
        />
      )}
    </div>
  )
}
