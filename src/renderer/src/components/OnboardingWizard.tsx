import type { CSSProperties } from 'react'
import { REPO_URL } from '@shared/ipc'
import { useState } from 'react'
import { api } from '../lib/api'


const label: CSSProperties = { fontSize: 12, color: 'var(--text-faint)', display: 'block' }
const muted: CSSProperties = { color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.6 }
const code: CSSProperties = {
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border-soft)',
  borderRadius: 'var(--radius-button)',
  padding: '8px 10px',
  fontSize: 12,
  fontFamily: 'var(--font-mono, monospace)',
  wordBreak: 'break-all',
  whiteSpace: 'pre-wrap'
}

interface OnboardingWizardProps {
  /** The Workbench just created — where a person's own AI tools should work. */
  workbenchPath: string
  /** Called once onboarding is done (or skipped), after `onboardingCompleted` is saved,
   *  so it never shows again. */
  onFinish: () => void
}

/** First-run onboarding, shown once right after the very first "Create a new folder" (see
 *  App.tsx): how to point your own AI tools at the docs and this folder. */
export function OnboardingWizard({ workbenchPath, onFinish }: OnboardingWizardProps): JSX.Element {
  async function finish(): Promise<void> {
    await api.appSetPrefs({ onboardingCompleted: true }).catch(() => undefined)
    onFinish()
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 13, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 300
      }}
    >
      <div
        style={{
          width: 460,
          maxHeight: '86vh',
          overflowY: 'auto',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-md)',
          padding: 26
        }}
      >
        <ScaffoldingStep workbenchPath={workbenchPath} onDone={() => void finish()} />
      </div>
    </div>
  )
}

function ScaffoldingStep({ workbenchPath, onDone }: { workbenchPath: string; onDone: () => void }): JSX.Element {
  const prompt = `Read the docs at ${REPO_URL}, then build my projects the way they describe, in my Caspian folder: ${workbenchPath}`
  const [copied, setCopied] = useState(false)
  function copy(): void {
    void navigator.clipboard.writeText(prompt).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <>
      <div style={{ fontWeight: 650, fontSize: 18, marginBottom: 4 }}>Build with your own AI tools</div>
      <p style={{ ...muted, margin: '0 0 16px' }}>
        Point Claude, Codex or any other AI tool you use at Caspian's{' '}
        <a href={REPO_URL} onClick={(e) => { e.preventDefault(); window.open(REPO_URL, '_blank') }} style={{ textDecoration: 'underline' }}>
          docs
        </a>{' '}
        on how to build projects, and at your Caspian folder to work in them. Projects they make there show up in Caspian. To build
        inside Caspian instead, pick your tool above Chat’s message box, or add your own OpenRouter key under AI models.
      </p>
      <div style={{ ...label, marginBottom: 4 }}>Your Caspian folder</div>
      <div style={code}>{workbenchPath}</div>
      <div style={{ ...label, margin: '14px 0 4px' }}>Paste this into your AI tool to start</div>
      <div style={code}>{prompt}</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn" onClick={copy}>
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button className="btn btn-primary" onClick={onDone}>
            Done
          </button>
        </div>
      </div>
    </>
  )
}
