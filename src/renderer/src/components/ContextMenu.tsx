import { useEffect, useRef, useState } from 'react'
import { Icon, type IconName } from './icons'

export interface MenuAction {
  type: 'item'
  label: string
  icon?: IconName
  danger?: boolean
  disabled?: boolean
  onClick?: () => void
  submenu?: MenuEntry[]
}

export interface MenuSeparator {
  type: 'separator'
}

export type MenuEntry = MenuAction | MenuSeparator

export interface ContextMenuState {
  x: number
  y: number
  items: MenuEntry[]
}

interface ContextMenuProps {
  state: ContextMenuState
  onClose: () => void
}

/** Anchored popup menu with one level of submenu — used for file/folder rows, tabs, and
 *  the canvas picker. Closes itself on outside click or Escape. */
export function ContextMenu({ state, onClose }: ContextMenuProps): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onDown(e: MouseEvent): void {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const width = 240
  const left = Math.min(state.x, window.innerWidth - width - 8)
  const top = Math.min(state.y, window.innerHeight - 8)

  return (
    <div
      ref={ref}
      style={{
        position: 'fixed',
        left,
        top,
        width,
        zIndex: 300,
        transform: top > window.innerHeight - 300 ? 'translateY(-100%)' : undefined
      }}
    >
      <MenuList items={state.items} onClose={onClose} />
    </div>
  )
}

function MenuList({ items, onClose }: { items: MenuEntry[]; onClose: () => void }): JSX.Element {
  const [openSubmenu, setOpenSubmenu] = useState<number | null>(null)

  return (
    <div
      className="scroll-region"
      style={{
        background: 'var(--bg-elevated)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: 'var(--shadow-md)',
        padding: 4,
        maxHeight: '70vh'
      }}
    >
      {items.map((entry, i) => {
        if (entry.type === 'separator') {
          return <div key={i} style={{ height: 1, background: 'var(--border-soft)', margin: '4px 6px' }} />
        }
        const hasSubmenu = !!entry.submenu && entry.submenu.length > 0
        return (
          <div key={i} style={{ position: 'relative' }} onMouseEnter={() => setOpenSubmenu(hasSubmenu ? i : null)}>
            <button
              disabled={entry.disabled}
              onClick={() => {
                if (hasSubmenu) return
                entry.onClick?.()
                onClose()
              }}
              className="focus-ring"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                width: '100%',
                textAlign: 'left',
                padding: '7px 9px',
                borderRadius: 'var(--radius-sm)',
                fontSize: 13,
                color: entry.disabled ? 'var(--text-faint)' : entry.danger ? 'var(--danger)' : 'var(--text)',
                background: openSubmenu === i ? 'var(--bg-elevated-hover)' : 'transparent',
                opacity: entry.disabled ? 0.5 : 1
              }}
              onMouseEnter={(e) => {
                if (!entry.disabled) e.currentTarget.style.background = 'var(--bg-elevated-hover)'
              }}
              onMouseLeave={(e) => {
                if (openSubmenu !== i) e.currentTarget.style.background = 'transparent'
              }}
            >
              {entry.icon && <Icon name={entry.icon} size={15} />}
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {entry.label}
              </span>
              {hasSubmenu && <Icon name="chevron-right" size={14} style={{ color: 'var(--text-faint)' }} />}
            </button>

            {hasSubmenu && openSubmenu === i && (
              <div style={{ position: 'absolute', left: '100%', top: -4, marginLeft: 2, width: 220 }}>
                <MenuList items={entry.submenu!} onClose={onClose} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
