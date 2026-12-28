import { LogoMark } from '../components/Logo'

/** Host-rendered so the starter view can open and focus Chat without iframe access. */
export function EmptyProjectCanvas({ chatOpen, onOpenChat }: {
  chatOpen: boolean
  onOpenChat: () => void
}): JSX.Element {
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'var(--bg-deep)', overflow: 'auto', padding: 24, textAlign: 'center' }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: 480 }}>
        <LogoMark size={40} />
        <h2 style={{ margin: '20px 0 8px', fontSize: 24, fontWeight: 500, lineHeight: 1.3, color: 'var(--text)' }}>Interactive Canvas for your project</h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: 'var(--text-muted)' }}>Describe what you want in Chat to begin building it.</p>
        {!chatOpen && <button className="btn btn-primary focus-ring" onClick={onOpenChat} style={{ marginTop: 20 }}>Open Chat</button>}
      </div>
    </div>
  )
}
