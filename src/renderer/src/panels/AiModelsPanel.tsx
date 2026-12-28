import { useEffect, useRef, useState } from 'react'
import {
  OPEN_SOURCE_MODELS,
  type AddedProModel,
  type AiModelCatalog,
  type AiModelTool,
  type ModelAccess,
  type ModelToolId,
  type OpenRouterModel,
  type OpenSourceModel,
  type OssCheckResult,
  type OssModelState
} from '@shared/ipc'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { api } from '../lib/api'
import { KEY_CHANGED_EVENT, useOpenRouterKey } from '../lib/openrouterKey'
import { reportError } from '../lib/reportError'
import { Icon } from '../components/icons'
import { DrawerShell } from './DrawerHeader'

/** Same event LocalAgentPicker listens for: every picker on screen re-reads what it may offer. */
const PICK_CHANGED_EVENT = 'caspian-local-agent-changed'

/** Right-sidebar AI models drawer: every AI tool Caspian can run on (the ones found on this
 *  computer say so) and OpenRouter, each expandable to its models, with a checkbox on each
 *  tool and model. Unchecked = Caspian never uses it: not in Chat, the model tags above the
 *  message box, pre-flight, builds, or the caspian CLI (all read `~/.caspian/models.json`).
 *
 *  Only what this person can use right now is live: a local tool that's installed here, and
 *  OpenRouter's models once your key is set. Everything else is faded with its
 *  checkboxes locked (showing what's saved), and says what it takes to get it. */
export function AiModelsPanel({ onClose }: { onClose?: () => void }): JSX.Element {
  const [catalog, setCatalog] = useState<AiModelCatalog | null>(null)
  const [expanded, setExpanded] = useState<Set<ModelToolId>>(new Set())
  const [ossStates, setOssStates] = useState<OssModelState[]>([])
  const [checkId, setCheckId] = useState<string | null>(null)
  const key = useOpenRouterKey()
  const hasKey = !!key?.source

  useEffect(() => {
    let cancelled = false
    const load = (): void =>
      void api
        .aiModelCatalog()
        .then((c) => {
          if (!cancelled) setCatalog(c)
        })
        .catch(reportError('Could not list the AI models.'))
    load()
    // A tool installed while Caspian is open shows up when the window regains focus.
    window.addEventListener('focus', load)
    const off = api.onAiToolsChanged(load)
    return () => {
      cancelled = true
      off()
      window.removeEventListener('focus', load)
    }
  }, [])

  useEffect(() => {
    void api.ossStates().then(setOssStates).catch(() => undefined)
    return api.onOssStates((states) => {
      setOssStates(states)
      // A model that just finished setup is switched on (or one deleted, off): re-read the switches.
      void api.aiModelAccessGet().then((access) => setCatalog((c) => (c ? { ...c, access } : c)))
    })
  }, [])

  async function save(next: ModelAccess, opts: { reload?: boolean } = {}): Promise<void> {
    if (!catalog) return
    const before = catalog
    setCatalog({ ...catalog, access: next })
    try {
      const saved = await api.aiModelAccessSet(next)
      // Adding or removing a model changes the lists themselves, not just the switches.
      if (opts.reload) setCatalog(await api.aiModelCatalog())
      else setCatalog((c) => (c ? { ...c, access: saved } : c))
      window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
    } catch (err) {
      setCatalog(before)
      reportError('Could not save that.')(err)
    }
  }

  function toggle(id: ModelToolId): void {
    setExpanded((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (!catalog) {
    return (
      <DrawerShell icon="cpu" title="AI models" onClose={onClose}>
        <div style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>Looking for AI tools…</div>
      </DrawerShell>
    )
  }

  const usable = (t: AiModelTool): boolean => (PRO_TOOLS.includes(t.id) ? hasKey : t.installed)
  const local = catalog.tools.filter((t) => !PRO_TOOLS.includes(t.id))
  const pro = catalog.tools.filter((t) => PRO_TOOLS.includes(t.id))
  const row = (tool: AiModelTool): JSX.Element => (
    <ToolRow
      key={tool.id}
      tool={tool}
      available={usable(tool)}
      access={catalog.access}
      expanded={expanded.has(tool.id)}
      onToggleExpanded={() => toggle(tool.id)}
      onChange={(next) => void save(next)}
      onRemove={(id) => void save(withoutAdded(catalog.access, id), { reload: true })}
    />
  )
  return (
    <DrawerShell icon="cpu" title="AI models" onClose={onClose}>
      <p style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: '0 0 14px' }}>
        Caspian only uses the tools and models checked here — in Chat, the model tags above the message box, pre-flight, builds and
        the <code>caspian</code> CLI. Open-source models download and run on this computer.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <GroupHeading first>On your device</GroupHeading>
        {[...local.filter(usable), ...local.filter((t) => !usable(t))].map(row)}
        <GroupHeading>Open Source available</GroupHeading>
        <OpenSourceSection
          access={catalog.access}
          states={ossStates}
          expanded={expanded.has('open-source')}
          onToggleExpanded={() => toggle('open-source')}
          onChange={(next) => void save(next)}
          onCheck={setCheckId}
        />
        <GroupHeading>From OpenRouter (your key)</GroupHeading>
        <OpenRouterKeyField source={key?.source ?? null} />
        <OpenRouterSearch
          catalog={catalog}
          hasKey={hasKey}
          onChange={(next) => void save(next, { reload: true })}
        />
        {pro.map(row)}
      </div>
      {checkId && <OssCheckModal id={checkId} state={ossStates.find((x) => x.id === checkId)} onClose={() => setCheckId(null)} />}
    </DrawerShell>
  )
}

/** OpenRouter's three groups in the drawer: text (chat, builds, the CLI), images and videos. */
const PRO_TOOLS: ModelToolId[] = ['caspian-pro', 'caspian-image', 'caspian-video']
const PRO_TOOL_OF: Record<AddedProModel['kind'], ModelToolId> = { text: 'caspian-pro', image: 'caspian-image', video: 'caspian-video' }

/** `access` with an added model taken off the list (and off its tool's "turned off" list). */
function withoutAdded(access: ModelAccess, id: string): ModelAccess {
  const disabledModels = { ...access.disabledModels }
  for (const t of PRO_TOOLS) if (disabledModels[t]) disabledModels[t] = disabledModels[t]!.filter((m) => m !== id)
  return { ...access, disabledModels, addedModels: (access.addedModels ?? []).filter((m) => m.id !== id) }
}

/** Search OpenRouter's catalog for more models — text, image or video — with a
 *  checkbox on each result: ticking one Caspian doesn't have yet adds it (on), unticking an
 *  added one takes it off the list again, and a built-in one is turned on or off like any
 *  other. Results that are faded need your key. */
function OpenRouterSearch({ catalog, hasKey, onChange }: { catalog: AiModelCatalog; hasKey: boolean; onChange: (next: ModelAccess) => void }): JSX.Element {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<OpenRouterModel[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef('')

  useEffect(() => {
    const q = query.trim()
    latest.current = q
    if (q.length < 2) {
      setResults(null)
      setError(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const t = setTimeout(() => {
      void api
        .aiOpenRouterSearch(q)
        .then((r) => {
          if (latest.current !== q) return
          setResults(r.results)
          setError(r.error ?? null)
        })
        .catch((err: unknown) => latest.current === q && setError(err instanceof Error ? err.message : String(err)))
        .finally(() => latest.current === q && setSearching(false))
    }, 300)
    return () => clearTimeout(t)
  }, [query])

  const access = catalog.access
  // In the catalog — except an added model that was just removed (the catalog reloads a moment later).
  const listed = (m: OpenRouterModel): boolean => {
    const entry = catalog.tools.find((t) => t.id === PRO_TOOL_OF[m.kind])?.models.find((x) => x.id === m.id)
    return !!entry && (!entry.added || isAdded(m))
  }
  const isAdded = (m: OpenRouterModel): boolean => (access.addedModels ?? []).some((x) => x.id === m.id && x.kind === m.kind)
  const isOn = (m: OpenRouterModel): boolean => {
    const tool = PRO_TOOL_OF[m.kind]
    // An added model counts as listed at once (the catalog behind it reloads a moment later).
    return (listed(m) || isAdded(m)) && !access.disabledTools.includes(tool) && !(access.disabledModels[tool] ?? []).includes(m.id)
  }

  function set(m: OpenRouterModel, on: boolean): void {
    const tool = PRO_TOOL_OF[m.kind]
    if (!on) {
      if (isAdded(m)) return onChange(withoutAdded(access, m.id))
      return onChange({ ...access, disabledModels: { ...access.disabledModels, [tool]: [...new Set([...(access.disabledModels[tool] ?? []), m.id])] } })
    }
    const { description: _d, tools: _t, contextTokens: _c, ...added } = m
    onChange({
      ...access,
      disabledTools: access.disabledTools.filter((t) => t !== tool),
      disabledModels: { ...access.disabledModels, [tool]: (access.disabledModels[tool] ?? []).filter((id) => id !== m.id) },
      addedModels: listed(m) ? (access.addedModels ?? []) : [...(access.addedModels ?? []), added]
    })
  }

  const price = (m: OpenRouterModel): string =>
    m.kind === 'text' && m.inputPerM !== undefined && m.outputPerM !== undefined
      ? `$${m.inputPerM} / $${m.outputPerM} per M tokens`
      : m.kind === 'video' && m.usdPerSecond
        ? `about $${m.usdPerSecond.toFixed(2)} a second`
        : ''

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          border: '1px solid var(--border-soft)',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-elevated)',
          padding: '6px 9px'
        }}
      >
        <Icon name="search" size={13} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          placeholder="Search OpenRouter models: kimi, flux, video…"
          aria-label="Search OpenRouter models"
          style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none', color: 'var(--text)', font: 'inherit', fontSize: 12.5 }}
        />
        {query && (
          <button className="focus-ring" title="Clear" aria-label="Clear the search" onClick={() => setQuery('')} style={{ padding: 0, display: 'flex' }}>
            <Icon name="close" size={12} style={{ color: 'var(--text-faint)' }} />
          </button>
        )}
      </div>
      {query.trim().length >= 2 && (
        <div style={{ border: '1px solid var(--border-soft)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', padding: '4px 0', maxHeight: 320, overflowY: 'auto' }}>
          {searching && !results && <div style={{ fontSize: 11.5, color: 'var(--text-faint)', padding: '6px 10px' }}>Searching OpenRouter…</div>}
          {error && <div style={{ fontSize: 11.5, color: 'var(--danger)', padding: '6px 10px' }}>{error}</div>}
          {results && results.length === 0 && !error && (
            <div style={{ fontSize: 11.5, color: 'var(--text-faint)', padding: '6px 10px' }}>No OpenRouter models match “{query.trim()}”.</div>
          )}
          {results?.map((m) => {
            const note = [m.kind === 'text' ? 'Text' : m.kind === 'image' ? 'Images' : 'Video', price(m), m.kind === 'text' && m.tools === false ? "can't change files in the CLI" : '']
              .filter(Boolean)
              .join(' · ')
            return (
              <div key={`${m.kind}:${m.id}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', opacity: hasKey ? 1 : 0.55 }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                  <span title={m.description || m.id} style={{ fontSize: 12.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.label}
                  </span>
                  {/* The short hint wraps; the long id · price line is cut (hover shows the model). */}
                  <span
                    title={m.id}
                    style={{ fontSize: 10.5, color: 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: hasKey ? 'nowrap' : 'normal' }}
                  >
                    {hasKey ? `${m.id} · ${note}` : 'Add your OpenRouter key to use this model'}
                  </span>
                </span>
                <Checkbox
                  checked={isOn(m)}
                  disabled={!hasKey}
                  label={hasKey ? `Let Caspian use ${m.label}` : 'Add your OpenRouter key to use this model'}
                  onChange={(on) => set(m, on)}
                />
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Your own OpenRouter key: saved on this computer (the `caspian` CLI reads the same file) and
 *  never shown back. */
function OpenRouterKeyField({ source }: { source: 'env' | 'file' | null }): JSX.Element {
  const [value, setValue] = useState('')
  const hint = { fontSize: 11, color: 'var(--text-faint)', lineHeight: 1.5 } as const

  async function save(next: string): Promise<void> {
    try {
      await api.aiKeySet(next)
      setValue('')
      window.dispatchEvent(new Event(KEY_CHANGED_EVENT))
      window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
    } catch (err) {
      reportError('Could not save the key.')(err)
    }
  }

  if (source === 'env') return <div style={hint}>Using the key in OPENROUTER_API_KEY.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <form
        style={{ display: 'flex', gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void save(value)
        }}
      >
        <input
          type="password"
          className="focus-ring"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={source ? 'Key saved — paste to replace' : 'Paste your OpenRouter key'}
          aria-label="OpenRouter key"
          autoComplete="off"
          style={{ flex: 1, minWidth: 0, fontSize: 12.5, padding: '5px 9px', background: 'var(--bg-elevated)', color: 'var(--text)', border: '1px solid var(--border-soft)', borderRadius: 'var(--radius-sm)' }}
        />
        <button type="submit" className="btn btn-ghost" disabled={!value.trim()} style={{ fontSize: 12, padding: '4px 10px' }}>
          Save
        </button>
        {source && (
          <button type="button" className="btn btn-ghost" onClick={() => void save('')} style={{ fontSize: 12, padding: '4px 10px' }}>
            Remove
          </button>
        )}
      </form>
      <div style={hint}>For OpenRouter’s text, image and video models, billed to your own account. Keys are made at openrouter.ai/keys.</div>
    </div>
  )
}

/** A small group label with a rule running to the drawer's edge. */
function GroupHeading({ children, first }: { children: string; first?: boolean }): JSX.Element {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: first ? '0 0 2px' : '12px 0 2px' }}>
      <span
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: 'var(--text-faint)',
          whiteSpace: 'nowrap'
        }}
      >
        {children}
      </span>
      <div style={{ flex: 1, height: 1, background: 'var(--border-soft)' }} />
    </div>
  )
}

function ToolRow({
  tool,
  available,
  access,
  expanded,
  onToggleExpanded,
  onChange,
  onRemove
}: {
  tool: AiModelTool
  /** Installed here (a local tool) or keyed (OpenRouter). Otherwise faded, locked. */
  available: boolean
  access: ModelAccess
  expanded: boolean
  onToggleExpanded: () => void
  onChange: (next: ModelAccess) => void
  /** Takes a model added from OpenRouter off the list. */
  onRemove: (id: string) => void
}): JSX.Element {
  const toolOn = !access.disabledTools.includes(tool.id)
  const offModels = access.disabledModels[tool.id] ?? []
  const modelOn = (id: string): boolean => toolOn && !offModels.includes(id)
  const onCount = tool.models.filter((m) => modelOn(m.id)).length
  const partly = toolOn && onCount > 0 && onCount < tool.models.length
  const isPro = PRO_TOOLS.includes(tool.id)
  /** What it takes to use this, for a row that isn't available. */
  const needs = isPro ? 'Add your OpenRouter key to use this model' : 'Not installed on this device'

  function setTool(on: boolean): void {
    const disabledTools = on ? access.disabledTools.filter((t) => t !== tool.id) : [...access.disabledTools, tool.id]
    const disabledModels = { ...access.disabledModels }
    // Back on with every model still off: bring the models back too, or nothing would run.
    if (on && tool.models.every((m) => offModels.includes(m.id))) delete disabledModels[tool.id]
    onChange({ ...access, disabledTools, disabledModels })
  }

  function setModel(id: string, on: boolean): void {
    if (on && !toolOn) {
      // Ticking one model of a tool that's off: the tool comes on with just that model.
      onChange({
        ...access,
        disabledTools: access.disabledTools.filter((t) => t !== tool.id),
        disabledModels: { ...access.disabledModels, [tool.id]: tool.models.map((m) => m.id).filter((m) => m !== id) }
      })
      return
    }
    const nextOff = on ? offModels.filter((m) => m !== id) : [...new Set([...offModels, id])]
    const disabledModels = { ...access.disabledModels, [tool.id]: nextOff }
    // Unticking the last model left on turns the whole tool off.
    const allOff = tool.models.every((m) => nextOff.includes(m.id))
    onChange({ ...access, disabledTools: allOff ? [...access.disabledTools, tool.id] : access.disabledTools, disabledModels })
  }

  return (
    <div style={{ border: '1px solid var(--border-soft)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', opacity: available ? 1 : 0.55 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px' }}>
        <button
          onClick={onToggleExpanded}
          className="focus-ring"
          aria-expanded={expanded}
          title={expanded ? `Hide ${tool.label} models` : `Show ${tool.label} models`}
          style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, textAlign: 'left', padding: 0 }}
        >
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
              <span style={{ fontWeight: 600, fontSize: 13, color: available && toolOn ? 'var(--text)' : 'var(--text-faint)' }}>{tool.label}</span>
              {tool.vendor !== tool.label && tool.vendor !== 'Caspian' && <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>{tool.vendor}</span>}
            </span>
            {/* On its own line, so a narrow drawer never cuts it off. */}
            {tool.installed && <span style={{ fontSize: 10.5, color: 'var(--cyan-bright)' }}>Installed on your device</span>}
            {!available && <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{needs}</span>}
          </span>
        </button>
        <Checkbox
          checked={toolOn && onCount > 0}
          indeterminate={partly}
          disabled={!available}
          label={available ? `Let Caspian use ${tool.label}` : needs}
          onChange={setTool}
        />
      </div>
      {expanded && (
        <div style={{ borderTop: '1px solid var(--border-soft)', padding: '4px 0' }}>
          {tool.models.map((m) => (
            <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px 5px 32px' }}>
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                <span
                  title={m.id}
                  style={{ fontSize: 12.5, color: available && modelOn(m.id) ? 'var(--text-muted)' : 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {m.label}
                </span>
                {!available && isPro && <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{needs}</span>}
                {available && (m.added || m.usdPerSecond) && (
                  <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
                    {[m.usdPerSecond ? `about $${m.usdPerSecond.toFixed(2)} a second` : '', m.added ? 'added from OpenRouter' : ''].filter(Boolean).join(' · ')}
                  </span>
                )}
              </span>
              {m.added && (
                <button
                  className="focus-ring"
                  onClick={() => onRemove(m.id)}
                  title={`Remove ${m.label} from Caspian`}
                  aria-label={`Remove ${m.label} from Caspian`}
                  style={{ padding: 0, display: 'flex', flexShrink: 0 }}
                >
                  <Icon name="close" size={12} style={{ color: 'var(--text-faint)' }} />
                </button>
              )}
              <Checkbox
                checked={modelOn(m.id)}
                disabled={!available}
                label={available ? `Let Caspian use ${m.label}` : needs}
                onChange={(on) => setModel(m.id, on)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Checkbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  onChange
}: {
  checked: boolean
  indeterminate?: boolean
  disabled?: boolean
  label: string
  onChange: (on: boolean) => void
}): JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      title={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      style={{ flexShrink: 0, margin: 0, cursor: disabled ? 'not-allowed' : 'pointer', accentColor: 'var(--cyan)' }}
    />
  )
}

// ---- Open source ------------------------------------------------------------------------------

const fmtGB = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`

function ProgressBar({ state }: { state: OssModelState }): JSX.Element {
  const known = state.phase === 'downloading' && !!state.total
  const pct = known ? Math.min(100, Math.round(((state.completed ?? 0) / state.total!) * 100)) : null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ height: 5, borderRadius: 3, background: 'var(--bg-deep)', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: pct === null ? '100%' : `${pct}%`, opacity: pct === null ? 0.4 : 1, background: 'var(--cyan)', transition: 'width 0.3s' }} />
      </div>
      <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>
        {state.phase === 'setting-up'
          ? 'Setting up — loading it once to make sure it runs…'
          : known
            ? `Downloading ${fmtGB(state.completed ?? 0)} of ${fmtGB(state.total!)} · ${pct}%`
            : 'Starting the download…'}
      </span>
    </div>
  )
}

const busy = (s: OssModelState | undefined): boolean => s?.phase === 'downloading' || s?.phase === 'setting-up'

function LinkButton({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }): JSX.Element {
  return (
    <button
      onClick={onClick}
      className="focus-ring"
      style={{ padding: 0, fontSize: 11, color: danger ? 'var(--danger)' : 'var(--cyan-bright)', textDecoration: 'underline', alignSelf: 'flex-start' }}
    >
      {children}
    </button>
  )
}

/** The "Open source" group: models Caspian downloads and runs here (through Ollama). Each one
 *  is faded until it's set up; under it, what can be done next — check, a download bar, retry,
 *  or delete. Set up = checked and usable in Chat; deleted = unchecked and faded again. */
function OpenSourceSection({
  access,
  states,
  expanded,
  onToggleExpanded,
  onChange,
  onCheck
}: {
  access: ModelAccess
  states: OssModelState[]
  expanded: boolean
  onToggleExpanded: () => void
  onChange: (next: ModelAccess) => void
  onCheck: (id: string) => void
}): JSX.Element {
  const [confirmDelete, setConfirmDelete] = useState<OpenSourceModel | null>(null)
  const stateOf = (id: string): OssModelState | undefined => states.find((s) => s.id === id)
  const ready = OPEN_SOURCE_MODELS.filter((m) => stateOf(m.id)?.phase === 'ready')
  const toolOn = !access.disabledTools.includes('open-source')
  const offModels = access.disabledModels['open-source'] ?? []
  const modelOn = (id: string): boolean => toolOn && !offModels.includes(id)
  const onCount = ready.filter((m) => modelOn(m.id)).length
  const working = OPEN_SOURCE_MODELS.filter((m) => busy(stateOf(m.id))).length

  function setTool(on: boolean): void {
    const disabledTools = on ? access.disabledTools.filter((t) => t !== 'open-source') : [...access.disabledTools, 'open-source' as const]
    const disabledModels = { ...access.disabledModels }
    // Back on with every set-up model still off: bring those back too.
    if (on && ready.every((m) => offModels.includes(m.id))) disabledModels['open-source'] = offModels.filter((id) => !ready.some((m) => m.id === id))
    onChange({ ...access, disabledTools, disabledModels })
  }

  function setModel(id: string, on: boolean): void {
    const nextOff = on ? offModels.filter((m) => m !== id) : [...new Set([...offModels, id])]
    const disabledTools = on ? access.disabledTools.filter((t) => t !== 'open-source') : access.disabledTools
    onChange({ ...access, disabledTools, disabledModels: { ...access.disabledModels, 'open-source': nextOff } })
  }

  async function remove(m: OpenSourceModel): Promise<void> {
    setConfirmDelete(null)
    await api.ossDelete(m.id).catch(reportError(`Could not delete ${m.label}.`))
    window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
  }

  return (
    <div style={{ border: '1px solid var(--border-soft)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px' }}>
        <button
          onClick={onToggleExpanded}
          className="focus-ring"
          aria-expanded={expanded}
          title={expanded ? 'Hide open-source models' : 'Show open-source models'}
          style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, textAlign: 'left', padding: 0 }}
        >
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
            <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)', whiteSpace: 'nowrap' }}>Open source</span>
            <span style={{ fontSize: 10.5, color: ready.length ? 'var(--cyan-bright)' : 'var(--text-faint)' }}>
              {working ? `${working} setting up…` : ready.length ? `${ready.length} on your device` : 'Runs on your device, free'}
            </span>
          </span>
        </button>
        <Checkbox
          checked={toolOn && onCount > 0}
          indeterminate={toolOn && onCount > 0 && onCount < ready.length}
          disabled={ready.length === 0}
          label={ready.length ? 'Let Caspian use open-source models' : 'Set up a model first'}
          onChange={setTool}
        />
      </div>
      {expanded && (
        <div style={{ borderTop: '1px solid var(--border-soft)', padding: '4px 0' }}>
          <p style={{ fontSize: 11, lineHeight: 1.45, color: 'var(--text-faint)', margin: '4px 10px 6px 32px' }}>
            Downloaded and run on this computer with Ollama, a free app. Used in Chat, builds and the caspian CLI.
          </p>
          {OPEN_SOURCE_MODELS.map((m) => {
            const s = stateOf(m.id)
            const isReady = s?.phase === 'ready'
            return (
              <div key={m.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 10px 6px 32px' }}>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ opacity: isReady ? 1 : 0.55, display: 'flex', flexDirection: 'column' }}>
                    <span title={m.id} style={{ fontSize: 12.5, color: isReady && modelOn(m.id) ? 'var(--text-muted)' : 'var(--text-faint)' }}>
                      {m.label} <span style={{ fontSize: 10.5 }}>· {m.vendor} · {m.downloadGB} GB</span>
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-faint)' }}>{m.blurb}</span>
                  </span>
                  {(!s || s.phase === 'not-installed') && <LinkButton onClick={() => onCheck(m.id)}>Check if I can run it</LinkButton>}
                  {s && busy(s) && (
                    <>
                      <ProgressBar state={s} />
                      {s.phase === 'downloading' && <LinkButton onClick={() => void api.ossCancel(m.id)}>Pause</LinkButton>}
                    </>
                  )}
                  {(s?.phase === 'interrupted' || s?.phase === 'error') && (
                    <>
                      <span style={{ fontSize: 11, color: 'var(--danger)' }}>{s.message ?? 'The download stopped.'}</span>
                      <span style={{ display: 'flex', gap: 12 }}>
                        <LinkButton danger onClick={() => void api.ossSetup(m.id).catch(reportError('Could not restart the download.'))}>
                          Retry download
                        </LinkButton>
                        <LinkButton onClick={() => onCheck(m.id)}>Check if I can run it</LinkButton>
                      </span>
                    </>
                  )}
                  {isReady && <LinkButton onClick={() => setConfirmDelete(m)}>Delete from this device</LinkButton>}
                </span>
                <Checkbox
                  checked={isReady && modelOn(m.id)}
                  disabled={!isReady}
                  label={isReady ? `Let Caspian use ${m.label}` : 'Set it up first'}
                  onChange={(on) => setModel(m.id, on)}
                />
              </div>
            )
          })}
        </div>
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete ${confirmDelete.label}?`}
          body={`This removes it from this computer and frees about ${confirmDelete.downloadGB} GB. You can download it again later.`}
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void remove(confirmDelete)}
        />
      )}
    </div>
  )
}

const CHECK_ICON = { ok: 'check', warn: 'alert', fail: 'close' } as const
const CHECK_COLOR = { ok: 'var(--success, #4ade80)', warn: 'var(--warning)', fail: 'var(--danger)' } as const

/** "Check if I can run it": disk, memory, GPU and Ollama for one model, then "Setup this model"
 *  (enabled only when nothing fails), which turns into the download bar. Closing it doesn't stop
 *  anything — the bar carries on under the model in the drawer. */
function OssCheckModal({ id, state, onClose }: { id: string; state: OssModelState | undefined; onClose: () => void }): JSX.Element {
  const m = OPEN_SOURCE_MODELS.find((x) => x.id === id)!
  const [result, setResult] = useState<OssCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [starting, setStarting] = useState(false)

  async function check(): Promise<void> {
    setChecking(true)
    try {
      setResult(await api.ossCheck(id))
    } catch (err) {
      reportError('Could not check this computer.')(err)
    } finally {
      setChecking(false)
    }
  }

  useEffect(() => {
    void check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Esc closes it, like any window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function setup(): Promise<void> {
    setStarting(true)
    await api.ossSetup(id).catch(reportError('Could not start the download.'))
    setStarting(false)
  }

  const started = busy(state) || starting
  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(6, 10, 13, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 260, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div style={{ width: 440, maxWidth: 'calc(100vw - 32px)', background: 'var(--bg-surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-md)', padding: 22 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <div style={{ fontWeight: 600, fontSize: 15, flex: 1 }}>Can this computer run {m.label}?</div>
          <button className="btn btn-ghost" style={{ padding: 4 }} onClick={onClose} title="Close">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginBottom: 14 }}>
          {m.vendor} · a {m.downloadGB} GB download · {m.blurb}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 120 }}>
          {!result && <div style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>Checking disk space, memory, GPU and Ollama…</div>}
          {result?.checks.map((c) => (
            <div key={c.label} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <Icon name={CHECK_ICON[c.status]} size={14} style={{ color: CHECK_COLOR[c.status], flexShrink: 0, marginTop: 2 }} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{c.label}</span>
                <span style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--text-muted)' }}>{c.detail}</span>
                {c.action && <LinkButton onClick={() => window.open(c.action!.url)}>{c.action.label}</LinkButton>}
              </div>
            </div>
          ))}
        </div>

        <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {state?.phase === 'ready' ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              {m.label} is set up and on — pick “Open source” above Chat’s message box to use it.
            </div>
          ) : started ? (
            <>
              <ProgressBar state={state && busy(state) ? state : { id, phase: 'downloading' }} />
              <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>You can close this — the download carries on, and shows under the model in AI models.</div>
            </>
          ) : (
            (state?.phase === 'interrupted' || state?.phase === 'error') && (
              <div style={{ fontSize: 12, color: 'var(--danger)' }}>{state.message ?? 'The download stopped.'} Setting it up again resumes it.</div>
            )
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            {!started && state?.phase !== 'ready' && (
              <button className="btn btn-ghost" disabled={checking} onClick={() => void check()}>
                {checking ? 'Checking…' : 'Check again'}
              </button>
            )}
            {state?.phase === 'ready' || started ? (
              <button className="btn btn-primary" onClick={onClose}>
                Close
              </button>
            ) : (
              <button className="btn btn-primary" disabled={!result?.canSetup || checking} onClick={() => void setup()}>
                Setup this model
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
