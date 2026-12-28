import { ISSUES_URL } from '@shared/ipc'
import { DrawerShell } from './DrawerHeader'

/** Right-sidebar Support drawer — moved out of the old Settings modal verbatim. */
export function SupportPanel({ onClose }: { onClose?: () => void }): JSX.Element {
  return (
    <DrawerShell icon="help-circle" title="Support" onClose={onClose}>
      <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0, lineHeight: 1.6 }}>
        Questions, requests and bugs go to{' '}
        <a href={ISSUES_URL} onClick={(e) => { e.preventDefault(); window.open(ISSUES_URL, '_blank') }}>
          GitHub issues
        </a>
        .
      </p>
    </DrawerShell>
  )
}
