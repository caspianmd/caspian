import type { RepoRequirement } from '@shared/ipc'
import { CommandRow, Or } from './MissingToolHelp'
import { Icon } from './icons'

/** Shown right after a repository is cloned and BEFORE any build work starts, when it needs something this computer
 *  doesn't have. Missing programs block the build (there is no "continue anyway" — it would fail after the user paid
 *  for it); hardware/OS mismatches are warnings the user may override. The list scrolls inside the card, so the
 *  buttons are always reachable however much there is to read. */
export function RepoRequirementsModal({
  repoName,
  requirements,
  checking,
  onRecheck,
  onCancel,
  onContinue
}: {
  repoName: string
  requirements: RepoRequirement[]
  checking: boolean
  onRecheck: () => void
  onCancel: () => void
  onContinue: () => void
}): JSX.Element {
  const unmet = requirements.filter((r) => !r.met)
  const blocking = unmet.filter((r) => r.blocking)
  const warnings = unmet.filter((r) => !r.blocking)
  const canContinue = blocking.length === 0

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="This repository needs more on your computer"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 13, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 270,
        padding: 16
      }}
    >
      <div
        style={{
          width: 560,
          maxWidth: '100%',
          maxHeight: '85vh',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative'
        }}
      >
        <button
          type="button"
          aria-label="Close"
          title="Close"
          className="focus-ring"
          onClick={onCancel}
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            width: 26,
            height: 26,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text-faint)'
          }}
        >
          <Icon name="close" size={15} />
        </button>

        <div style={{ padding: '20px 22px 8px', paddingRight: 48 }}>
          <div style={{ fontSize: 16, fontWeight: 600 }}>
            {canContinue ? 'Your computer may not match this repository' : `${repoName} needs more on your computer`}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4, lineHeight: 1.5 }}>
            {canContinue
              ? 'Nothing is missing that would stop it, but the repository asks for things this computer may not have.'
              : "Caspian can't run this repository until the following is installed. Nothing has been built yet — install it first so the build doesn't fail after you've paid for it."}
          </div>
        </div>

        <div className="scroll-region" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 22px 12px' }}>
          {[...blocking, ...warnings].map((r) => (
            <div
              key={r.id}
              style={{
                marginTop: 10,
                padding: '12px 14px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    letterSpacing: 0.4,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: r.blocking ? 'var(--danger-glow, rgba(248,113,113,0.15))' : 'var(--cyan-glow)',
                    color: r.blocking ? 'var(--danger)' : 'var(--text)'
                  }}
                >
                  {r.blocking ? 'REQUIRED' : 'HEADS UP'}
                </span>
                <span style={{ fontWeight: 600, fontSize: 13.5 }}>{r.name}</span>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>{r.why}</div>
              {r.kind === 'tool' && r.installCommands && r.installCommands.length > 0 && (
                <>
                  <CommandRow command={r.installCommands[0]} />
                  {r.installCommands[1] && (
                    <>
                      <Or />
                      <CommandRow command={r.installCommands[1]} />
                    </>
                  )}
                </>
              )}
              {r.installUrl && (
                <button
                  type="button"
                  className="btn btn-ghost focus-ring"
                  style={{ alignSelf: 'flex-start', fontSize: 12 }}
                  onClick={() => window.open(r.installUrl, '_blank')}
                >
                  Download {r.name}
                </button>
              )}
              {!r.blocking && (
                <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>You can still continue, but it may run slowly or not at all.</div>
              )}
            </div>
          ))}
          {blocking.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--text-faint)', lineHeight: 1.5, marginTop: 12 }}>
              Run a command in a terminal (PowerShell on Windows). After installing, restart Caspian so it can find the new program,
              then clone the repository again.
            </div>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 10,
            padding: '12px 22px 16px',
            borderTop: '1px solid var(--border-soft)',
            flexShrink: 0
          }}
        >
          <button className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-ghost" onClick={onRecheck} disabled={checking}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
          {canContinue && (
            <button className="btn btn-primary" onClick={onContinue}>
              Continue anyway
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
