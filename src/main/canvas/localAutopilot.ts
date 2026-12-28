import { app, BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { localDecisionRoutes, runLocalDecision } from '../../../cli/src/localAutopilot.js'
import { parseModelTable, type ModelTable } from '../../../cli/src/estimate.js'
import { readConfig } from '../../../cli/src/config.js'
import { parseTriage, TRIAGE_SYSTEM_PROMPT } from '../../../cli/src/triage.js'
import type { TextRequest } from '../../../cli/src/textCall.js'
import { IPC } from '../../../shared/ipc'
import { recordTokenUsage } from '../appSettings'
import { caspianHome } from '../caspianWorkspace'
import { logEvent } from '../debugLog'
import { runLocalAgent, usableLocalAgents } from './localAgents'

/** The caspian CLI's model table (tool model aliases and prices) — cached copy, else bundled. */
export async function cliModelTable(): Promise<ModelTable> {
  const candidates = [path.join(caspianHome(), 'model-table.json'), path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'cli', 'model-table.json')]
  for (const file of candidates) {
    try { const parsed = parseModelTable(JSON.parse(await fs.readFile(file, 'utf8'))); if (parsed) return parsed } catch { /* Try bundled offline pricing. */ }
  }
  throw new Error('The local model pricing table is missing. Reinstall Caspian to restore it.')
}
/** Decisions/refinement always use the shared cheapest-tool policy, never the build-model pick. */
export async function runCheapestLocalModel(prompt: string, opts: { system: string; maxTokens: number; signal?: AbortSignal }): Promise<string> {
  const [catalog, config, pricing] = await Promise.all([usableLocalAgents(), readConfig(), cliModelTable()])
  const models = Object.fromEntries(catalog.filter((t) => t.installed).map((t) => [t.id, t.models?.map((m) => m.id) || []]))
  const routes = await localDecisionRoutes({ config, table: pricing, models, inputTokens: Math.ceil((prompt.length + opts.system.length) / 4), outputTokens: opts.maxTokens })
  const request: TextRequest = { ...opts, prompt, timeoutMs: 120000 }
  return runLocalDecision(routes, request, async (agent, req) => {
    logEvent('AUTOPILOT', `${agent}/${req.model}`)
    const reply = await runLocalAgent(agent, { system: req.system, prompt: req.prompt, model: req.model,
      maxTokens: req.maxTokens, isCancelled: () => !!req.signal?.aborted, cancelledMessage: 'Copilot stopped.' })
    if (reply.truncated) throw new Error('The local decision was truncated.')
    if (reply.usage) {
      const label = `local/${agent}`
      const usage = await recordTokenUsage(label, reply.usage).catch(() => null)
      if (usage) for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.onTokenUsageChanged, usage)
    }
    return reply.text
  })
}
export async function localTriage(background: string, message: string, signal?: AbortSignal) {
  const raw = await runCheapestLocalModel(`${background}\n\nThe request:\n${message}`, { system: TRIAGE_SYSTEM_PROMPT, maxTokens: 500, signal })
  return parseTriage(raw)
}
