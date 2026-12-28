import { homedir } from 'os'
import { AGENTS, findExecutable, isAgentActive, type Access, type AgentId } from './agents.js'
import { logoLines, logoWidth, supportsTrueColor } from './logo.js'
import { bold, dim, red, useColor, yellow } from './ui.js'
import { bar, barParts, usageLine, usageOf } from './usage.js'

/**
 * The session header — wave logo, "Caspian v…", the folder, autopilot, and a usage bar
 * per installed tool — pinned to the top of the window by screen.ts while the conversation
 * scrolls beneath it. The tool running right now gets a teal "(active)" after its usage.
 */

const ESC = '\x1b'

/** `C:\Users\me\code\app` → `~\code\app`. */
export function tildePath(p: string): string {
  const home = homedir()
  return p.toLowerCase().startsWith(home.toLowerCase()) ? `~${p.slice(home.length)}` : p
}

/** The primary colour: the logo's teal. */
export function primary(s: string, color = useColor): string {
  if (!color) return s
  return supportsTrueColor() ? `${ESC}[38;2;92;190;194m${s}${ESC}[39m` : `${ESC}[38;5;73m${s}${ESC}[39m`
}

/** The settings the header shows — the two that change how every request runs. */
export interface HeaderSettings {
  autopilot: 'off' | 'on'
  preflight: boolean
  /** Requests run on OpenRouter or an open-source model (builtinAgent.ts) instead of a tool. */
  engine?: { kind: 'caspian-pro' | 'open-source'; model: string }
}


const ACTIVE = '(active)'

/** Why each tool isn't offered, when it isn't: signed out, no plan, limit hit (set once per
 *  session from the sign-in checks, and again when a run fails on its plan or limit). */
const blockedTools = new Map<AgentId, string>()

/** "caspian 0.3.3 available — …" once update.ts finds a newer release; null hides it. */
let updateLine: string | null = null

export function setUpdateNotice(text: string | null): void {
  updateLine = text
}

export function setToolAccess(id: AgentId, access: Access): void {
  if (access.usable || !access.blocked) {
    blockedTools.delete(id)
    return
  }
  const text =
    access.blocked === 'signed-out'
      ? 'not signed in'
      : access.blocked === 'limit'
        ? 'usage limit reached — not used this session'
        : access.plan
          ? `${access.plan} plan — not used`
          : 'no plan — not used'
  blockedTools.set(id, text)
}

/** One line per installed tool: a thin bar for how much of its plan's tightest window is used
 *  (the used part teal — yellow from 75%, red from 90% — on a grey track), the windows and reset
 *  time, today's tokens, and `(active)` in teal at the end while it's running. Tools that report
 *  no limits get just the grey track. Updated live from every call (usage.ts). */
export function usageLines(installed = AGENTS.filter((a) => findExecutable(a.id)), now = new Date(), color = useColor): string[] {
  if (!installed.length) return [dim('No AI tools found — `caspian agents`')]
  const width = Math.max(0, ...installed.map((a) => a.label.length))
  return installed.map((a) => {
    const active = isAgentActive(a.id)
    // Running: the name goes teal too, not just the "(active)" after the usage.
    const label = active ? `${primary(a.label, color)}${' '.repeat(width - a.label.length)}` : dim(a.label.padEnd(width))
    const tag = active ? ` ${primary(ACTIVE, color)}` : ''
    const blocked = blockedTools.get(a.id)
    if (blocked) return `${label}  ${dim(bar(0))}  ${yellow(blocked)}${tag}`
    const u = usageLine(usageOf(a.id), now, a.reportsLimits ? 'no limit data yet' : "doesn't report limits")
    if (u.fraction === null) return `${label}  ${dim(bar(0))}  ${dim(u.text)}${tag}`
    const tone = u.fraction >= 0.9 ? red : u.fraction >= 0.75 ? yellow : (t: string): string => primary(t)
    const [used, rest] = barParts(u.fraction)
    return `${label}  ${used ? tone(used) : ''}${dim(rest)}  ${u.fraction >= 0.75 ? tone(u.text) : dim(u.text)}${tag}`
  })
}

/** `compact`: text only, no logo — for a short window. */
export function headerLines(version: string, cwd: string, settings: HeaderSettings, compact = false): string[] {
  const text = [
    `${bold('Caspian')} ${dim(`v${version}`)}`,
    dim(tildePath(cwd)),
    ...usageLines(),
    ...(settings.engine
      ? [`${dim('Running on:')} ${primary(settings.engine.kind === 'caspian-pro' ? 'OpenRouter' : 'Open source')} ${dim(`${settings.engine.model} · built-in agent · /use auto for your tools`)}`]
      : []),
    [
      `${dim('Autopilot:')} ${settings.autopilot === 'off' ? dim('Off') : primary('On')}`,
      `${dim('Pre-flight:')} ${settings.preflight ? primary('On') : dim('Off')}`,
      dim('Type /settings to change')
    ].join(` ${dim('|')} `),
    ...(updateLine ? [primary(`↑ ${updateLine}`)] : [])
  ]
  if (compact || process.env.NO_COLOR) return ['', ...text.map((t) => `  ${t}`), '']
  const logo = logoLines()
  // Text sits beside the logo, centred on it; lines beyond the logo's height run on below it.
  const textAt = Math.max(0, Math.floor((logo.length - text.length) / 2))
  const rows = Math.max(logo.length, textAt + text.length)
  const blank = ' '.repeat(logoWidth)
  return [
    '',
    ...Array.from({ length: rows }, (_, i) => `  ${logo[i] ?? blank}${text[i - textAt] ? `   ${text[i - textAt]}` : ''}`),
    ''
  ]
}
