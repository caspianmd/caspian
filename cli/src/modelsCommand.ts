import { AGENTS, findInstalled } from './agents.js'
import { OPENROUTER_LABEL, openrouterKey } from './openrouter.js'
import { addProModel, modelEnabled, proToolFor, readModelAccess, removeProModel, toolEnabled, writeModelAccess, type ModelAccess, type ModelToolId } from './modelAccess.js'
import { checkOpenSource, deleteOpenSource, isDownloaded, ollamaModel, pullErrorMessage, pullOpenSource, readPending } from './ollama.js'
import { OPEN_SOURCE_MODELS } from './openSourceCatalog.js'
import { searchOpenRouter, toAdded, type OpenRouterModel } from './openrouterCatalog.js'
import { proImageModels, proTextModels, proVideoModels } from './proModels.js'
import { bold, cyan, dim, green, info, red, yellow } from './ui.js'

/**
 * `caspian models` — the CLI's side of the desktop app's AI models drawer. Both read and write
 * the same switches (~/.caspian/models.json) and the same open-source downloads, so whatever is
 * set up or turned off in one is in the other.
 *
 *   caspian models                    every tool and model, on or off, installed or not
 *   caspian models check <model>      can this computer run an open-source model?
 *   caspian models setup <model>      download (or resume) and set it up — Ctrl+C pauses
 *   caspian models delete <model>     remove a downloaded model from this computer
 *   caspian models on|off <tool|model>  let caspian (and the app) use it, or not
 */

export const MODELS_HELP = `${bold('caspian models')} — the AI models Caspian may use (shared with the desktop app)

  caspian models                      list every tool and model, on or off
  caspian models check <model>        can this computer run an open-source model?
  caspian models setup <model>        download and set up an open-source model (Ctrl+C pauses;
                                      run it again to resume)
  caspian models delete <model>       remove a downloaded open-source model
  caspian models on|off <tool|model>  let Caspian use it, or not — e.g. off codex, off gpt-5.5,
                                      on caspian-pro, on caspian-image, on qwen2.5-coder:7b
  caspian models search <words>       find more models on OpenRouter (text, image,
                                      video) — e.g. search kimi, search video
  caspian models add <openrouter id>  add one (it's on) · caspian models remove <id> takes it off

Run requests on them with --agent openrouter / --agent open-source (or /use openrouter, /use open-source).
Make images and videos with caspian image "…" and caspian video "…" (your OpenRouter key).`

const TOOL_IDS: ModelToolId[] = ['claude-code', 'codex', 'gemini', 'cursor', 'devin', 'grok', 'caspian-pro', 'caspian-image', 'caspian-video', 'open-source']

function toolName(word: string): ModelToolId | null {
  const w = word.toLowerCase()
  if (w === 'claude') return 'claude-code'
  if (['openrouter', 'pro', 'caspian', 'caspian-pro'].includes(w)) return 'caspian-pro'
  if (['image', 'images', 'caspian-image', 'caspian-images'].includes(w)) return 'caspian-image'
  if (['video', 'videos', 'caspian-video', 'caspian-videos'].includes(w)) return 'caspian-video'
  if (['open-source', 'opensource', 'oss', 'ollama'].includes(w)) return 'open-source'
  return (TOOL_IDS as string[]).includes(w) ? (w as ModelToolId) : null
}

/** Which tool a model id belongs to. */
function modelOwner(id: string): ModelToolId | null {
  const access = readModelAccess()
  if (proTextModels(access).some((m) => m.id === id)) return 'caspian-pro'
  if (proImageModels(access).some((m) => m.id === id)) return 'caspian-image'
  if (proVideoModels(access).some((m) => m.id === id)) return 'caspian-video'
  if (OPEN_SOURCE_MODELS.some((m) => m.id === id)) return 'open-source'
  return (AGENTS.find((a) => a.knownModels.includes(id))?.id as ModelToolId | undefined) ?? null
}

const onOff = (on: boolean): string => (on ? green('on ') : dim('off'))

async function list(): Promise<string[]> {
  const access = readModelAccess()
  const keyed = !!openrouterKey()
  const pending = new Set(await readPending())
  const out: string[] = []
  for (const a of AGENTS) {
    const installed = !!findInstalled(a.id)
    out.push(`${onOff(toolEnabled(a.id, access))} ${bold(a.label)} ${installed ? cyan('installed on your device') : dim('not installed')} ${dim(`(${a.name})`)}`)
    for (const m of a.knownModels) out.push(`    ${onOff(modelEnabled(a.id, m, access))} ${m}`)
  }
  out.push(`${onOff(toolEnabled('caspian-pro', access))} ${bold(OPENROUTER_LABEL)} ${keyed ? cyan('key set') : dim('no key yet: caspian settings')} ${dim('(openrouter)')}`)
  const proLine = (tool: ModelToolId, m: { id: string; label: string; added?: boolean }): string =>
    `    ${onOff(modelEnabled(tool, m.id, access))} ${m.id} ${dim(m.label)}${m.added ? dim(' · added') : ''}`
  for (const m of proTextModels(access)) out.push(proLine('caspian-pro', m))
  out.push(`${onOff(toolEnabled('caspian-image', access))} ${bold('OpenRouter images')} ${dim('caspian image "…" (image)')}`)
  for (const m of proImageModels(access)) out.push(proLine('caspian-image', m))
  out.push(`${onOff(toolEnabled('caspian-video', access))} ${bold('OpenRouter videos')} ${dim('caspian video "…" (video)')}`)
  for (const m of proVideoModels(access)) out.push(proLine('caspian-video', m))
  out.push(`${onOff(toolEnabled('open-source', access))} ${bold('Open source')} ${dim('runs on this computer with Ollama (open-source)')}`)
  for (const m of OPEN_SOURCE_MODELS) {
    const state = pending.has(m.id) ? yellow('download not finished — caspian models setup ' + m.id) : isDownloaded(m.id) ? cyan('set up') : dim(`${m.downloadGB} GB — caspian models check ${m.id}`)
    const usable = isDownloaded(m.id) && !pending.has(m.id)
    out.push(`    ${usable ? onOff(modelEnabled('open-source', m.id, access)) : dim('off')} ${m.id} ${dim(m.label)} · ${state}`)
  }
  out.push('', dim('caspian models on|off <tool|model> · caspian models search <words> · caspian models --help'))
  return out
}

function setSwitch(word: string, on: boolean): string {
  const access: ModelAccess = readModelAccess()
  const tool = toolName(word)
  if (tool) {
    const disabledTools = on ? access.disabledTools.filter((t) => t !== tool) : [...new Set([...access.disabledTools, tool])]
    writeModelAccess({ ...access, disabledTools })
    return `${on ? 'Turned on' : 'Turned off'}: ${word}.`
  }
  const owner = modelOwner(word)
  if (!owner) throw new Error(`No tool or model "${word}". caspian models lists them.`)
  if (on && owner === 'open-source' && !isDownloaded(word)) throw new Error(`${word} isn't on this computer yet: caspian models setup ${word}`)
  const off = access.disabledModels[owner] ?? []
  const nextOff = on ? off.filter((m) => m !== word) : [...new Set([...off, word])]
  writeModelAccess({
    disabledTools: on ? access.disabledTools.filter((t) => t !== owner) : access.disabledTools,
    disabledModels: { ...access.disabledModels, [owner]: nextOff }
  })
  return `${on ? 'Turned on' : 'Turned off'}: ${word} (${owner}).`
}

async function check(id: string): Promise<string[]> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`No open-source model "${id}". caspian models lists them.`)
  const r = await checkOpenSource(id)
  const mark = { ok: green('✓'), warn: yellow('!'), fail: red('✗') }
  return [
    `${bold(`Can this computer run ${m.label}?`)} ${dim(`${m.vendor} · a ${m.downloadGB} GB download`)}`,
    ...r.checks.flatMap((c) => [`${mark[c.status]} ${bold(c.label)} — ${c.detail}`, ...(c.action ? [`    ${c.action.label}: ${c.action.url}`] : [])]),
    '',
    r.canSetup ? green(`Ready to set up: caspian models setup ${id}`) : red('Fix what’s marked ✗ first, then check again.')
  ]
}

async function setup(id: string): Promise<number> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`No open-source model "${id}". caspian models lists them.`)
  const r = await checkOpenSource(id)
  const failed = r.checks.filter((c) => c.status === 'fail')
  if (failed.length) {
    for (const line of await check(id)) info(line)
    return 1
  }
  for (const c of r.checks.filter((x) => x.status === 'warn')) info(yellow(`! ${c.label}: ${c.detail}`))
  const ac = new AbortController()
  const onSigint = (): void => ac.abort()
  process.on('SIGINT', onSigint)
  const tty = process.stderr.isTTY
  let lastLine = ''
  const show = (line: string): void => {
    if (line === lastLine) return
    lastLine = line
    if (tty) process.stderr.write(`\r${line}\x1b[K`)
  }
  try {
    await pullOpenSource(
      id,
      (p) => {
        if (p.phase === 'setting-up') show(dim('Setting up — loading it once to make sure it runs…'))
        else {
          const pct = p.total ? Math.floor((p.completed / p.total) * 100) : 0
          const width = 30
          const bar = '█'.repeat(Math.round((pct / 100) * width)).padEnd(width, '░')
          show(`${cyan(bar)} ${pct}% ${dim(`${(p.completed / 1024 ** 3).toFixed(1)} of ${(p.total / 1024 ** 3).toFixed(1)} GB · Ctrl+C pauses`)}`)
        }
      },
      ac.signal
    )
    if (tty) process.stderr.write('\r\x1b[K')
    info(`${green('✓')} ${m.label} is set up and on. Use it with ${bold('caspian --agent open-source')} (or /use open-source ${id}).`)
    return 0
  } catch (err) {
    if (tty) process.stderr.write('\r\x1b[K')
    if (ac.signal.aborted) info(yellow(`Paused. What’s downloaded is kept — caspian models setup ${id} resumes it.`))
    else info(red(`${pullErrorMessage(err)} Retry: caspian models setup ${id}`))
    return 1
  } finally {
    process.off('SIGINT', onSigint)
  }
}

function resultLine(m: OpenRouterModel, access: ModelAccess): string {
  const tool = proToolFor(m.kind)
  const listed = (m.kind === 'text' ? proTextModels(access) : m.kind === 'image' ? proImageModels(access) : proVideoModels(access)).some((s) => s.id === m.id)
  const state = listed ? onOff(modelEnabled(tool, m.id, access)) : dim(' + ')
  const price =
    m.kind === 'text' && m.inputPerM !== undefined && m.outputPerM !== undefined
      ? `$${m.inputPerM} in / $${m.outputPerM} out per million tokens`
      : m.kind === 'video' && m.usdPerSecond
        ? `about $${m.usdPerSecond.toFixed(2)} a second`
        : ''
  const notes = [m.kind, price, m.kind === 'text' && m.tools === false ? "can't change files in the CLI" : ''].filter(Boolean).join(' · ')
  return `${state} ${m.id} ${dim(m.label)}\n      ${dim(notes)}`
}

async function search(words: string[]): Promise<number> {
  const first = words[0]?.toLowerCase()
  const kind = first === 'image' || first === 'images' ? 'image' : first === 'video' || first === 'videos' ? 'video' : undefined
  const rest = (kind ? words.slice(1) : words).join(' ')
  const results = await searchOpenRouter(rest || (kind ?? ''), { kind, limit: 25 })
  if (!results.length) {
    info(dim(`Nothing on OpenRouter matches "${words.join(' ')}".`))
    return 1
  }
  const access = readModelAccess()
  for (const m of results) info(resultLine(m, access))
  info(''); info(dim('caspian models add <id> adds one. It also has to be allowed in Caspian’s OpenRouter workspace to work.'))
  return 0
}

async function add(id: string): Promise<number> {
  const hits = (await searchOpenRouter(id, { limit: 500 })).filter((m) => m.id === id)
  if (!hits.length) throw new Error(`OpenRouter has no model "${id}". caspian models search <words> finds one.`)
  for (const m of hits) {
    addProModel(toAdded(m))
    info(`${green('✓')} Added ${bold(m.label)} (${m.kind}). It's on.`)
    if (m.kind === 'text' && m.tools === false) info(yellow("! It can't call tools, so in the CLI it can answer but not change files."))
  }
  return 0
}

/** `caspian models …` → exit code. */
export async function modelsCommand(args: string[]): Promise<number> {
  const [sub, target] = args
  if (sub === 'search' && target) return search(args.slice(1))
  if (sub === 'add' && target) return add(target)
  if (sub === 'remove' && target) {
    if (!(readModelAccess().addedModels ?? []).some((m) => m.id === target)) {
      throw new Error(`${target} wasn't added from OpenRouter. caspian models off ${target} turns a built-in one off.`)
    }
    removeProModel(target)
    info(`Removed ${target}.`)
    return 0
  }
  if (!sub) {
    for (const l of await list()) info(l)
    return 0
  }
  if (sub === '--help' || sub === '-h' || sub === 'help') {
    info(MODELS_HELP)
    return 0
  }
  if ((sub === 'on' || sub === 'off') && target) {
    info(setSwitch(target, sub === 'on'))
    return 0
  }
  if (sub === 'check' && target) {
    for (const l of await check(target)) info(l)
    return 0
  }
  if (sub === 'setup' && target) return setup(target)
  if (sub === 'delete' && target) {
    await deleteOpenSource(target)
    info(`${green('✓')} Removed ${target} from this computer.`)
    return 0
  }
  info(MODELS_HELP)
  return 1
}
