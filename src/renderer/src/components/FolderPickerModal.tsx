import { useState } from 'react'
import { Icon } from './icons'

interface FolderPickerModalProps {
  folders: string[]
  itemLabel: string
  onPick: (relPath: string) => void
  onClose: () => void
}

/** Used by "Move file to…" — lists every folder (plus vault root) for the user to pick a
 *  destination. */
export function FolderPickerModal({ folders, itemLabel, onPick, onClose }: FolderPickerModalProps): JSX.Element {
  const [selected, setSelected] = useState<string>('')
  const options = ['', ...[...folders].sort()]

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(6, 10, 13, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 250 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        style={{
          width: 400,
          maxHeight: 480,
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
          <div style={{ fontWeight: 600, fontSize: 14 }}>Move "{itemLabel}"</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>Choose a destination folder.</div>
        </div>

        <div className="scroll-region" style={{ flex: 1, padding: 6, minHeight: 120 }}>
          {options.map((f) => (
            <button
              key={f}
              onClick={() => setSelected(f)}
              onDoubleClick={() => onPick(f)}
              className="focus-ring"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                textAlign: 'left',
                padding: '7px 10px',
                borderRadius: 'var(--radius-sm)',
                fontSize: 13,
                color: selected === f ? 'var(--cyan-bright)' : 'var(--text)',
                background: selected === f ? 'var(--cyan-glow)' : 'transparent'
              }}
            >
              <Icon name="folder" size={14} style={{ color: 'var(--text-faint)' }} />
              {f === '' ? 'Top level' : f}
            </button>
          ))}
        </div>

        <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onPick(selected)}>
            Move
          </button>
        </div>
      </div>
    </div>
  )
}
