import { AGENTS, agentInfo, type AgentId, type Billing } from './agents.js'
import { modelEnabled } from './modelAccess.js'
import type { Config } from './config.js'
import type { ModelTable } from './estimate.js'
import { priceModel } from './estimate.js'
import type { Tier } from './triage.js'
import type { Headroom } from './usage.js'

/**
 * Which tool, and which of its models, runs a request — picked per request from the tier
 * the triage gave it, across every installed, logged-in tool:
 *
 *  1. a tool the user routed this tier to in config.json (`route`), if it's usable;
 *  2. otherwise prefer tools that cost nothing extra per request — a subscription first, then
 *     tools whose billing caspian can't tell, and pay-per-token API keys last;
 *  3. within that group: FAST → the cheapest model on offer, CAPABLE → the strongest (the
 *     model table's coding-agent score; list price only where no model has one), BALANCED → stay on the
 *     current tool. Ties go to the current tool, then the usual tool order.
 *
 * Pure: the caller detects access and loads the table, so this is easy to test.
 */

export interface Candidate {
  agent: AgentId
  billing: Billing
  /** Room left on its plan's limits (usage.ts `headroom`); unset = no limit to go by. */
  room?: Headroom
}

export interface Route {
  agent: AgentId
  /** Unset = the tool's own default model. */
  model?: string
  /** Short reason shown next to the pick, e.g. "strongest on your subscriptions". */
  reason: string
}

/** Nearest tier first, when a tier's own model is turned off in the AI models drawer. */
const FALLBACK: Record<Tier, Tier[]> = {
  fast: ['fast', 'balanced', 'capable'],
  balanced: ['balanced', 'capable', 'fast'],
  capable: ['capable', 'balanced', 'fast']
}

/** The model a tier runs on `agent`: config's pick, else the tool's built-in one — skipping any
 *  model turned off in the app's AI models drawer for the nearest tier's, then any other model
 *  of the tool still on. Undefined = the tool's own default. */
export function modelForTier(config: Config, agent: AgentId, tier: Tier): string | undefined {
  const own = config.models?.[agent] ?? {}
  const info = agentInfo(agent)
  const wanted = own[tier] ?? info[tier]
  if (!wanted || modelEnabled(agent, wanted)) return wanted
  for (const t of FALLBACK[tier]) {
    const m = own[t] ?? info[t]
    if (m && modelEnabled(agent, m)) return m
  }
  return info.knownModels.find((m) => modelEnabled(agent, m)) ?? wanted
}

const BILLING_RANK: Record<Billing, number> = { subscription: 0, unknown: 1, api: 2 }
const BILLING_WORDS: Record<Billing, string> = {
  subscription: 'on your subscriptions',
  unknown: 'among your tools',
  api: 'on your API keys'
}

/** `chooseRoute`, minus tools whose plan is nearly out or too low for the change — even the
 *  tool the user routed this tier to. The reason names a skipped tool when it would have been
 *  the pick. Every tool low: chosen as if none were, and the caller warns. */
export function routeWithRoom(tier: Tier, candidates: Candidate[], home: AgentId, config: Config, table: ModelTable): Route {
  const wanted = chooseRoute(tier, candidates, home, config, table)
  const roomy = candidates.filter((c) => c.room?.ok !== false)
  const short = candidates.find((c) => c.agent === wanted.agent && c.room?.ok === false)
  if (!short || !roomy.length) return wanted
  const route = chooseRoute(tier, roomy, home, config, table)
  return { ...route, reason: [route.reason, `${agentInfo(short.agent).label} skipped: ${short.room!.why}`].filter(Boolean).join(' · ') }
}

export function chooseRoute(tier: Tier, candidates: Candidate[], home: AgentId, config: Config, table: ModelTable): Route {
  const pick = (agent: AgentId, reason: string): Route => ({ agent, model: modelForTier(config, agent, tier), reason })

  const routed = config.route?.[tier]
  if (routed && candidates.some((c) => c.agent === routed)) return pick(routed, 'your route setting')
  if (candidates.length <= 1) return pick(candidates[0]?.agent ?? home, '')

  const bestRank = Math.min(...candidates.map((c) => BILLING_RANK[c.billing]))
  const group = candidates.filter((c) => BILLING_RANK[c.billing] === bestRank)
  const where = BILLING_WORDS[group[0].billing]
  const order = (a: AgentId): number => (a === home ? -1 : AGENTS.findIndex((x) => x.id === a))

  if (tier === 'balanced' || group.length === 1) {
    const chosen = group.find((c) => c.agent === home) ?? [...group].sort((a, b) => order(a.agent) - order(b.agent))[0]
    return pick(chosen.agent, group.length === 1 && candidates.length > 1 ? `only tool ${where}` : '')
  }

  // FAST: lowest output price. CAPABLE: highest, standing in for strength. Models the table can't
  // price rank last either way.
  const known = group.map((c) => {
    const m = priceModel(table, c.agent, modelForTier(config, c.agent, tier))
    return { c, price: m.pricedAs ? m.pricing.outputPerM : null }
  })
  const byPrice = (x: number | null, y: number | null): number => {
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1
    return tier === 'fast' ? x - y : y - x
  }
  known.sort((a, b) => byPrice(a.price, b.price) || order(a.c.agent) - order(b.c.agent))
  const best = known[0]
  const reason = tier === 'fast' ? 'cheapest' : 'strongest'
  return pick(best.c.agent, `${reason} ${where}`)
}
