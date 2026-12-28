import { Icon, type IconName } from './icons'

export type SidebarPanel = 'files'

interface IconRailProps {
  activePanel: SidebarPanel
  sidebarCollapsed: boolean
  onSelectPanel: (panel: SidebarPanel) => void
}

export function IconRail({ activePanel, sidebarCollapsed, onSelectPanel }: IconRailProps): JSX.Element {
  return (
    <div
      className="drag-region"
      style={{
        width: 44,
        minWidth: 44,
        height: '100%',
        background: 'var(--bg-deep)',
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '10px 0',
        gap: 2
      }}
    >
      <RailButton icon="panel-left" title="Files" active={!sidebarCollapsed && activePanel === 'files'} onClick={() => onSelectPanel('files')} />
    </div>
  )
}

function RailButton({
  icon,
  title,
  active,
  onClick
}: {
  icon: IconName
  title: string
  active?: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button
      title={title}
      onClick={onClick}
      className="focus-ring"
      style={{
        width: 32,
        height: 32,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 'var(--radius-sm)',
        color: active ? 'var(--cyan-bright)' : 'var(--text-muted)',
        background: active ? 'var(--cyan-glow)' : 'transparent'
      }}
      onMouseEnter={(e) => {
        if (!active) e.currentTarget.style.background = 'var(--bg-elevated)'
      }}
      onMouseLeave={(e) => {
        if (!active) e.currentTarget.style.background = 'transparent'
      }}
    >
      <Icon name={icon} size={17} />
    </button>
  )
}
