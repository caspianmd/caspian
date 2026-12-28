import type { RepoFit } from '@shared/ipc'

const LEVEL: Record<RepoFit['level'], { label: string; color: string; bg: string }> = {
  good: { label: 'Likely to work', color: 'var(--success, #3fb27f)', bg: 'rgba(63,178,127,0.12)' },
  fair: { label: 'Might work', color: 'var(--warning, #d9a441)', bg: 'rgba(217,164,65,0.13)' },
  risky: { label: 'Unlikely to work as-is', color: 'var(--danger, #e5484d)', bg: 'rgba(229,72,77,0.12)' }
}

const MARK = { good: '✓', caution: '!', risk: '✕' } as const
const MARK_COLOR = { good: 'var(--success, #3fb27f)', caution: 'var(--warning, #d9a441)', risk: 'var(--danger, #e5484d)' } as const

/** The review screen's "how likely is this repository to work?" rating — a rule-of-thumb read of what it is, not
 *  a promise; the copy says so. Worst news first, in a bounded, scrollable list. */
export function RepoFitCard({ fit }: { fit: RepoFit }): JSX.Element {
  const l = LEVEL[fit.level]
  return (
    <div
      style={{
        marginBottom: 12,
        padding: '10px 12px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <span style={{ padding: '2px 9px', borderRadius: 999, fontSize: 11.5, fontWeight: 700, color: l.color, background: l.bg }}>
          {l.label}
        </span>
        <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>A rule-of-thumb read of the repository, not a guarantee.</span>
      </div>
      <ul className="scroll-region" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 160, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
        {fit.reasons.map((r, i) => (
          <li key={i} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.45, color: 'var(--text-muted)' }}>
            <span aria-hidden style={{ width: 14, flexShrink: 0, fontWeight: 700, color: MARK_COLOR[r.tone], textAlign: 'center' }}>
              {MARK[r.tone]}
            </span>
            <span>{r.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
