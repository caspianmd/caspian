import { useState } from 'react'
import type { MissingTool } from '@shared/ipc'

type Os = 'windows' | 'macos' | 'linux'

function detectOs(): Os {
  const ua = navigator.userAgent
  if (/Windows/i.test(ua)) return 'windows'
  if (/Mac/i.test(ua)) return 'macos'
  return 'linux'
}

const OS_LABEL: Record<Os, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }

interface ToolInfo {
  name: string
  /** Where to download an installer, per OS. */
  download: Record<Os, string>
  /** Two ways to install from a terminal per OS — shown as "run this, or this". */
  commands: Record<Os, [string, string]>
}

const TOOLS: Record<MissingTool, ToolInfo> = {
  git: {
    name: 'Git',
    download: {
      windows: 'https://git-scm.com/download/win',
      macos: 'https://git-scm.com/download/mac',
      linux: 'https://git-scm.com/download/linux'
    },
    commands: {
      windows: ['winget install --id Git.Git -e', 'choco install git'],
      macos: ['brew install git', 'xcode-select --install'],
      linux: ['sudo apt install git', 'sudo dnf install git']
    }
  },
  python: {
    name: 'Python',
    download: {
      windows: 'https://www.python.org/downloads/windows/',
      macos: 'https://www.python.org/downloads/macos/',
      linux: 'https://www.python.org/downloads/source/'
    },
    commands: {
      windows: ['winget install --id Python.Python.3.12 -e', 'choco install python'],
      macos: ['brew install python', 'xcode-select --install'],
      linux: ['sudo apt install python3 python3-venv python3-pip', 'sudo dnf install python3 python3-pip']
    }
  },
  node: {
    name: 'Node.js',
    download: {
      windows: 'https://nodejs.org/en/download',
      macos: 'https://nodejs.org/en/download',
      linux: 'https://nodejs.org/en/download'
    },
    commands: {
      windows: ['winget install --id OpenJS.NodeJS.LTS -e', 'choco install nodejs-lts'],
      macos: ['brew install node', 'nvm install --lts'],
      linux: ['sudo apt install nodejs npm', 'sudo dnf install nodejs npm']
    }
  }
}

/** Shown in place of a plain error when Caspian needs a tool (Git to clone a repo, Python or Node.js to
 *  run a project's backend) that isn't installed: what went wrong, an install command for the user's
 *  own OS, an alternative command, and a download link — with a reminder to restart Caspian, since an
 *  already-running app doesn't see a newly-installed program on its PATH. */
export function MissingToolHelp({ tool, message }: { tool: MissingTool; message: string }): JSX.Element {
  const info = TOOLS[tool]
  const os = detectOs()
  const [primary, alternative] = info.commands[os]

  return (
    <div
      role="alert"
      style={{
        margin: '12px 0 0',
        padding: '12px 14px',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        textAlign: 'left'
      }}
    >
      <div style={{ fontSize: 13, color: 'var(--danger)', lineHeight: 1.5 }}>
        {message} Install {info.name} to continue:
      </div>
      <CommandRow command={primary} />
      <Or />
      <CommandRow command={alternative} />
      <Or />
      <button
        type="button"
        className="btn btn-ghost focus-ring"
        onClick={() => window.open(info.download[os], '_blank')}
        style={{ alignSelf: 'flex-start', fontSize: 12 }}
      >
        Download {info.name} for {OS_LABEL[os]}
      </button>
      <div style={{ fontSize: 11.5, color: 'var(--text-faint)', lineHeight: 1.5 }}>
        Run a command in a terminal (Terminal on macOS/Linux, PowerShell on Windows). After installing, restart Caspian so it can
        find {info.name}, then try again.
      </div>
    </div>
  )
}

export function Or(): JSX.Element {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-faint)', fontSize: 11 }}>
      <span style={{ flex: 1, height: 1, background: 'var(--border-soft)' }} />
      or
      <span style={{ flex: 1, height: 1, background: 'var(--border-soft)' }} />
    </div>
  )
}

export function CommandRow({ command }: { command: string }): JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <code
        style={{
          flex: 1,
          minWidth: 0,
          padding: '7px 10px',
          borderRadius: 6,
          background: 'var(--bg-deep)',
          border: '1px solid var(--border-soft)',
          fontFamily: 'var(--font-mono)',
          fontSize: 12,
          overflowX: 'auto',
          whiteSpace: 'nowrap',
          userSelect: 'all'
        }}
      >
        {command}
      </code>
      <button
        type="button"
        className="btn btn-ghost focus-ring"
        style={{ padding: '4px 10px', fontSize: 12, flexShrink: 0 }}
        onClick={() => {
          void navigator.clipboard
            .writeText(command)
            .then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            })
            .catch(() => undefined)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}
