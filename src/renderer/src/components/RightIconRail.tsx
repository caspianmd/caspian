import { Icon, type IconName } from './icons'
import { CodeModeSwitch } from './CodeModeSwitch'
import type { WorkspaceMode } from './CodeModeSwitch'
import { HEADER_HEIGHT, RIGHT_RAIL_WIDTH } from '../layoutConstants'

export type RightPanel =
  | 'copilot'
  | 'context'
  | 'database'
  | 'project-settings'
  | 'history'
  | 'token-usage'
  | 'ai-models'
  | 'plugins'
  | 'skills'
  | 'tasks'
  | 'backups'
  | 'updates'
  | 'support'

export const RIGHT_PANELS: readonly RightPanel[] = [
  'copilot',
  'context',
  'database',
  'project-settings',
  'history',
  'token-usage',
  'ai-models',
  'plugins',
  'skills',
  'tasks',
  'backups',
  'updates',
  'support'
]

interface RightIconRailProps {
  activePanel: RightPanel | null
  onSelectPanel: (panel: RightPanel) => void
  /** Chat / no-code / code workspace switch. */
  workspaceMode: WorkspaceMode
  onWorkspaceModeChange: (mode: WorkspaceMode) => void
  /** The active project's context.md has structural problems — the Context tab gets a red "!". */
  /** The first thing wrong with the project's context file, if it is broken. */
  contextProblem?: { line?: number; message: string }
  contextEmpty: boolean
  /** A line in the context file worth a look; Copilot still updates it. */
  contextWarning?: { line?: number; message: string }
  /** A project is open — shows its Project Settings tab. */
  hasProject: boolean
  /** The open project has "User registration" on — shows the Database tab. */
  showDatabase: boolean
  /** Opens the import dialog for the active project, or skills when no project is active. */
  /** A candidate awaiting review, a change in flight, or a failed one — Copilot gets a
   *  pulse dot so it's obvious something needs a look even with the panel closed. */
  needsAttention?: boolean
  /** "Close folder" at the very bottom — an action, not a drawer tab (nothing to show,
   *  it just leaves the vault back to the picker screen). Moved here from the left rail. */
  onCloseVault: () => void
}

/** Mirrors the left `IconRail` on the opposite edge: a fixed-width strip of tabs that
 *  switches which panel occupies the workspace's right-hand space — clicking the active
 *  one again collapses it, same as the left rail's Files/Search. Grouped into: the canvas
 *  workspace tabs (Copilot / Context / History), the settings tabs (AI models /
 *  Token Usage / Backups), and
 *  Updates + Support. Always visible (not itself collapsible) so there's always a way
 *  back in, and its own top spacer keeps every tab clear of the OS-drawn window controls
 *  (see RIGHT_RAIL_WIDTH's doc comment). */
export function RightIconRail({
  activePanel,
  onSelectPanel,
  workspaceMode,
  onWorkspaceModeChange,
  contextProblem,
  contextEmpty,
  contextWarning,
  hasProject,
  showDatabase,
  needsAttention,
  onCloseVault
}: RightIconRailProps): JSX.Element {

  return (
    <div
      className="drag-region"
      style={{
        width: RIGHT_RAIL_WIDTH,
        minWidth: RIGHT_RAIL_WIDTH,
        height: '100%',
        minHeight: 0,
        background: 'var(--bg-deep)',
        borderLeft: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden'
      }}
    >
      {/* Keeps every tab below the OS-drawn minimize/maximize/close cluster. */}
      <div style={{ height: `max(${HEADER_HEIGHT}px, calc(env(titlebar-area-y, 0px) + env(titlebar-area-height, ${HEADER_HEIGHT}px)))`, flexShrink: 0 }} />
      <div className="no-drag" style={{ padding: '12px 8px 0', flexShrink: 0 }}>
        <CodeModeSwitch mode={workspaceMode} onChange={onWorkspaceModeChange} />
        <Divider />
      </div>
      <div className="no-drag" style={{ display: 'flex', flexDirection: 'column', padding: '0 8px 12px', gap: 4, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <RailTab
          icon="message"
          label="Chat"
          active={activePanel === 'copilot'}
          badge={needsAttention}
          onClick={() => onSelectPanel('copilot')}
        />
        <RailTab
          icon="docs"
          label="Context"
          active={activePanel === 'context'}
          alert={contextProblem && `The context file needs fixing — ${contextProblem.line ? `line ${contextProblem.line}: ` : ''}${contextProblem.message}`}
          warning={contextWarning && `${contextWarning.line ? `Context line ${contextWarning.line}: ` : ''}${contextWarning.message}`}
          hint={contextEmpty ? 'No project context yet — add one so every tool knows what this project is' : undefined}
          onClick={() => onSelectPanel('context')}
        />
        {showDatabase && (
          <RailTab icon="database" label="Database" active={activePanel === 'database'} onClick={() => onSelectPanel('database')} />
        )}
        <RailTab icon="history" label="History" active={activePanel === 'history'} onClick={() => onSelectPanel('history')} />
        {hasProject && (
          <RailTab
            icon="sliders"
            label="Project Settings"
            active={activePanel === 'project-settings'}
            onClick={() => onSelectPanel('project-settings')}
          />
        )}

        <Divider />

        <RailTab icon="cpu" label="AI models" active={activePanel === 'ai-models'} onClick={() => onSelectPanel('ai-models')} />
        <RailTab icon="plug" label="Plugins" active={activePanel === 'plugins'} onClick={() => onSelectPanel('plugins')} />
        <RailTab icon="docs" label="Skills" active={activePanel === 'skills'} onClick={() => onSelectPanel('skills')} />
        <RailTab
          icon="bar-chart"
          label="Token Usage"
          active={activePanel === 'token-usage'}
          onClick={() => onSelectPanel('token-usage')}
        />
        <RailTab icon="activity" label="Tasks" active={activePanel === 'tasks'} onClick={() => onSelectPanel('tasks')} />
        <RailTab
          icon="archive"
          label="Backups"
          active={activePanel === 'backups'}
          onClick={() => onSelectPanel('backups')}
        />

        <Divider />

        <RailTab icon="refresh" label="Updates" active={activePanel === 'updates'} onClick={() => onSelectPanel('updates')} />
        <RailTab icon="help-circle" label="Support" active={activePanel === 'support'} onClick={() => onSelectPanel('support')} />

        <Divider />

        <RailTab icon="close" label="Close folder" active={false} onClick={onCloseVault} />
      </div>
    </div>
  )
}

function Divider(): JSX.Element {
  return <div style={{ height: 1, flexShrink: 0, background: 'var(--border-soft)', margin: '6px 4px' }} />
}

function RailTab({
  icon,
  label,
  active,
  badge,
  alert,
  warning,
  hint,
  onClick
}: {
  icon: IconName
  label: string
  active: boolean
  badge?: boolean
  /** Something in this tab is broken, and what — a red "!" at the right edge. */
  alert?: string
  /** Something worth a look, that stops nothing — an amber "!". */
  warning?: string
  /** Something worth adding, not a fault — a neutral dot. */
  hint?: string
  onClick: () => void
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      className="focus-ring"
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        padding: '9px 9px',
        borderRadius: 'var(--radius-button)',
        fontSize: 13,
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
      <Icon name={icon} size={15} style={{ flexShrink: 0 }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      {alert && (
        <span title={alert} aria-label={alert} style={{ marginLeft: 'auto', display: 'flex', color: 'var(--danger)' }}>
          <Icon name="alert" size={14} />
        </span>
      )}
      {!alert && warning && (
        <span title={warning} aria-label={warning} style={{ marginLeft: 'auto', display: 'flex', color: 'var(--warning, #d9a441)' }}>
          <Icon name="alert" size={14} />
        </span>
      )}
      {!alert && !warning && hint && (
        <span title={hint} aria-label={hint} role="img" style={{ marginLeft: 'auto', width: 7, height: 7, borderRadius: '50%', background: 'var(--text-faint)' }} />
      )}
      {badge && (
        <span
          className="caspian-pulse"
          style={{ position: 'absolute', top: 6, right: 8, width: 6, height: 6, borderRadius: '50%', background: 'var(--cyan-bright)' }}
        />
      )}
    </button>
  )
}
