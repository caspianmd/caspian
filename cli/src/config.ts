import { readJsonFileSync } from './jsonFile.js'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { agentName, parseAgentId, type AgentId } from './agents.js'
import type { Tier } from './triage.js'

/**
 * Everything caspian keeps on disk lives in one folder: `~/.caspian` (or `$CASPIAN_HOME`).
 * - `config.json` — the default tool and per-tool model picks (see `Config`).
 * - `model-table.json` — last fetched copy of the live pricing table (see estimate.ts).
 * - `sessions/<id>.json` — saved conversations for `--continue` / `--resume` (see sessions.ts).
 */

export const CASPIAN_HOME = process.env.CASPIAN_HOME ?? path.join(os.homedir(), '.caspian')
export const configPath = (): string => path.join(CASPIAN_HOME, 'config.json')
export const modelTableCachePath = (): string => path.join(CASPIAN_HOME, 'model-table.json')

export interface AgentModels {
  /** Model for FAST-tier requests and for caspian's own triage pass. */
  fast?: string
  /** Model for BALANCED-tier requests. */
  balanced?: string
  /** Model for CAPABLE-tier requests. */
  capable?: string
}

export interface Config {
  /** Tool to use when `--agent` isn't given. Unset = the first installed one. */
  agent?: AgentId
  /** Overrides the built-in fast/balanced/capable picks per tool. */
  models?: Partial<Record<AgentId, AgentModels>>
  /** Let tools run shell commands during a change by default (same as `--shell`). */
  allowShell?: boolean
  /** Load a repo's `.mcp.json` servers into Claude Code runs (default off; same as
   *  `--project-mcp`). */
  projectMcp?: boolean
  /** Let tools load a repo's own settings, hooks included (default off; same as
   *  `--project-settings`). */
  projectSettings?: boolean
  /** Pre-flight (default on): a card to approve before every change. Off: changes run at once. */
  preflight?: boolean
  /** Compact the output of the shell commands a tool runs before the model sees it (default
   *  on; Claude Code only). Raw output is kept in `<repo>/.caspian/raw/` when it matters. */
  compactOutput?: boolean
  /** Autopilot (default "on"): triage each request on your cheapest logged-in tool and pick the
   *  model — and, with several tools installed, the tool — from its tier. "off": every request
   *  runs on the default tool's own default model. Older files hold true/false, or
   *  "basic"/"advanced", which both mean on. */
  autopilot?: AutopilotMode | 'basic' | 'advanced' | boolean
  /** What you're on per tool, when caspian detects it wrong: "none" (don't offer it), "api"
   *  (billed per token), or a plan name ("pro", "max", "plus"…). E.g. { "codex": "none" }.
   *  Tools are named as you'd type them — "claude", "codex", "gemini", "cursor", "devin", "grok"
   *  (the older "claude-code" still works) — here, in `models`, `route` and `agent`. */
  plans?: Partial<Record<AgentId, string>>
  /** The most the project memory and last handoff may add to every request, in tokens
   *  (default 4000). */
  contextBudgetTokens?: number
  /** What savings are measured against: the model you'd otherwise leave a single tool on, e.g.
   *  "claude-opus-5-5". Unset = the default tool's capable model. */
  baseline?: string
  /** Always send a tier to this tool when it's installed and logged in, e.g. { "capable": "codex" }. */
  route?: Partial<Record<Tier, AgentId>>
  /** With the Caspian desktop app installed, leave each session that did something there as a
   *  temporary project to turn into a real one (default on; desktop.ts). */
  desktopDrafts?: boolean
  /** Run requests on OpenRouter or a downloaded open-source model (the built-in agent,
   *  builtinAgent.ts) instead of an installed tool: `caspian use openrouter` / `caspian use open-source`.
   *  `caspian use <tool>` clears it. */
  engine?: { kind: 'caspian-pro' | 'open-source'; model: string }
}

/** Off: manual execution. On: tier routing on this computer. */
export type AutopilotMode = 'off' | 'on'

/** Reads every value config.json has ever held: only false / "off" turn it off. */
export function autopilotMode(value: Config['autopilot']): AutopilotMode {
  return value === false || value === 'off' ? 'off' : 'on'
}

async function readJson<T>(file: string): Promise<T | null> {
  return readJsonFileSync<T>(file)
}

/** Write-then-rename so an interrupted write never leaves a truncated file behind. */
export async function writeJson(file: string, value: unknown, mode?: number): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf-8', mode })
  await fs.rename(tmp, file)
}

/** Tools in config.json go by the names people type ("claude", "codex", …); any name
 *  `parseAgentId` knows reads fine, and an unknown one is left out. */
function toolKeys<T>(record: Record<string, T> | undefined, convert: (name: string) => string | null): Record<string, T> | undefined {
  if (!record || typeof record !== 'object') return record
  const out: Record<string, T> = {}
  for (const [k, v] of Object.entries(record)) {
    const key = convert(k)
    if (key) out[key] = v
  }
  return out
}

function toolValues(record: Record<string, string> | undefined, convert: (name: string) => string | null): Record<string, string> | undefined {
  if (!record || typeof record !== 'object') return record
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(record)) {
    const value = typeof v === 'string' ? convert(v) : null
    if (value) out[k] = value
  }
  return out
}

/** `config` with every tool name passed through `convert` (to ids on read, to names on write). */
function convertTools(config: Config, convert: (name: string) => string | null): Config {
  const out = { ...config } as Record<string, unknown>
  if (typeof config.agent === 'string') {
    const agent = convert(config.agent)
    if (agent) out.agent = agent
    else delete out.agent
  }
  if (config.models) out.models = toolKeys(config.models, convert)
  if (config.plans) out.plans = toolKeys(config.plans, convert)
  if (config.route) out.route = toolValues(config.route as Record<string, string>, convert)
  return out as Config
}

/** config.json as read → tool ids, whichever names it used. */
export const configFromFile = (raw: Config): Config => convertTools(raw, parseAgentId)

/** → config.json, tools by the names people type. */
export const configToFile = (config: Config): Config =>
  convertTools(config, (id) => {
    const parsed = parseAgentId(id)
    return parsed ? agentName(parsed) : null
  })

export async function readConfig(): Promise<Config> {
  const raw = await readJson<Config>(configPath())
  return raw ? configFromFile(raw) : {}
}

export async function writeConfig(config: Config): Promise<void> {
  await writeJson(configPath(), configToFile(config))
}
