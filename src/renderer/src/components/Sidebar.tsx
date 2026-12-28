import { useRef, useState } from 'react'
import type { VaultInfo } from '@shared/types'
import { api } from '../lib/api'
import { ContextMenu, type ContextMenuState, type MenuEntry } from './ContextMenu'
import { Icon } from './icons'
import { LogoMark } from './Logo'
import { HEADER_HEIGHT } from '../layoutConstants'

interface SidebarProps {
  vault: VaultInfo
  collapsed: boolean
  width: number
  onResize: (width: number) => void
  panelTitle: string
  onSwitchVault: (path: string) => void
  onPickVault: () => void
  onCloseVault: () => void
  children: JSX.Element
}

const MIN_WIDTH = 200
const MAX_WIDTH = 480

export function Sidebar({ vault, collapsed, width, onResize, panelTitle, onSwitchVault, onPickVault, onCloseVault, children }: SidebarProps): JSX.Element | null {
  const dragging = useRef(false)
  const [menu, setMenu] = useState<ContextMenuState | null>(null)

  if (collapsed) return null

  function startResize(e: React.MouseEvent): void {
    e.preventDefault()
    dragging.current = true
    const startX = e.clientX
    const startWidth = width

    function onMove(ev: MouseEvent): void {
      if (!dragging.current) return
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)))
      onResize(next)
    }
    function onUp(): void {
      dragging.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  async function openVaultSwitcher(e: React.MouseEvent): Promise<void> {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const recent = await api.vaultListRecent()
    const others = recent.filter((v) => v.path !== vault.path)

    const items: MenuEntry[] = [{ type: 'item', label: vault.name, icon: 'check', disabled: true }]
    if (others.length > 0) {
      items.push({ type: 'separator' })
      for (const v of others) {
        items.push({ type: 'item', label: v.name, onClick: () => onSwitchVault(v.path) })
      }
    }
    items.push(
      { type: 'separator' },
      { type: 'item', label: 'Open another folder…', icon: 'vault', onClick: onPickVault },
      { type: 'item', label: 'Close folder', icon: 'close', onClick: onCloseVault }
    )

    setMenu({ x: rect.left, y: rect.bottom + 6, items })
  }

  return (
    <div
      style={{
        width,
        minWidth: width,
        height: '100%',
        background: 'var(--bg-surface)',
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative'
      }}
    >
      <div
        className="drag-region"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: HEADER_HEIGHT,
          boxSizing: 'border-box',
          padding: '0 10px 0 12px',
          borderBottom: '1px solid var(--border)'
        }}
      >
        <LogoMark size={16} />
        <button
          onClick={(e) => void openVaultSwitcher(e)}
          title="Switch folder"
          className="btn btn-ghost focus-ring"
          style={{ flex: 1, justifyContent: 'flex-start', gap: 7, padding: '6px 8px', overflow: 'hidden' }}
        >
          <Icon name="vault-switch" size={13} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
          <div style={{ overflow: 'hidden', textAlign: 'left' }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {vault.name}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{panelTitle}</div>
          </div>
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>{children}</div>

      <div
        onMouseDown={startResize}
        style={{ position: 'absolute', top: 0, right: -3, width: 6, height: '100%', cursor: 'col-resize', zIndex: 10 }}
      />

      {menu && <ContextMenu state={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}
