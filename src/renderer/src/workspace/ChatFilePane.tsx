import { DockTab } from '../canvas/CanvasDock'
import { Icon } from '../components/icons'
import { HEADER_HEIGHT } from '../layoutConstants'
import { CodeView } from './CodeView'

interface ChatFilePaneProps {
  /** Relative paths of the open files, in tab order — the same tabs Chat + Canvas shows. */
  tabs: string[]
  activeTab: string
  refreshToken: number
  onSelectTab: (relPath: string) => void
  onCloseTab: (relPath: string) => void
  /** Hides the pane; the tabs stay open for the next file opened or Chat + Canvas. */
  onHide: () => void
}

/** The file editor beside the conversation in Chat mode. Chat + Canvas shows the same
 *  files as tabs in front of the canvas instead (see CanvasDock). */
export function ChatFilePane({ tabs, activeTab, refreshToken, onSelectTab, onCloseTab, onHide }: ChatFilePaneProps): JSX.Element {
  return (
    <div style={{ flex: '1 1 50%', minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)', background: 'var(--bg-deep)' }}>
      <div
        className="drag-region"
        style={{
          display: 'flex',
          alignItems: 'stretch',
          height: HEADER_HEIGHT,
          boxSizing: 'border-box',
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-surface)',
          flexShrink: 0
        }}
      >
        <div className="scroll-region" style={{ display: 'flex', alignItems: 'stretch', overflowX: 'auto', overflowY: 'hidden', minWidth: 0, flex: 1 }}>
          {tabs.map((relPath) => (
            <DockTab
              key={relPath}
              label={relPath.split('/').pop() ?? relPath}
              title={relPath}
              icon="code"
              active={relPath === activeTab}
              onClick={() => onSelectTab(relPath)}
              onClose={() => onCloseTab(relPath)}
            />
          ))}
        </div>
        <button
          title="Hide the file editor"
          onClick={onHide}
          className="btn btn-ghost focus-ring"
          style={{ alignSelf: 'center', margin: '0 8px', padding: 6, color: 'var(--text-muted)', display: 'inline-flex' }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <CodeView key={activeTab} relPath={activeTab} refreshToken={refreshToken} />
      </div>
    </div>
  )
}
