/** Chat alone, or Chat beside the project's canvas. Files open in either. */
import type { WorkspaceMode } from '@shared/workspaceMode'
export type { WorkspaceMode } from '@shared/workspaceMode'

/** Workspace modes pinned above the project tools in the right icon rail. */
export function CodeModeSwitch({
  mode,
  onChange
}: {
  mode: WorkspaceMode
  onChange: (mode: WorkspaceMode) => void
}): JSX.Element {
  return (
    <div>
      <div
        role="group"
        aria-label="Workspace mode"
        style={{
          display: 'flex',
          flexDirection: 'column',
          padding: 2,
          gap: 2,
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-soft)'
        }}
      >
        <Segment label="Chat" active={mode === 'chat'} onClick={() => onChange('chat')} />
        <Segment label="Chat + Canvas" active={mode === 'canvas'} onClick={() => onChange('canvas')} />
      </div>
    </div>
  )
}

function Segment({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }): JSX.Element {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className="focus-ring"
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding: '4px 2px',
        fontSize: 11.5,
        whiteSpace: 'nowrap',
        fontWeight: 600,
        borderRadius: 4,
        color: active ? 'var(--text)' : 'var(--text-faint)',
        background: active ? 'var(--bg-surface)' : 'transparent',
        boxShadow: active ? 'var(--shadow-sm)' : 'none'
      }}
    >
      {label}
    </button>
  )
}
