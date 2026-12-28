import { spawn, spawnSync, type ChildProcess, type StdioOptions } from 'child_process'
import { withoutOpenRouterKey } from './openrouter.js'
import { existsSync, promises as fs, readFileSync, readdirSync } from 'fs'
import os from 'os'
import path from 'path'
import { enabledModels, toolEnabled } from './modelAccess.js'

/**
 * The AI coding CLIs caspian runs on top of, and how to find and start them. Detection mirrors
 * the desktop app's `localAgents.ts`: PATH plus the usual per-user install folders, since a
 * shell's PATH isn't always the one these tools were installed into.
 */

export type AgentId = 'claude-code' | 'codex' | 'gemini' | 'cursor' | 'devin' | 'grok'

export interface AgentInfo {
  id: AgentId
  label: string
  /** What people type for it — `--agent`, `/use`, `caspian use`, config.json. The id still
   *  works too, as do `aliases` and the label. */
  name: string
  /** Other names accepted wherever `name` is. */
  aliases: string[]
  installHint: string
  loginHint: string
  /** Built-in model per tier — `config.json`'s `models` overrides them. `fast` also runs
   *  caspian's own triage pass; an unset tier uses the tool's own default model. */
  fast?: string
  balanced?: string
  capable?: string
  /** Model ids the tool's own flag accepts, for `caspian agents`. */
  knownModels: string[]
  /** Its output says how much of the plan's limits are used (the header's usage bar). */
  reportsLimits: boolean
}

export const AGENTS: readonly AgentInfo[] = [
  {
    id: 'claude-code',
    label: 'Claude',
    name: 'claude',
    aliases: ['claude-code', 'claude code'],
    installHint: 'Install from claude.com/claude-code',
    loginHint: 'Run `claude` in a terminal and log in.',
    fast: 'claude-haiku-4-5-20251001',
    balanced: 'claude-sonnet-5-5',
    capable: 'claude-opus-5-5',
    knownModels: ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5-20251001'],
    reportsLimits: true
  },
  {
    id: 'codex',
    label: 'Codex',
    name: 'codex',
    aliases: ['codex-cli', 'openai'],
    installHint: 'npm install -g @openai/codex',
    loginHint: 'Run `codex login` in a terminal.',
    fast: 'gpt-6-luna',
    balanced: 'gpt-6.1-sol',
    capable: 'gpt-6-astra',
    knownModels: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.5'],
    // `codex exec --json` prints tokens per turn but no rate limits; its session file has them
    // (usage.ts `codexSessionLimits`, checked on 2026-10-22 with codex-cli 0.163.0).
    reportsLimits: true
  },
  {
    id: 'gemini',
    label: 'Gemini',
    name: 'gemini',
    aliases: ['gemini-cli', 'google'],
    installHint: 'npm install -g @google/gemini-cli',
    loginHint: 'Run `gemini` in a terminal and sign in.',
    fast: 'flash-lite',
    balanced: 'flash',
    capable: 'pro',
    knownModels: ['pro', 'flash', 'flash-lite'],
    reportsLimits: false
  },
  {
    id: 'cursor',
    label: 'Cursor',
    name: 'cursor',
    aliases: ['cursor-agent', 'cursor-cli'],
    installHint: 'Install from cursor.com/cli',
    loginHint: 'Run `agent login` in a terminal.',
    knownModels: ['auto'],
    reportsLimits: false
  },
  {
    id: 'devin',
    label: 'Devin',
    name: 'devin',
    aliases: ['devin-cli'],
    installHint: 'Install from docs.devin.ai/cli',
    loginHint: 'Run `devin auth login` in a terminal.',
    knownModels: ['opus', 'sonnet', 'swe', 'gpt', 'codex', 'gemini'],
    reportsLimits: false
  },
  {
    id: 'grok',
    label: 'Grok',
    name: 'grok',
    aliases: ['grok-build', 'xai'],
    installHint: 'Install from x.ai/cli',
    loginHint: 'Run `grok login` in a terminal.',
    // Which models an account gets varies (`grok models`); unset tiers use Grok's own default.
    knownModels: ['grok-4.7', 'grok-4.6', 'grok-4.5'],
    // `grok -p --output-format json` reports tokens and cost but no plan limits (checked on 2026-10-08).
    reportsLimits: false
  }
]

export const agentInfo = (id: AgentId): AgentInfo => AGENTS.find((a) => a.id === id)!

const MODEL_NAMES: Record<string, string> = {
  'claude-fable-5-1': 'Fable 5.1',
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-haiku-4-5-20251001': 'Haiku 4.5',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-5.5': 'GPT-5.5',
  pro: 'Gemini Pro',
  flash: 'Gemini Flash',
  'flash-lite': 'Gemini Flash-Lite',
  'grok-4.7': 'Grok 4.7',
  'grok-4.6': 'Grok 4.6',
  'grok-4.5': 'Grok 4.5'
}

/** A model id as people say it ("Haiku 4.5"); unset = the tool picks. */
export const modelName = (id: string | undefined): string => (id ? MODEL_NAMES[id] ?? id : 'tool default')

/** `--agent claude`, `--agent claude-code`, `/use Codex`, `"route": { "capable": "grok" }` …
 *  → the id, or null. Case and extra spaces don't matter. */
export function parseAgentId(name: string): AgentId | null {
  const n = name.trim().toLowerCase().replace(/\s+/g, ' ')
  return AGENTS.find((a) => a.id === n || a.name === n || a.aliases.includes(n) || a.label.toLowerCase() === n)?.id ?? null
}

/** The name people type for a tool: "claude", "codex", … */
export const agentName = (id: AgentId): string => agentInfo(id).name

/** Every tool's typed name, for help and error messages: "claude, codex, gemini, …". */
export const agentNames = (): string => AGENTS.map((a) => a.name).join(', ')

export const IS_WIN = process.platform === 'win32'

/** The names each tool installs its command as, most specific first. */
const COMMANDS: Record<AgentId, string[]> = {
  'claude-code': ['claude'],
  codex: ['codex'],
  gemini: ['gemini'],
  cursor: ['cursor-agent', 'agent'],
  devin: ['devin'],
  grok: ['grok']
}

/** Grok's installer puts its own `agent` command next to `grok` (~/.grok/bin) — never Cursor's. */
const isGrokBin = (dir: string): boolean => path.basename(path.dirname(path.resolve(dir))).toLowerCase() === '.grok'

function searchDirs(): string[] {
  const home = os.homedir()
  const extra: (string | undefined)[] = [path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.grok', 'bin')]
  if (IS_WIN) {
    const appData = process.env.APPDATA
    const localAppData = process.env.LOCALAPPDATA
    extra.push(appData && path.join(appData, 'npm'), localAppData && path.join(localAppData, 'cursor-agent'))
  } else {
    extra.push('/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.cursor', 'bin'))
    // nvm keeps each Node version's global installs in its own bin folder.
    const nvm = path.join(home, '.nvm', 'versions', 'node')
    try {
      for (const v of readdirSync(nvm)) extra.push(path.join(nvm, v, 'bin'))
    } catch {
      /* no nvm */
    }
  }
  const fromPath = (process.env.PATH ?? '').split(path.delimiter)
  return [...new Set([...fromPath, ...extra].filter((d): d is string => !!d))]
}

/** Windows: the real executable or npm's .cmd shim — never the extensionless sh script npm
 *  also writes, which Windows can't run. */
const EXTENSIONS = IS_WIN ? ['.exe', '.cmd', '.bat'] : ['']

/** The tool's command, or null when it isn't installed — or is turned off in the app's AI models
 *  drawer (modelAccess.ts), which makes it count as not there for everything caspian does. */
export function findExecutable(id: AgentId): string | null {
  if (!toolEnabled(id)) return null
  return findInstalled(id)
}

/** Whether the tool is installed at all, turned off or not (for messages that say which). */
export function findInstalled(id: AgentId): string | null {
  const dirs = searchDirs()
  for (const name of COMMANDS[id]) {
    for (const dir of dirs) {
      if (id === 'cursor' && isGrokBin(dir)) continue
      for (const ext of EXTENSIONS) {
        const candidate = path.join(dir, name + ext)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return null
}

export function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  return withoutOpenRouterKey({ ...process.env, PATH: searchDirs().join(path.delimiter), ...extra })
}

/** The Node script behind an npm `.cmd` shim (`"%dp0%\node_modules\…\cli.js" %*`), so it can be
 *  started with node directly instead of through cmd.exe. Null when the shim isn't that shape. */
export function shimScript(shimFile: string, shimText?: string): string | null {
  let text = shimText
  if (text === undefined) {
    try {
      text = readFileSync(shimFile, 'utf-8')
    } catch {
      return null
    }
  }
  const m = /"%(?:~)?dp0%\\?([^"%]+\.(?:c?js|mjs))"/i.exec(text)
  if (!m) return null
  // npm .cmd shims only exist on Windows: Windows path rules, whatever this runs on.
  const script = path.win32.join(path.win32.dirname(shimFile), m[1])
  return shimText !== undefined || existsSync(script) ? script : null
}

/** cmd.exe quoting for one argument: wrap in quotes, double any embedded quote. Only ever used
 *  for fixed flags and temp-file paths — never prompt text (see `canPassArgsSafely`). */
function cmdQuote(arg: string): string {
  return `"${arg.replace(/"/g, '""')}"`
}

/** How to start `file` without cmd.exe in the way: a `.cmd` shim becomes `node <script>`. */
function launchPlan(file: string): { command: string; prefix: string[]; viaCmd: boolean } {
  if (IS_WIN && /\.(cmd|bat)$/i.test(file)) {
    const script = shimScript(file)
    if (script) return { command: process.execPath, prefix: [script], viaCmd: false }
    return { command: file, prefix: [], viaCmd: true }
  }
  return { command: file, prefix: [], viaCmd: false }
}

/** Whether free text (a prompt) can go on `file`'s command line. False only for a Windows
 *  batch file caspian couldn't unwrap — cmd.exe would expand `%VAR%` and friends inside it. */
export function canPassArgsSafely(file: string): boolean {
  return !launchPlan(file).viaCmd
}

export function start(
  file: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv; stdio?: StdioOptions }
): ChildProcess {
  const plan = launchPlan(file)
  if (plan.viaCmd) {
    const line = [file, ...args].map(cmdQuote).join(' ')
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: opts.stdio,
      windowsHide: opts.stdio !== 'inherit',
      windowsVerbatimArguments: true
    })
  }
  return spawn(plan.command, [...plan.prefix, ...args], {
    cwd: opts.cwd,
    env: opts.env,
    stdio: opts.stdio,
    windowsHide: opts.stdio !== 'inherit'
  })
}

/** Stops a call and everything it started (a shim's Node child, a CLI's own workers). */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  if (IS_WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGTERM')
}

function quickOutput(file: string, args: string[], timeoutMs = 8000): Promise<string | undefined> {
  return new Promise((resolve) => {
    let out = ''
    let child: ChildProcess
    try {
      child = start(file, args, { cwd: os.tmpdir(), env: childEnv() })
    } catch {
      resolve(undefined)
      return
    }
    const timer = setTimeout(() => {
      killTree(child)
      resolve(undefined)
    }, timeoutMs)
    child.stdout?.on('data', (d) => (out += d))
    child.stderr?.on('data', (d) => (out += d)) // some tools print status to stderr
    child.on('error', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

/**
 * How a tool pays for its model calls. Only 'api' means a run costs real money per request
 * (an API key, or a cloud provider like Bedrock/Vertex) — caspian shows dollar figures only
 * then. A subscription login, or anything caspian can't tell, shows none.
 */
export type Billing = 'subscription' | 'api' | 'unknown'

/** Claude Code routed through a cloud provider bills that provider per token. */
export const usesCloudProvider = (env: NodeJS.ProcessEnv = process.env): boolean =>
  ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some((k) => env[k] && env[k] !== '0')

/** Why a tool isn't offered: signed out, no plan that covers it, or its limit hit mid-session. */
export type Blocked = 'signed-out' | 'no-plan' | 'limit'

export interface Access {
  /** Installed, signed in, and on something that pays for it, as far as caspian can tell. */
  usable: boolean
  billing: Billing
  /** The plan's name when the tool says: "Pro", "Max", "Plus", "Free"… */
  plan?: string
  blocked?: Blocked
}

const planName = (p: string): string => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()

/** `claude auth status` JSON → access. A claude.ai login only runs Claude Code on a paid plan
 *  (`subscriptionType`: pro, max, team, enterprise); without one there's nothing to run on. */
export function claudeAccess(statusJson: string): Access {
  try {
    const s = JSON.parse(statusJson) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string; subscriptionType?: string | null }
    if (s.loggedIn === false) return { usable: false, billing: 'unknown', blocked: 'signed-out' }
    if (s.apiProvider && s.apiProvider !== 'firstParty') return { usable: true, billing: 'api' }
    if (s.authMethod === 'claude.ai') {
      const plan = s.subscriptionType ? planName(s.subscriptionType) : undefined
      if (!plan || plan === 'Free') return { usable: false, billing: 'subscription', plan, blocked: 'no-plan' }
      return { usable: true, billing: 'subscription', plan }
    }
    if (s.authMethod && /api.?key|console/i.test(s.authMethod)) return { usable: true, billing: 'api' }
  } catch {
    /* not JSON — older version or an error */
  }
  return { usable: true, billing: 'unknown' }
}

/** `claude auth status` JSON → billing. */
export function claudeBilling(statusJson: string): Billing {
  return claudeAccess(statusJson).billing
}

/** Where Codex keeps its login: `$CODEX_HOME/auth.json`, by default `~/.codex/auth.json`. */
const codexAuthPath = (): string => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')

/** The ChatGPT plan in Codex's login token — `chatgpt_plan_type` and when it's paid up to.
 *  Read locally; nothing is sent anywhere. Undocumented, so anything unexpected → null. */
export function codexPlan(authJson: string, now = Date.now()): { plan: string; active: boolean } | null {
  try {
    const auth = JSON.parse(authJson) as { tokens?: { id_token?: string } }
    const payload = auth.tokens?.id_token?.split('.')[1]
    if (!payload) return null
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as Record<string, unknown>
    const info = claims['https://api.openai.com/auth'] as { chatgpt_plan_type?: string; chatgpt_subscription_active_until?: string | number | null } | undefined
    if (!info?.chatgpt_plan_type) return null
    const plan = planName(info.chatgpt_plan_type)
    const until = info.chatgpt_subscription_active_until
    const ends = typeof until === 'number' ? until * 1000 : typeof until === 'string' ? Date.parse(until) : NaN
    return { plan, active: plan !== 'Free' && (Number.isNaN(ends) || ends > now) }
  } catch {
    return null
  }
}

/** `codex login status` (+ the login file's plan) → access. ChatGPT logins need a paid plan. */
export function codexAccess(status: string, authJson: string | null, now = Date.now()): Access {
  if (signedOut('codex', status)) return { usable: false, billing: 'unknown', blocked: 'signed-out' }
  if (/api key/i.test(status)) return { usable: true, billing: 'api' }
  if (/chatgpt/i.test(status)) {
    const p = authJson ? codexPlan(authJson, now) : null
    if (!p) return { usable: true, billing: 'subscription' } // can't read the plan: as before
    return p.active ? { usable: true, billing: 'subscription', plan: p.plan } : { usable: false, billing: 'subscription', plan: p.plan, blocked: 'no-plan' }
  }
  return { usable: true, billing: 'unknown' }
}

/** `codex login status` → billing ("Logged in using ChatGPT" / "… an API key"). */
export function codexBilling(output: string): Billing {
  return codexAccess(output, null).billing
}

/** Where Grok keeps its sign-in: `~/.grok/auth.json`. */
const grokAuthPath = (): string => path.join(os.homedir(), '.grok', 'auth.json')

/** Grok has no quiet status command (`grok models` can say "not authenticated" while signed
 *  in), so: an `XAI_API_KEY` is billed per token, a saved sign-in is the account's plan, and
 *  neither means signed out. */
export function grokAccess(hasApiKey: boolean, hasLogin: boolean): Access {
  if (hasApiKey) return { usable: true, billing: 'api' }
  if (hasLogin) return { usable: true, billing: 'subscription' }
  return { usable: false, billing: 'unknown', blocked: 'signed-out' }
}

/** Asks the tool how it's logged in. Never throws; 'unknown' when it can't tell. */
export async function detectBilling(id: AgentId): Promise<Billing> {
  return (await detectAccess(id)).billing
}

/** Whether `codex login status` / `claude auth status` say the tool is signed out. */
export function signedOut(id: AgentId, output: string): boolean {
  if (id === 'claude-code') {
    try {
      return (JSON.parse(output) as { loggedIn?: boolean }).loggedIn === false
    } catch {
      return false
    }
  }
  return /not logged in|logged out|no credentials/i.test(output)
}

/** Installed + signed in + on a plan (or key) that pays for it. Tools caspian can't ask are
 *  assumed usable — config `plans` and failed runs (copilot.ts) correct that. */
export async function detectAccess(id: AgentId): Promise<Access> {
  const file = findExecutable(id)
  if (!file) return { usable: false, billing: 'unknown' }
  if (id === 'claude-code') {
    if (usesCloudProvider() || process.env.ANTHROPIC_API_KEY) return { usable: true, billing: 'api' }
    return claudeAccess((await quickOutput(file, ['auth', 'status'])) ?? '')
  }
  if (id === 'codex') {
    const status = (await quickOutput(file, ['login', 'status'])) ?? ''
    const auth = await fs.readFile(codexAuthPath(), 'utf-8').catch(() => null)
    return codexAccess(status, auth)
  }
  if (id === 'grok') return grokAccess(!!process.env.XAI_API_KEY, existsSync(grokAuthPath()))
  return { usable: true, billing: 'unknown' }
}

/** Autopilot decisions must not assume that an installed tool is authenticated. */
export async function detectDecisionAccess(id: AgentId): Promise<Access> {
  const file = findExecutable(id)
  const signedOut: Access = { usable: false, billing: 'unknown', blocked: 'signed-out' }
  if (!file) return signedOut
  if (id === 'grok') return detectAccess(id)
  if (id === 'claude-code') {
    if (usesCloudProvider() || process.env.ANTHROPIC_API_KEY) return { usable: true, billing: 'api' }
    const status = (await quickOutput(file, ['auth', 'status'])) || ''
    try {
      const value = JSON.parse(status) as { loggedIn?: boolean; authMethod?: string; apiProvider?: string }
      return value.loggedIn === true || value.authMethod || value.apiProvider ? claudeAccess(status) : signedOut
    } catch { return signedOut }
  }
  if (id === 'codex') {
    const status = (await quickOutput(file, ['login', 'status'])) || ''
    if (!/(?:logged in|api key|chatgpt)/i.test(status) || /not logged in|logged out/i.test(status)) return signedOut
    return codexAccess(status, await fs.readFile(codexAuthPath(), 'utf8').catch(() => null))
  }
  if (id === 'gemini') {
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.GOOGLE_CLOUD_ACCESS_TOKEN ||
        (process.env.GOOGLE_APPLICATION_CREDENTIALS && existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS))) return { usable: true, billing: 'api' }
    try {
      const home = process.env.GEMINI_CLI_HOME || os.homedir()
      const saved = JSON.parse(await fs.readFile(path.join(home, '.gemini', 'oauth_creds.json'), 'utf8')) as { access_token?: string; refresh_token?: string }
      if (saved.refresh_token || saved.access_token) return { usable: true, billing: 'subscription' }
    } catch { /* No usable stored login. */ }
    return signedOut
  }
  if (id === 'cursor' && process.env.CURSOR_API_KEY) return { usable: true, billing: 'api' }
  if (id === 'devin' && process.env.DEVIN_API_KEY) return { usable: true, billing: 'api' }
  const status = (await quickOutput(file, id === 'cursor' ? ['status'] : ['auth', 'status'])) || ''
  if (/not (?:logged|signed) in|unauthenticated|logged out|no credentials|login required/i.test(status)) return signedOut
  try {
    const value = JSON.parse(status) as { authenticated?: boolean; loggedIn?: boolean; email?: string }
    if (value.authenticated === false || value.loggedIn === false) return signedOut
    if (value.authenticated === true || value.loggedIn === true || value.email) return { usable: true, billing: 'unknown' }
    return signedOut
  } catch { /* Some tools return a human-readable status. */ }
  return /(?:logged in|signed in|authenticated|[\w.+-]+@[\w.-]+\.[a-z]{2,})/i.test(status) ? { usable: true, billing: 'unknown' } : signedOut
}

/** Cursor's offered models are account-dependent; never treat its opaque Auto default as priced. */
export async function decisionModels(id: AgentId): Promise<string[]> {
  const known = enabledModels(id, agentInfo(id).knownModels)
  if (id !== 'cursor') return known
  const file = findExecutable(id)
  if (!file) return []
  const listing = await quickOutput(file, ['--list-models'])
  const models = (listing || '').split(/\r?\n/).map((line) => /^\s*([\w.:/[\]-]+)\s+-\s+/.exec(line)?.[1]).filter((m): m is string => !!m && m !== 'auto')
  return enabledModels(id, models)
}

/** `config.plans`: what the user says they're on beats what caspian detected. "none" → not
 *  offered; "api" → billed per token; any other word → that plan. */
export function withPlanOverride(access: Access, override: string | undefined): Access {
  if (!override) return access
  const o = override.trim().toLowerCase()
  if (o === 'none') return { usable: false, billing: access.billing, plan: access.plan, blocked: 'no-plan' }
  if (o === 'api') return { usable: true, billing: 'api' }
  return { usable: true, billing: 'subscription', plan: planName(override.trim()) }
}

/** A failed run's error → it says the plan doesn't cover it, or a limit is used up. */
export function blockedBy(error: string): Blocked | null {
  if (/usage limit|rate.?limit|limit (reached|exceeded)|quota|too many requests|\b429\b/i.test(error)) return 'limit'
  if (/upgrade (your|to)|not (available|included) (on|in|with) your (plan|subscription)|requires a (paid|pro|plus)|payment required|\b402\b|no active subscription/i.test(error))
    return 'no-plan'
  return null
}

// ---- Activity: which tools are running right now (the header's "Piloting" line) ----------

const running = new Map<AgentId, number>()
const activityListeners = new Set<() => void>()

/** Called whenever a tool starts or stops; returns an unsubscribe function. */
export function onAgentActivity(fn: () => void): () => void {
  activityListeners.add(fn)
  return () => activityListeners.delete(fn)
}

export const isAgentActive = (id: AgentId): boolean => (running.get(id) ?? 0) > 0

/** Marks `id` as running for the duration of `work` (calls can overlap, e.g. a background
 *  context refresh alongside the next request). */
export async function trackAgent<T>(id: AgentId, work: () => Promise<T>): Promise<T> {
  const bump = (d: number): void => {
    running.set(id, Math.max(0, (running.get(id) ?? 0) + d))
    for (const fn of activityListeners) fn()
  }
  bump(1)
  try {
    return await work()
  } finally {
    bump(-1)
  }
}

export interface AgentStatus {
  info: AgentInfo
  file: string | null
  version?: string
}

const versions = new Map<AgentId, Promise<string | null>>()

/** The tool's `--version` (its first line), asked once per process; null when it won't say. */
export function toolVersion(id: AgentId): Promise<string | null> {
  let v = versions.get(id)
  if (!v) {
    const file = findExecutable(id)
    v = file ? quickOutput(file, ['--version']).then((out) => out?.trim().split(/\r?\n/)[0]?.slice(0, 80) || null) : Promise.resolve(null)
    versions.set(id, v)
  }
  return v
}

/** Which tools are installed here, with their version when `--version` answers. */
export async function detectAgents(withVersions = true): Promise<AgentStatus[]> {
  return Promise.all(
    AGENTS.map(async (info): Promise<AgentStatus> => {
      const file = findExecutable(info.id)
      if (!file || !withVersions) return { info, file }
      const out = await quickOutput(file, ['--version'])
      return { info, file, version: out?.trim().split(/\r?\n/)[0]?.slice(0, 80) || undefined }
    })
  )
}
