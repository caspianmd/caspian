import { useEffect, useState } from 'react'
import { CASPIAN_PRO, type LocalToolUsage, type TokenUsageState } from '@shared/ipc'
import { api } from '../lib/api'
import { DrawerShell } from './DrawerHeader'

function fmtTokens(n: number): string {
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`
}

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

function modelLabel(modelId: string): string {
  return CASPIAN_PRO.models.find((m) => m.id === modelId)?.label ?? modelId
}

const muted = { fontSize: 12, color: 'var(--text-faint)', lineHeight: 1.6 } as const

/** "18:00" today, "Tue 18:00" otherwise — as the CLI's `formatReset`. */
function fmtReset(resetsAt: number): string {
  const d = new Date(resetsAt * 1000)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hm}`
}

/** Limits read longer ago than this get "as of …": the plan is shared with the user's own
 *  sessions of the tool, which caspian doesn't see, so it only refreshes on caspian's calls. */
const STALE_MS = 5 * 60_000

/** The text beside one tool's bar — the same line as the CLI header's (cli/src/usage.ts `usageLine`). */
function toolUsageText(t: LocalToolUsage): string {
  const tokens = t.tokensToday ? `${fmtTokens(t.tokensToday)} tokens via Caspian today` : ''
  const top = t.windows[0]
  if (!top) {
    const none = !t.reportsLimits ? "doesn't report limits" : t.limitsAt ? '' : 'no limit data yet'
    return [none, tokens].filter(Boolean).join(' · ')
  }
  const parts = t.windows.map((w) => `${w.name} ${Math.round(w.used * 100)}%`)
  if (top.resetsAt && top.used > 0) parts.push(`resets ${fmtReset(top.resetsAt)}`)
  if (t.limitsAt && Date.now() - t.limitsAt > STALE_MS) parts.push(`as of ${timeAgo(new Date(t.limitsAt).toISOString())}`)
  if (tokens) parts.push(tokens)
  return parts.join(' · ')
}

/** One bar per installed tool: how much of its plan's fullest window is used — cyan, amber from
 *  75%, red from 90% — as the caspian CLI's header shows. Local, so no sign-in needed. */
function ToolUsageBars({ tools }: { tools: LocalToolUsage[] | null }): JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 12.5, fontWeight: 600 }}>Your AI tools</div>
      {tools === null ? (
        <div style={muted}>Loading…</div>
      ) : tools.length === 0 ? (
        <div style={muted}>No AI tools found on this computer (Claude, Codex, Gemini, Cursor, Devin, Grok).</div>
      ) : (
        tools.map((t) => {
          const used = t.windows[0]?.used ?? null
          const tone = used === null ? 'var(--text-faint)' : used >= 0.9 ? 'var(--danger)' : used >= 0.75 ? 'var(--warning)' : 'var(--cyan-bright)'
          return (
            <div key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t.label}</span>
                {used !== null && <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 600, color: used >= 0.75 ? tone : undefined }}>{Math.round(used * 100)}%</span>}
              </div>
              <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
                {used !== null && <div style={{ width: `${Math.min(100, Math.round(used * 100))}%`, height: '100%', background: tone }} />}
              </div>
              <div style={{ fontSize: 11, color: used !== null && used >= 0.75 ? tone : 'var(--text-faint)', lineHeight: 1.5 }}>{toolUsageText(t)}</div>
            </div>
          )
        })
      )}
    </div>
  )
}

/** Token Usage drawer: a plan-usage bar per installed local AI tool (no account needed — read
 *  from the usage file the app shares with the caspian CLI), then what this
 *  computer used, per model
 *  (recorded from each call's response — see `recordTokenUsage` in main/appSettings.ts). */
export function TokenUsagePanel({ onClose }: { onClose?: () => void }): JSX.Element {
  const [usage, setUsage] = useState<TokenUsageState | null>(null)
  /** undefined until the prefs load. */
  const [smallSteps, setSmallSteps] = useState<boolean | undefined>(undefined)

  useEffect(() => {
    void api.appGetPrefs().then((p) => setSmallSteps(p.projectAgent))
  }, [])

  async function toggleSmallSteps(): Promise<void> {
    const next = !smallSteps
    setSmallSteps(next)
    await api.appSetPrefs({ projectAgent: next })
  }

  useEffect(() => {
    void api.appGetTokenUsage().then(setUsage)
    return api.onTokenUsageChanged(setUsage)
  }, [])

  /** null while loading. */
  const [tools, setTools] = useState<LocalToolUsage[] | null>(null)
  useEffect(() => {
    let cancelled = false
    const load = (): void => {
      void api
        .aiLocalToolUsage()
        .catch(() => [])
        .then((t) => {
          if (!cancelled) setTools(t)
        })
    }
    load()
    // The CLI writes the same file, and local tool calls don't all fire onTokenUsageChanged,
    // so poll while the drawer is open.
    const timer = window.setInterval(load, 15_000)
    const off = api.onTokenUsageChanged(load)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      off()
    }
  }, [])

  const rows = Object.entries(usage ?? {}).sort((a, b) => b[1].totalTokens - a[1].totalTokens)
  const maxTotal = Math.max(1, ...rows.map(([, e]) => e.totalTokens))

  return (
    <DrawerShell icon="bar-chart" title="Token Usage" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <ToolUsageBars tools={tools} />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 500 }}>Change projects in small steps</div>
            <div style={{ ...muted, marginTop: 2 }}>
              New builds and Copilot changes are written a few lines at a time, and each page is run and checked before it’s done, instead of whole pages being rewritten. Beta.
            </div>
          </div>
          <input type="checkbox" className="toggle" checked={!!smallSteps} disabled={smallSteps === undefined} onChange={() => void toggleSmallSteps()} />
        </div>

        <div style={{ fontSize: 12.5, fontWeight: 600 }}>By model, on this computer</div>
        {rows.length === 0 ? (
          <div style={{ ...muted, textAlign: 'center', padding: '16px 10px' }}>
            Nothing yet — this fills in the first time Caspian builds or changes a project here.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rows.map(([model, entry]) => (
              <div key={model} style={{ border: '1px solid var(--border-soft)', borderRadius: 'var(--radius-sm)', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{modelLabel(model)}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>{fmtTokens(entry.totalTokens)}</span>
                </div>
                <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(2, Math.round((entry.totalTokens / maxTotal) * 100))}%`, height: '100%', background: 'var(--cyan-bright)' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-faint)' }}>
                  <span>
                    {fmtTokens(entry.promptTokens)} in · {fmtTokens(entry.completionTokens)} out · {entry.calls} call{entry.calls === 1 ? '' : 's'}
                  </span>
                  <span>{timeAgo(entry.lastUsedAt)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DrawerShell>
  )
}
