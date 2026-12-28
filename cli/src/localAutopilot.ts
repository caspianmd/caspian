import { AGENTS, decisionModels, detectDecisionAccess, findExecutable, type Access, type AgentId } from './agents.js'
import { getModelTable, priceModel, type ModelTable } from './estimate.js'
import { headroom, usageOf } from './usage.js'
import type { Config } from './config.js'
import type { TextRequest } from './textCall.js'

export interface LocalDecisionRoute { agent: AgentId; model: string; cost: number | null }
export interface LocalDecisionTool { agent: AgentId; usable: boolean; room: boolean; models: string[] }

/** Compare actual selectable models, ignoring the task's pinned tool and tier mappings. */
export function rankLocalDecisionModels(tools: LocalDecisionTool[], table: ModelTable, inputTokens = 4000, outputTokens = 500): LocalDecisionRoute[] {
  const routes: LocalDecisionRoute[] = []
  for (const tool of tools) {
    if (!tool.usable || !tool.room) continue
    for (const model of new Set(tool.models)) {
      if (!model || model === 'auto') continue // An unknown default cannot be advertised as cheapest.
      const priced = priceModel(table, tool.agent, model)
      routes.push({ agent: tool.agent, model, cost: priced.pricedAs ? priced.pricing.inputPerM * inputTokens + priced.pricing.outputPerM * outputTokens : null })
    }
  }
  return routes.sort((a, b) => (a.cost === null ? b.cost === null ? 0 : 1 : b.cost === null ? -1 : a.cost - b.cost) || a.agent.localeCompare(b.agent) || a.model.localeCompare(b.model))
}
export async function localDecisionRoutes(options: {
  config?: Config; table?: ModelTable; access?: (agent: AgentId) => Promise<Access>;
  installed?: (agent: AgentId) => boolean; models?: Partial<Record<AgentId, string[]>>; inputTokens?: number; outputTokens?: number
} = {}): Promise<LocalDecisionRoute[]> {
  const table = options.table || await getModelTable()
  const tools = await Promise.all(AGENTS.filter((a) => options.installed ? options.installed(a.id) : !!findExecutable(a.id)).map(async (agent) => {
    const access = await (options.access || detectDecisionAccess)(agent.id).catch(() => ({ usable: false, billing: 'unknown' as const }))
    const overrides = Object.values(options.config?.models?.[agent.id] || {}).filter((m): m is string => !!m)
    const models = options.models?.[agent.id] || (access.usable ? await decisionModels(agent.id) : [])
    return { agent: agent.id, usable: access.usable, room: headroom(usageOf(agent.id), (options.inputTokens || 4000) + (options.outputTokens || 500)).ok,
      models: [...models, ...overrides] }
  }))
  return rankLocalDecisionModels(tools, table, options.inputTokens, options.outputTokens)
}
/** Try usable tools in ascending estimated cost; failures fall through to the next tool/model. */
export async function runLocalDecision<T>(routes: LocalDecisionRoute[], request: TextRequest,
  run: (agent: AgentId, request: TextRequest) => Promise<T>): Promise<T> {
  let last: unknown
  for (const route of routes) {
    if (request.signal?.aborted) throw new Error('Stopped.')
    try { return await run(route.agent, { ...request, model: route.model }) }
    catch (err) { last = err }
  }
  throw new Error(last instanceof Error ? last.message : 'No authenticated AI tool with an available model was found. Sign in to one of your AI tools and try again.')
}
