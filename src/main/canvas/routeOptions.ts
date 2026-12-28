import { detectAccess, type Access, type AgentId } from '../../../cli/src/agents.js'
import { readConfig as readCliConfig } from '../../../cli/src/config.js'
import { priceModel } from '../../../cli/src/estimate.js'
import { routeWithRoom, type Candidate, type Route } from '../../../cli/src/routing.js'
import { TIERS } from '../../../cli/src/triage.js'
import { AI_PROVIDERS, LOCAL_AGENTS, OPEN_SOURCE_MODELS, type AiModelOverride, type BuildRouteOption, type LocalAgentId, type RouteTier } from '../../../shared/ipc'
import { proCheapModel, resolveModelConfig } from '../appSettings'
import type { AppState } from '../state'
import { estimateReviseFromPromptCost } from './designCanvas'
import { isLocalAgentUsable } from './localAgents'
import { cliModelTable } from './localAutopilot'
import { headroom, labelOf, usageOf } from './planLimits'

/**
 * The Chat-mode pre-flight's columns, offered the way the caspian CLI's pre-flight does
 * (cli/src/copilot.ts `preflightRoutes`): one route per tier — Fast, Balanced, Capable — across
 * every installed, signed-in tool (`routeWithRoom`: subscriptions before API keys, Fast the
 * cheapest model, Capable the strongest, Balanced stays on the picked tool), merged when
 * two tiers land on the same tool and model. Each column carries its own estimate, and runs as a
 * one-build override, never changing the saved pick.
 *
 * On OpenRouter (no local tool picked) the tiers are the provider's cheap model for Fast and the
 * configured model otherwise — the same split Copilot's own triage uses.
 */
export async function buildRouteOptions(
  state: AppState,
  canvasId: string,
  instruction: string,
  suggestedTier: RouteTier = 'balanced'
): Promise<BuildRouteOption[]> {
  const current = await resolveModelConfig()
  const routes = current.openSource
    ? ossRoutes(current.openSource)
    : current.localAgent
      ? await localRoutes(current.localAgent)
      : proRoutes(current.model)
  return Promise.all(
    routes.map(async (r) => {
      const estimate = await estimateReviseFromPromptCost(state, canvasId, instruction, r.override)
      return {
        tiers: r.tiers,
        suggested: r.tiers.includes(suggestedTier),
        override: r.override,
        toolLabel: r.toolLabel,
        modelLabel: r.modelLabel,
        billing: r.billing,
        reason: r.reason,
        costUsd: r.apiRates ? (estimate.inputTokens / 1e6) * r.apiRates.inputPerM + (estimate.outputTokens / 1e6) * r.apiRates.outputPerM : undefined,
        estimate
      }
    })
  )
}

interface RouteColumn {
  tiers: RouteTier[]
  override: AiModelOverride
  toolLabel: string
  modelLabel: string
  billing: string
  reason: string
  /** Set for a tool billed per token: the model's list rates, for the column's $ figure. */
  apiRates?: { inputPerM: number; outputPerM: number }
}

/** Adds `tier` to the column already on `key`, else starts a new one. */
function merge(out: (RouteColumn & { key: string })[], key: string, tier: RouteTier, make: () => RouteColumn): void {
  const same = out.find((o) => o.key === key)
  if (same) same.tiers.push(tier)
  else out.push({ ...make(), tiers: [tier], key })
}

/** On an open-source model there's one route: the model picked, for every tier. */
function ossRoutes(id: string): RouteColumn[] {
  return [
    {
      tiers: [...TIERS],
      override: { provider: 'caspian', model: `oss/${id}`, localAgent: null, openSource: id },
      toolLabel: 'Open source',
      modelLabel: OPEN_SOURCE_MODELS.find((m) => m.id === id)?.label ?? id,
      billing: 'Free, on this computer',
      reason: 'your model'
    }
  ]
}

function proRoutes(configured: string): RouteColumn[] {
  const cheap = proCheapModel(configured)
  const out: (RouteColumn & { key: string })[] = []
  for (const tier of TIERS) {
    const model = tier === 'fast' ? cheap : configured
    merge(out, model, tier, () => ({
      tiers: [],
      override: { provider: 'caspian', model, localAgent: null },
      toolLabel: 'OpenRouter',
      modelLabel: model,
      billing: 'your OpenRouter credit',
      reason: tier === 'fast' ? 'cheapest' : 'your model'
    }))
  }
  return out
}

/** Sign-in/billing checks start a process per tool — kept for a minute so reopening a card is quick. */
const ACCESS_TTL_MS = 60_000
const accessCache = new Map<LocalAgentId, { at: number; access: Promise<Access> }>()
function accessOf(agent: LocalAgentId): Promise<Access> {
  const hit = accessCache.get(agent)
  if (hit && Date.now() - hit.at < ACCESS_TTL_MS) return hit.access
  const access = detectAccess(agent as AgentId).catch((): Access => ({ usable: false, billing: 'unknown' }))
  accessCache.set(agent, { at: Date.now(), access })
  return access
}

function billingText(a: Access): string {
  if (a.billing === 'subscription') return a.plan ? `${a.plan} plan` : 'subscription'
  return a.billing === 'api' ? 'API key' : "can't tell"
}

async function localRoutes(home: LocalAgentId): Promise<RouteColumn[]> {
  const [config, table] = await Promise.all([readCliConfig(), cliModelTable()])
  const installed = LOCAL_AGENTS.map((a) => a.id).filter((id) => isLocalAgentUsable(id))
  const access = new Map(await Promise.all(installed.map(async (id) => [id, await accessOf(id)] as const)))
  const usable = installed.filter((id) => access.get(id)?.usable)
  // Nothing detected as signed in (or the check failed): offer the picked tool's own tiers.
  const pool = usable.length ? usable : [home]
  const candidates: Candidate[] = await Promise.all(
    pool.map(async (id) => ({ agent: id as AgentId, billing: access.get(id)?.billing ?? 'unknown', room: headroom(await usageOf(id), 0) }))
  )
  const out: (RouteColumn & { key: string })[] = []
  for (const tier of TIERS) {
    const route: Route = routeWithRoom(tier, candidates, home as AgentId, config, table)
    const agent = route.agent as LocalAgentId
    const a = access.get(agent) ?? { usable: false, billing: 'unknown' as const }
    merge(out, `${agent} ${route.model ?? ''}`, tier, () => {
      const priced = priceModel(table, route.agent, route.model)
      return {
        tiers: [],
        override: { provider: 'caspian', model: `local/${agent}`, localAgent: agent, localModel: route.model },
        toolLabel: labelOf(agent),
        modelLabel: route.model ?? 'Default model',
        billing: billingText(a),
        reason: route.reason,
        apiRates: a.billing === 'api' && priced.pricedAs ? priced.pricing : undefined
      }
    })
  }
  return out
}
