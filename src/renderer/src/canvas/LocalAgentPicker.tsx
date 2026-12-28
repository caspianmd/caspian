import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { OPEN_SOURCE_MODELS, proTextModels, type LocalAgentId, type LocalAgentStatus, type OpenSourceModel } from '@shared/ipc'
import { api } from '../lib/api'
import { useOpenRouterKey } from '../lib/openrouterKey'
import { Icon } from '../components/icons'

/** What an AI call will run on: a local tool, a downloaded open-source model, OpenRouter, or
 *  nothing usable yet (no key and no tool picked). */
export type AiSource = LocalAgentId | 'open-source' | 'caspian-pro' | null

/** Every picker on screen (Copilot's, a confirm card's) re-reads the pick when any of them changes it. */
const PICK_CHANGED_EVENT = 'caspian-local-agent-changed'

/** Which AI runs Copilot and builds — one tag per option, one selected at a time: the AI coding
 *  tools found on this computer (Claude, Codex, Gemini, Cursor, Devin, Grok), each running on
 *  the person's own login (see main/canvas/localAgents.ts), plus OpenRouter when a key is set.
 *  A dropdown after the tags picks the selected tool's model (or leaves the tool's own default),
 *  remembered per tool.
 *  Shown above Copilot's message box and
 *  on the pre-flight confirm cards (`onChange` lets a card re-estimate and hold its Proceed button
 *  until something usable is picked). Re-checks what's installed whenever the window regains
 *  focus, so a tool installed while Caspian is running shows up without a restart. */
export function LocalAgentPicker({
  disabled = false,
  onChange
}: {
  disabled?: boolean
  /** Called with the effective source once it's known, and again whenever it changes (the new
   *  pick is already saved by then, so an estimate fetched in response reflects it). */
  onChange?: (source: AiSource) => void
}): JSX.Element | null {
  const [installed, setInstalled] = useState<LocalAgentStatus[] | null>(null)
  const [picked, setPicked] = useState<LocalAgentId | null>(null)
  const [models, setModels] = useState<Partial<Record<LocalAgentId, string | null>>>({})
  // OpenRouter turned off (or every model of it) in the AI models drawer: no tag.
  const [proOn, setProOn] = useState(true)
  // Open-source models set up on this computer and turned on in the AI models drawer.
  const [ossReady, setOssReady] = useState<OpenSourceModel[]>([])
  const [ossPick, setOssPick] = useState<string | null>(null)

  const key = useOpenRouterKey()
  const hasKey = !!key?.source && proOn

  const scan = useCallback(async () => {
    const [found, prefs, access, oss] = await Promise.all([api.aiDetectLocalAgents(), api.appGetPrefs(), api.aiModelAccessGet(), api.ossStates()])
    const ossOff = access.disabledTools.includes('open-source') ? OPEN_SOURCE_MODELS.map((m) => m.id) : (access.disabledModels['open-source'] ?? [])
    setOssReady(OPEN_SOURCE_MODELS.filter((m) => !ossOff.includes(m.id) && oss.some((s) => s.id === m.id && s.phase === 'ready')))
    setOssPick(prefs.openSourceModel)
    setProOn(!access.disabledTools.includes('caspian-pro') && proTextModels(access).some((m) => !(access.disabledModels['caspian-pro'] ?? []).includes(m.id)))
    setInstalled(found.filter((a) => a.installed))
    setPicked(prefs.localAgent)
    setModels(prefs.localAgentModels)
  }, [])

  useEffect(() => {
    const rescan = (): void => void scan().catch(() => undefined)
    rescan()
    window.addEventListener('focus', rescan)
    window.addEventListener(PICK_CHANGED_EVENT, rescan)
    // A model finishing setup, or deleted, changes what's offered.
    const offOss = api.onOssStates(rescan)
    const offTools = api.onAiToolsChanged(rescan)
    return () => {
      offTools()
      offOss()
      window.removeEventListener('focus', rescan)
      window.removeEventListener(PICK_CHANGED_EVENT, rescan)
    }
  }, [scan])

  // A picked tool that has since been uninstalled counts as no pick (the main process does the same).
  const current = installed?.some((a) => a.id === picked) ? picked : null
  // An open-source pick counts only while no tool is picked and it's still set up and on.
  const ossCurrent = !current && ossPick && ossReady.some((m) => m.id === ossPick) ? ossPick : null
  const ready = !!key && !!installed
  const source: AiSource = current ?? (ossCurrent ? 'open-source' : hasKey ? 'caspian-pro' : null)

  useEffect(() => {
    if (ready) onChange?.(source)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, source])

  async function choose(id: LocalAgentId | null): Promise<void> {
    // Saved before it's shown as picked, so `onChange` (and any estimate it triggers) sees it.
    await api.appSetPrefs({ localAgent: id, openSourceModel: null }).catch(() => undefined)
    setPicked(id)
    setOssPick(null)
    window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
  }

  async function chooseOpenSource(id: string): Promise<void> {
    await api.appSetPrefs({ localAgent: null, openSourceModel: id }).catch(() => undefined)
    setPicked(null)
    setOssPick(id)
    window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
  }

  async function chooseModel(agent: LocalAgentId, model: string | null): Promise<void> {
    const saved = await api.appSetPrefs({ localAgentModels: { [agent]: model } }).catch(() => null)
    setModels(saved?.localAgentModels ?? { ...models, [agent]: model })
    window.dispatchEvent(new Event(PICK_CHANGED_EVENT))
    // Same tool, different model: tell the card anyway, so its estimate follows the model.
    onChange?.(source)
  }

  if (!ready || !installed) return null

  const currentTool = installed.find((a) => a.id === current)
  const currentModel = current ? models[current] ?? null : null
  // The saved pick stays listed even if the tool no longer offers it (e.g. Cursor's account list
  // changed), so the dropdown never silently shows something other than what will run.
  const modelOptions = currentTool?.models ?? []
  const options =
    currentModel && !modelOptions.some((m) => m.id === currentModel) ? [...modelOptions, { id: currentModel, label: currentModel }] : modelOptions

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
        {hasKey && <Tag label="OpenRouter" selected={current === null && !ossCurrent} disabled={disabled} onClick={() => void choose(null)} />}
        {installed.map((a) => (
          <Tag key={a.id} label={a.label} selected={current === a.id} disabled={disabled} onClick={() => void choose(a.id)} />
        ))}
        {ossReady.length > 0 && (
          <Tag
            label="Open source"
            selected={!!ossCurrent}
            disabled={disabled}
            onClick={() => void chooseOpenSource(ossCurrent ?? (ossPick && ossReady.some((m) => m.id === ossPick) ? ossPick : ossReady[0].id))}
          />
        )}
        {ossCurrent && (
          <select
            className="focus-ring"
            aria-label="Open-source model"
            value={ossCurrent}
            disabled={disabled}
            onChange={(e) => void chooseOpenSource(e.target.value)}
            style={{
              fontSize: 11,
              padding: '2px 6px',
              borderRadius: 999,
              border: '1px solid var(--border-soft)',
              background: 'var(--bg-elevated)',
              color: 'var(--text)',
              cursor: disabled ? 'default' : 'pointer',
              opacity: disabled ? 0.6 : 1
            }}
          >
            {ossReady.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
        {!hasKey && installed.length === 0 && ossReady.length === 0 && <Tag label="No AI tools found" selected={false} disabled onClick={() => undefined} />}
        {current && currentTool && options.length > 0 && (
          <select
            className="focus-ring"
            aria-label={`${currentTool.label} model`}
            value={currentModel ?? ''}
            disabled={disabled}
            onChange={(e) => void chooseModel(current, e.target.value || null)}
            style={{
              fontSize: 11,
              padding: '2px 6px',
              borderRadius: 999,
              border: '1px solid var(--border-soft)',
              background: 'var(--bg-elevated)',
              color: 'var(--text)',
              cursor: disabled ? 'default' : 'pointer',
              opacity: disabled ? 0.6 : 1
            }}
          >
            <option value="">Default model</option>
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  )
}

function Tag({ label, selected, disabled, onClick }: { label: string; selected: boolean; disabled: boolean; onClick: () => void }): JSX.Element {
  return (
    <button
      className="focus-ring"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      style={{
        fontSize: 11,
        padding: '3px 10px',
        borderRadius: 999,
        border: `1px solid ${selected ? 'var(--cyan-bright)' : 'var(--border-soft)'}`,
        background: selected ? 'var(--cyan-glow)' : 'var(--bg-elevated)',
        color: selected ? 'var(--cyan-bright)' : 'var(--text-faint)',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.6 : 1
      }}
    >
      {label}
    </button>
  )
}
