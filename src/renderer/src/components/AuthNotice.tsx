/** Visible, announced feedback for account actions. */
export function AuthNotice({ kind, children }: { kind: 'success' | 'error'; children: React.ReactNode }): JSX.Element {
  const color = kind === 'success' ? 'var(--success)' : 'var(--danger)'
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} style={{ marginTop: 10, padding: '10px 12px', border: `1px solid ${color}`, borderRadius: 'var(--radius-sm)', background: `color-mix(in srgb, ${color} 10%, transparent)`, color, fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
      {children}
    </div>
  )
}
