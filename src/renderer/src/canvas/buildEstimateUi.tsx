import { useEffect, useRef, useState } from 'react'
import { estimateCostText } from '../../../../cli/src/hostedEstimate'
import { CASPIAN_PRO, LOCAL_AGENTS, proTextModels, type AiModelOverride, type BuildRouteOption, type CanvasBuildEstimate, type CanvasDesignProgress, type RouteTier } from '@shared/ipc'
import { Icon } from '../components/icons'
import { api } from '../lib/api'
import { LocalAgentPicker, type AiSource } from './LocalAgentPicker'

/** Shared confirm-card / progress-checklist UI for anything that runs a model-aware,
 *  multi-step AI build against a project — "Design my project" (CanvasDock) and
 *  "Change this project" (Copilot) both use these, so picking a provider/model, reading
 *  the cost/time/steps estimate, and watching per-step elapsed/estimated progress looks
 *  and behaves identically everywhere it shows up. */

export function fmtEstTokens(n: number): string {
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`
  return `${(n / 1_000_000).toFixed(1)}M`
}

export function fmtUsd(n: number): string {
  if (n < 0.01) return n <= 0 ? '$0.00' : '<$0.01'
  return `$${n.toFixed(2)}`
}

export function fmtDuration(seconds: number): string {
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))}s`
  const m = Math.round(seconds / 60)
  return `~${m} minute${m === 1 ? '' : 's'}`
}

/** Compact `Xm Ys` / `Ns` — for the build checklist's live elapsed/estimated readouts,
 *  next to each step and the overall bar (unlike `fmtDuration`, no leading `~` and no
 *  minimum-1s floor, since this renders actual elapsed time too, which can be 0). */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rem = s % 60
  return `${m}m ${rem}s`
}

export function EstimateRow({ label, value, compact = false }: { label: string; value: string; compact?: boolean }): JSX.Element {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: compact ? 11.5 : 13 }}>
      <span style={{ color: 'var(--text-faint)' }}>{label}</span>
      <span style={{ fontWeight: 600 }}>{value}</span>
    </div>
  )
}

/** The confirm cards' "which model runs this" dropdown — OpenRouter's models. Starts on
 *  `suggestedModel` (Copilot's pick for this change: the fast model for a small tweak,
 *  otherwise your default) or else your saved default, and labels that one "Suggested".
 *  Reports every change via `onChange`, including the initial value, so the estimate it
 *  drives matches what the card shows. */
export function ProviderModelPicker({
  onChange,
  compact = false,
  suggestedModel
}: {
  onChange: (override: AiModelOverride) => void
  compact?: boolean
  suggestedModel?: string
}): JSX.Element | null {
  const [suggested, setSuggested] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  // Models turned off in the AI models drawer aren't offered.
  const [models, setModels] = useState(proTextModels())

  useEffect(() => {
    let cancelled = false
    void Promise.all([api.appGetPrefs(), api.aiModelAccessGet()]).then(([p, access]) => {
      if (cancelled) return
      const all = proTextModels(access)
      const off = access.disabledTools.includes('caspian-pro') ? all.map((m) => m.id) : (access.disabledModels['caspian-pro'] ?? [])
      const on = all.filter((m) => !off.includes(m.id))
      setModels(on)
      const known = (id?: string): id is string => !!id && on.some((m) => m.id === id)
      const initial = known(suggestedModel) ? suggestedModel : known(p.ai.providers.caspian.model) ? p.ai.providers.caspian.model : on[0]?.id
      if (!initial) return
      setSuggested(initial)
      setSelected(initial)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (selected) onChange({ provider: 'caspian', model: selected })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  if (!selected) return null
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, width: compact ? '100%' : 280, fontSize: compact ? 10.5 : 11.5, color: 'var(--text-faint)' }}>
      Model
      <select
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          background: 'var(--bg-elevated)',
          border: '1px solid var(--cyan-deep)',
          borderRadius: 6,
          color: 'var(--text)',
          fontSize: compact ? 11 : 12.5,
          padding: compact ? '4px 6px' : '6px 8px',
          outline: 'none'
        }}
      >
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
            {m.id === suggested ? ' — Suggested' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** The pre-build cost/time/steps confirm card: which AI runs it (the same tool tags as Copilot's
 *  message box, plus OpenRouter's model
 *  dropdown when OpenRouter is the pick), a live-updating estimate, Cancel/Proceed. `fetchEstimate` is
 *  called again on every tool/model change; `initialEstimate` (from the caller's own first fetch,
 *  made the instant the card appeared) is shown until the first re-fetch resolves, so there's no
 *  flash of "Estimating…" if the caller already had a number. Proceed waits until something
 *  usable is picked — without a key, a tool has to be chosen first. */
export function BuildConfirmCard({
  title,
  initialEstimate,
  fetchEstimate,
  onCancel,
  onConfirm,
  confirmLabel = 'Proceed',
  compact = false,
  suggestedModel
}: {
  title: string
  initialEstimate: CanvasBuildEstimate | null
  fetchEstimate: (override?: AiModelOverride) => Promise<CanvasBuildEstimate>
  onCancel: () => void
  onConfirm: (modelOverride?: AiModelOverride) => void
  confirmLabel?: string
  compact?: boolean
  /** The model the picker starts on and labels "Suggested" (Copilot's pick for a change). */
  suggestedModel?: string
}): JSX.Element {
  const [override, setOverride] = useState<AiModelOverride | undefined>(undefined)
  // undefined until the tool tags have loaded; null = nothing usable picked yet.
  const [source, setSource] = useState<AiSource | undefined>(undefined)
  const [ossAccepted, setOssAccepted] = useState(false)
  const [liveEstimate, setLiveEstimate] = useState(initialEstimate)
  const fetchSeq = useRef(0)
  useEffect(() => {
    setLiveEstimate(initialEstimate)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEstimate])

  /** Re-estimates; only the newest request's answer is kept, so quick clicks can't land out of order. */
  function refetch(next?: AiModelOverride): void {
    const seq = ++fetchSeq.current
    void fetchEstimate(next)
      .then((e) => {
        if (seq === fetchSeq.current) setLiveEstimate(e)
      })
      .catch(() => undefined)
  }

  function handlePickerChange(next: AiModelOverride): void {
    setOverride(next)
    refetch(next)
  }

  function handleSourceChange(next: AiSource): void {
    setSource(next)
    setOssAccepted(false)
    // OpenRouter re-estimates through its model dropdown, which reports as soon as it appears.
    if (next !== 'caspian-pro') refetch()
  }

  const rowWidth = compact ? '100%' : 280
  // The tool that will actually run it: the estimate's, when a low pick was skipped for another.
  const localAgent = LOCAL_AGENTS.find((a) => a.id === (source !== 'caspian-pro' && liveEstimate?.localAgent ? liveEstimate.localAgent : source))
  const costValue = (e: CanvasBuildEstimate): string =>
    localAgent ? `On your ${localAgent.label} plan` : source === 'open-source' ? 'Free, on this computer' : source === 'caspian-pro' ? estimateCostText(e) : '—'
  // An open-source model runs on this computer: slower and weaker at changes than a hosted one,
  // and without small steps — said plainly, and accepted with a tick before Proceed unlocks.
  const canProceed = !!source && (source !== 'open-source' || ossAccepted)

  return (
    <div
      style={
        compact
          ? {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              textAlign: 'center',
              width: '100%',
              boxSizing: 'border-box',
              border: '1px solid var(--border-soft)',
              borderRadius: 'var(--radius-sm)',
              padding: '12px 14px',
              margin: '2px 0'
            }
          : { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, textAlign: 'center' }
      }
    >
      <div style={{ fontSize: compact ? 12 : 14, fontWeight: 600 }}>{title}</div>
      <div style={{ width: rowWidth, boxSizing: 'border-box', textAlign: 'left' }}>
        <LocalAgentPicker onChange={handleSourceChange} />
      </div>
      {source === 'caspian-pro' && (
        <ProviderModelPicker onChange={handlePickerChange} compact={compact} suggestedModel={suggestedModel} />
      )}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: compact ? 6 : 10,
          width: rowWidth,
          boxSizing: 'border-box',
          textAlign: 'left',
          border: '1px solid var(--border-soft)',
          borderRadius: 'var(--radius-sm)',
          padding: compact ? 10 : 14,
          background: 'var(--bg-elevated)'
        }}
      >
        {liveEstimate ? (
          <>
            <EstimateRow label="Estimated cost" value={costValue(liveEstimate)} compact={compact} />
            <EstimateRow label="Estimated tokens" value={`~${fmtEstTokens(liveEstimate.totalTokens)}`} compact={compact} />
            <EstimateRow label="Estimated time" value={fmtDuration(liveEstimate.estimatedSeconds)} compact={compact} />
            <EstimateRow label="Steps" value={`${liveEstimate.steps}`} compact={compact} />
            {localAgent && liveEstimate.planLimit && <EstimateRow label="Plan limit" value={liveEstimate.planLimit} compact={compact} />}
            {localAgent && liveEstimate.planNote && (
              <div style={{ fontSize: compact ? 10.5 : 12, color: 'var(--warning)' }}>
                {liveEstimate.planNote}
                {localAgent.id !== source ? ` — runs on ${localAgent.label} instead.` : ''}
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: compact ? 11 : 12.5, color: 'var(--text-faint)' }}>
            <div className="caspian-spinner" style={{ width: 13, height: 13 }} />
            Estimating cost…
          </div>
        )}
      </div>
      <div style={{ fontSize: compact ? 9.5 : 11, color: 'var(--text-faint)', maxWidth: rowWidth }}>
        A rough estimate from typical usage, not a guaranteed cost — actual spend may vary.
        {source === 'caspian-pro' && liveEstimate?.costHighUsd !== undefined && ' More steps cost more.'}
      </div>
      {source === 'open-source' && (
        <div
          style={{
            width: rowWidth,
            boxSizing: 'border-box',
            textAlign: 'left',
            fontSize: compact ? 10.5 : 12,
            lineHeight: 1.5,
            color: 'var(--warning)',
            border: '1px solid var(--warning)',
            borderRadius: 'var(--radius-sm)',
            padding: compact ? 8 : 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8
          }}
        >
          <span>
            This runs on this computer with an open-source model. It’s usually much slower than the estimate above suggests on a computer without a
            strong GPU, and weaker at building and changing projects than Claude, GPT or Gemini. It rewrites whole files rather than changing them in
            small steps, so check the result before you accept it.
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={ossAccepted} onChange={(e) => setOssAccepted(e.target.checked)} style={{ margin: 0 }} />
            Run it on this computer anyway
          </label>
        </div>
      )}
      <div style={{ display: 'flex', gap: compact ? 6 : 8 }}>
        <button
          className="btn btn-ghost"
          onClick={onCancel}
          style={compact ? { fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' } : undefined}
        >
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={!canProceed}
          onClick={() => onConfirm(source === 'caspian-pro' ? override : undefined)}
          style={compact ? { fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' } : undefined}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}

const TIER_TITLE: Record<RouteTier, string> = { fast: 'Fast', balanced: 'Balanced', capable: 'Capable' }

/** The Chat-mode pre-flight: up to three routes side by side — Fast, Balanced, Capable across
 *  the installed tools, as the caspian CLI's pre-flight offers them (main/canvas/routeOptions.ts)
 *  — each with its own tool, model and estimate, the triage's pick marked "suggested" and
 *  selected. Clicking a column picks it; confirming runs that route for this build only (the
 *  saved tool/model pick is untouched). "Other tool or model…" swaps to the full picker card.
 *  Fewer than two routes (or a failed lookup) falls straight back to that card too. */
export function RouteOptionsCard({
  title,
  fetchOptions,
  onCancel,
  onConfirm,
  onCustom,
  confirmLabel = 'Proceed'
}: {
  title: string
  fetchOptions: () => Promise<BuildRouteOption[]>
  onCancel: () => void
  onConfirm: (modelOverride: AiModelOverride) => void
  /** Show the full picker card instead (also called when there's nothing to choose between). */
  onCustom: () => void
  confirmLabel?: string
}): JSX.Element {
  const [options, setOptions] = useState<BuildRouteOption[] | null>(null)
  const [picked, setPicked] = useState(0)

  useEffect(() => {
    let cancelled = false
    void fetchOptions()
      .then((list) => {
        if (cancelled) return
        if (list.length < 2) return onCustom()
        setOptions(list)
        setPicked(Math.max(0, list.findIndex((o) => o.suggested)))
      })
      .catch(() => {
        if (!cancelled) onCustom()
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const costOf = (o: BuildRouteOption): string =>
    o.costUsd !== undefined ? `~${fmtUsd(o.costUsd)}` : o.override.localAgent ? `On your ${o.billing}` : estimateCostText(o.estimate)

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 10,
        textAlign: 'center',
        width: '100%',
        boxSizing: 'border-box',
        border: '1px solid var(--border-soft)',
        borderRadius: 'var(--radius-sm)',
        padding: '12px 14px',
        margin: '2px 0'
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600 }}>{title}</div>
      {!options ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-faint)' }}>
          <div className="caspian-spinner" style={{ width: 13, height: 13 }} />
          Finding the best options…
        </div>
      ) : (
        <div role="radiogroup" aria-label="Which AI builds this" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, width: '100%' }}>
          {options.map((o, i) => {
            const selected = i === picked
            return (
              <div
                key={i}
                role="radio"
                aria-checked={selected}
                className="focus-ring"
                tabIndex={0}
                onClick={() => setPicked(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(i) }
                  else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setPicked((i + 1) % options.length)
                  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setPicked((i - 1 + options.length) % options.length)
                }}
                style={{
                  flex: '1 1 160px',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  textAlign: 'left',
                  padding: 10,
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${selected ? 'var(--cyan-deep)' : 'var(--border-soft)'}`,
                  background: selected ? 'var(--bg-surface)' : 'var(--bg-elevated)',
                  boxShadow: selected ? 'var(--shadow-sm)' : 'none',
                  color: 'var(--text)',
                  cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {o.tiers.map((t) => TIER_TITLE[t]).join(' / ')}
                  {o.suggested && <span style={{ color: 'var(--text-faint)', fontWeight: 500 }}> · suggested</span>}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${o.toolLabel} · ${o.modelLabel}`}>
                  {o.toolLabel} · {o.modelLabel}
                </div>
                <EstimateRow label="Cost" value={costOf(o)} compact />
                <EstimateRow label="Tokens" value={`~${fmtEstTokens(o.estimate.totalTokens)}`} compact />
                <EstimateRow label="Time" value={fmtDuration(o.estimate.estimatedSeconds)} compact />
                <EstimateRow label="Steps" value={`${o.estimate.steps}`} compact />
                {o.estimate.planLimit && <EstimateRow label="Plan limit" value={o.estimate.planLimit} compact />}
                {o.estimate.planNote && <div style={{ fontSize: 10.5, color: 'var(--warning)' }}>{o.estimate.planNote}</div>}
                {o.reason && <div style={{ fontSize: 10, color: 'var(--text-faint)' }}>{o.reason}</div>}
              </div>
            )
          })}
        </div>
      )}
      <div style={{ fontSize: 9.5, color: 'var(--text-faint)' }}>
        A rough estimate from typical usage, not a guaranteed cost — actual spend may vary. API keys are priced at list rates.
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
        <button className="btn btn-ghost" onClick={onCancel} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Cancel
        </button>
        <button className="btn btn-ghost" onClick={onCustom} style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}>
          Other tool or model…
        </button>
        <button
          className="btn btn-primary"
          disabled={!options}
          onClick={() => options && onConfirm(options[picked].override)}
          style={{ fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' }}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  )
}

/** The running-build checklist: an overall progress bar (elapsed/estimated/%) plus one
 *  row per step (icon, label, its own elapsed/estimated, its own thin progress bar), and
 *  a red Stop button. Owns all its elapsed-time tracking locally (from `parts` alone
 *  there's no way to know when a step started — see the effects below) so this can drop
 *  into either the build dock or a chat panel and behave identically. */
export function StepChecklist({
  title,
  parts,
  activeChars,
  onCancel,
  compact = false
}: {
  title: string
  parts: NonNullable<CanvasDesignProgress['parts']>
  activeChars?: number
  onCancel: () => void
  compact?: boolean
}): JSX.Element {
  const activeIndex = parts.findIndex((p) => p.status === 'active')
  const doneCount = parts.filter((p) => p.status === 'done').length
  const stepStartRef = useRef<Record<number, number>>({})
  const stepDoneAtRef = useRef<Record<number, number>>({})
  const buildStartRef = useRef<number | null>(null)
  const prevDoneCountRef = useRef(0)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (buildStartRef.current === null) buildStartRef.current = Date.now()
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (activeIndex >= 0 && stepStartRef.current[activeIndex] === undefined) {
      stepStartRef.current[activeIndex] = Date.now()
    }
  }, [activeIndex])

  useEffect(() => {
    for (let i = prevDoneCountRef.current; i < doneCount; i++) {
      if (stepDoneAtRef.current[i] === undefined) stepDoneAtRef.current[i] = Date.now()
      if (stepStartRef.current[i] === undefined) stepStartRef.current[i] = stepDoneAtRef.current[i]
    }
    prevDoneCountRef.current = doneCount
  }, [doneCount])

  /** Elapsed ms for step `i`: frozen at its done time once done, ticking live while
   *  active, 0 while still pending (never started). */
  function stepElapsedMs(i: number, status: 'pending' | 'active' | 'done'): number {
    const start = stepStartRef.current[i]
    if (start === undefined) return 0
    const end = status === 'done' ? (stepDoneAtRef.current[i] ?? Date.now()) : Date.now()
    return Math.max(0, end - start)
  }

  // A step's own 0-1 fraction: 1 once done, 0 while still pending, and for the active one
  // its streamed `chars` against the rough `targetChars` reported for it — falling back
  // to a small nonzero nudge so its bar visibly moves the instant it goes active, before
  // the first streamed chunk arrives.
  function partFraction(part: (typeof parts)[number]): number {
    if (part.status === 'done') return 1
    if (part.status === 'pending') return 0
    return part.targetChars && activeChars ? Math.min(1, activeChars / part.targetChars) : 0.1
  }

  const overallFrac = parts.reduce((sum, p) => sum + partFraction(p), 0) / parts.length
  const overallEstimatedSeconds = parts.reduce((sum, p) => sum + (p.targetSeconds ?? 0), 0)
  const overallElapsedMs = buildStartRef.current === null ? 0 : Date.now() - buildStartRef.current

  const width = compact ? '100%' : 280

  return (
    <div
      style={
        compact
          ? {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              textAlign: 'center',
              width: '100%',
              boxSizing: 'border-box',
              border: '1px solid var(--border-soft)',
              borderRadius: 'var(--radius-sm)',
              padding: '12px 14px',
              margin: '2px 0'
            }
          : { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, textAlign: 'center' }
      }
    >
      <div style={{ fontSize: compact ? 12 : 14, fontWeight: 600 }}>{title}</div>
      <div style={{ width, height: compact ? 4 : 5, borderRadius: 3, background: 'var(--bg-elevated)', overflow: 'hidden' }}>
        <div
          style={{
            width: `${Math.round(overallFrac * 100)}%`,
            height: '100%',
            background: 'var(--cyan-bright)',
            transition: 'width 300ms ease'
          }}
        />
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          width,
          boxSizing: 'border-box',
          fontSize: compact ? 9.5 : 11,
          color: 'var(--text-faint)',
          marginTop: -8
        }}
      >
        <span>
          {fmtElapsed(overallElapsedMs)} elapsed
          {overallEstimatedSeconds > 0 ? ` · ~${fmtElapsed(overallEstimatedSeconds * 1000)} est.` : ''}
        </span>
        <span>{Math.round(overallFrac * 100)}%</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 8 : 12, width, boxSizing: 'border-box', textAlign: 'left' }}>
        {parts.map((part, i) => (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: compact ? 7 : 10 }}>
              <span
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: compact ? 13 : 16,
                  height: compact ? 13 : 16,
                  flexShrink: 0
                }}
              >
                {part.status === 'done' ? (
                  <Icon name="check" size={compact ? 11 : 14} style={{ color: 'var(--cyan-bright)' }} />
                ) : part.status === 'active' ? (
                  <div className="caspian-spinner" style={{ width: compact ? 11 : 13, height: compact ? 11 : 13 }} />
                ) : (
                  <div style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--border)' }} />
                )}
              </span>
              <span
                style={{
                  fontSize: compact ? 11.5 : 13,
                  color: part.status === 'pending' ? 'var(--text-faint)' : 'var(--text)',
                  fontWeight: part.status === 'active' ? 600 : 400,
                  flex: 1
                }}
              >
                {part.label}
              </span>
              {part.status !== 'pending' && (
                <span style={{ fontSize: compact ? 9.5 : 10.5, color: 'var(--text-faint)', flexShrink: 0 }}>
                  {fmtElapsed(stepElapsedMs(i, part.status))}
                  {part.targetSeconds ? ` / ~${fmtElapsed(part.targetSeconds * 1000)}` : ''}
                </span>
              )}
              {part.status === 'pending' && part.targetSeconds && (
                <span style={{ fontSize: compact ? 9.5 : 10.5, color: 'var(--text-faint)', flexShrink: 0 }}>
                  ~{fmtElapsed(part.targetSeconds * 1000)}
                </span>
              )}
            </div>
            <div
              style={{
                marginLeft: compact ? 20 : 26,
                height: 3,
                borderRadius: 2,
                background: 'var(--bg-elevated)',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  width: `${Math.round(partFraction(part) * 100)}%`,
                  height: '100%',
                  background: part.status === 'pending' ? 'transparent' : 'var(--cyan-bright)',
                  transition: 'width 300ms ease'
                }}
              />
            </div>
          </div>
        ))}
      </div>
      <button
        className="btn"
        onClick={onCancel}
        style={{
          background: 'var(--danger-glow, rgba(248,113,113,0.12))',
          color: 'var(--danger)',
          border: '1px solid var(--danger)',
          ...(compact ? { fontSize: 11.5, padding: '4px 10px', minHeight: 'unset' } : {})
        }}
      >
        Stop
      </button>
    </div>
  )
}
