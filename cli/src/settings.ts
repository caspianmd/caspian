import { openrouterKeySource, saveOpenrouterKey } from './openrouter.js'
import { AGENTS, agentInfo, findExecutable, modelName } from './agents.js'
import { writeConfig } from './config.js'
import { baselineFor, type Session } from './copilot.js'
import { getModelTable, priceModel } from './estimate.js'
import { askHidden, dim, info, select } from './ui.js'

/**
 * `/settings`: a menu over everything a user would want to change without editing
 * `~/.caspian/config.json` by hand — autopilot, the default tool, shell
 * commands, and the Caspian account and plan. Choices apply to this session at once and are
 * saved as the default for the next one. Esc or "Done" closes it.
 */

const onOff = (on: boolean): string => (on ? 'On' : 'Off')

type Mode = 'off' | 'on'

const modeName = (m: Mode): string => (m === 'off' ? 'Off' : 'On')

async function autopilotMenu(session: Session): Promise<void> {
  const picked = await select<Mode>(
    'Autopilot',
    [
      { value: 'on', label: 'On', hint: 'triage on your cheapest tool — fast / balanced / capable picks the model and tool' },
      { value: 'off', label: 'Off', hint: "no triage — every request on the default tool's own default model" }
    ],
    session.autopilot === 'off' ? 1 : 0,
    { erase: true }
  )
  if (picked) {
    session.autopilot = picked
    session.config.autopilot = picked
  }
}

/** "Opus 5.5" — the model savings are measured against. */
async function baselineName(session: Session): Promise<string> {
  const b = baselineFor(session, await getModelTable())
  return b ? modelName(b.model) : 'none'
}

/** The model a single tool would otherwise run: any priced model of an installed tool, or Auto
 *  (the default tool's capable model). Saved as `baseline` in config.json. */
async function baselineMenu(session: Session): Promise<void> {
  const table = await getModelTable()
  const models = AGENTS.filter((a) => findExecutable(a.id)).flatMap((a) =>
    a.knownModels.filter((m) => priceModel(table, a.id, m).pricedAs).map((m) => ({ value: m, label: modelName(m), hint: a.label }))
  )
  const current = session.config.baseline
  const options = [{ value: 'auto', label: 'Auto', hint: "the default tool's capable model" }, ...models]
  const picked = await select('Savings baseline', options, Math.max(0, options.findIndex((o) => o.value === (current ?? 'auto'))), { erase: true })
  if (picked === 'auto') delete session.config.baseline
  else if (picked) session.config.baseline = picked
}

async function save(session: Session): Promise<void> {
  const c = session.config
  // "refine" was a setting once; it's `/refine <request>` now.
  delete (c as { refine?: unknown }).refine
  c.autopilot = session.autopilot
  c.allowShell = session.allowShell
  c.preflight = session.preflight
  c.agent = session.agent
  await writeConfig(c)
}

type Item = 'autopilot' | 'preflight' | 'tool' | 'baseline' | 'shell' | 'desktopDrafts' | 'openrouter' | 'done'

export async function settingsMenu(session: Session, onChange: () => void): Promise<void> {
  let last: Item = 'autopilot'
  for (;;) {
    const items: { value: Item; label: string; hint?: string }[] = [
      { value: 'autopilot', label: 'Autopilot', hint: `${modeName(session.autopilot)} — On / Off` },
      { value: 'tool', label: 'Default tool', hint: agentInfo(session.agent).label },
      { value: 'baseline', label: 'Savings baseline', hint: `${await baselineName(session)} — what savings are measured against` },
      { value: 'preflight', label: 'Pre-flight', hint: `${onOff(session.preflight)} — a card to approve before every change` },
      { value: 'shell', label: 'Shell commands', hint: `${onOff(session.allowShell)} — let tools run tests, builds, git during changes` },
      { value: 'desktopDrafts', label: 'Desktop drafts', hint: `${onOff(session.config.desktopDrafts !== false)} — leave each session in the Caspian app, to turn into a project` },
      { value: 'openrouter', label: 'OpenRouter key', hint: { env: 'set by OPENROUTER_API_KEY', file: 'saved on this computer', none: 'not set — for OpenRouter models, images and video' }[openrouterKeySource() ?? 'none'] },
      { value: 'done', label: 'Done' }
    ]
    // Erased and redrawn in the same spot, on the item just changed — toggling leaves no trail.
    const item = await select<Item>('Settings', items, items.findIndex((i) => i.value === last), { erase: true })
    if (item === null || item === 'done') {
      info(dim(`Settings · autopilot ${modeName(session.autopilot).toLowerCase()} · pre-flight ${onOff(session.preflight).toLowerCase()} · ${agentInfo(session.agent).label} · shell ${onOff(session.allowShell).toLowerCase()}`))
      return
    }
    last = item

    switch (item) {
      case 'autopilot':
        await autopilotMenu(session)
        break
      case 'preflight':
        session.preflight = !session.preflight
        break
      case 'shell':
        session.allowShell = !session.allowShell
        break
      case 'desktopDrafts':
        session.config.desktopDrafts = session.config.desktopDrafts === false
        break
      case 'tool': {
        const installed = AGENTS.filter((a) => findExecutable(a.id))
        const picked = await select(
          'Default tool',
          installed.map((a) => ({ value: a.id, label: a.label, hint: a.id === session.agent ? 'current' : '' })),
          Math.max(0, installed.findIndex((a) => a.id === session.agent)),
          { erase: true }
        )
        if (picked) session.agent = picked
        break
      }
      case 'baseline':
        await baselineMenu(session)
        break
      case 'openrouter': {
        if (openrouterKeySource() === 'env') {
          info(dim('OPENROUTER_API_KEY is set and is the key in use. Unset it to use a saved one.'))
          break
        }
        const key = await askHidden('OpenRouter key (empty to clear; Esc to keep)')
        if (key === null) break
        try {
          saveOpenrouterKey(key)
          info(dim(key.trim() ? 'Saved.' : 'Cleared.'))
        } catch (err) { info(err instanceof Error ? err.message : String(err)) }
        break
      }
    }
    await save(session)
    onChange()
  }
}
