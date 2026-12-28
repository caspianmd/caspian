import { Icon, type IconName } from '../components/icons'
import { HEADER_HEIGHT } from '../layoutConstants'

/** Shared top bar for every right-sidebar drawer (AI Models, Token Usage, Account,
 *  Sites, Backups, Updates, Support — and the pre-existing Copilot/History panels'
 *  own hand-rolled equivalent). Keeps every drawer's header level with the tab bar
 *  on the other side of the canvas-dock boundary, same as VersionHistoryPanel's.
 *  `onClose`, when given, renders an X at the far right that collapses the right
 *  sidebar back to just the rail — the same effect as clicking the active rail tab
 *  again, just reachable from inside the drawer too. */
export function DrawerHeader({ icon, title, onClose }: { icon: IconName; title: string; onClose?: () => void }): JSX.Element {
  return (
    <div
      className="drag-region"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        height: HEADER_HEIGHT,
        boxSizing: 'border-box',
        padding: '0 12px 0 18px',
        borderBottom: '1px solid var(--border)',
        flexShrink: 0
      }}
    >
      <Icon name={icon} size={15} style={{ color: 'var(--cyan-bright)' }} />
      <span style={{ fontWeight: 550, fontSize: 14 }}>{title}</span>
      {onClose && (
        <button
          onClick={onClose}
          title="Close"
          className="focus-ring"
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 28,
            height: 28,
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text-faint)',
            flexShrink: 0
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  )
}

/** Wraps a drawer's scrollable body under a `DrawerHeader`. */
export function DrawerBody({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div className="scroll-region" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 20 }}>
      {children}
    </div>
  )
}

export function DrawerShell({
  icon,
  title,
  onClose,
  children
}: {
  icon: IconName
  title: string
  onClose?: () => void
  children: React.ReactNode
}): JSX.Element {
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon={icon} title={title} onClose={onClose} />
      <DrawerBody>{children}</DrawerBody>
    </div>
  )
}
