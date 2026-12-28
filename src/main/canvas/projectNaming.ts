import { LOCAL_AGENT_MODELS, type LocalAgentId } from '../../../shared/ipc'
import { lookupPricing, type ModelTable } from './modelTable'

/** Keep generated names short even when the model ignores the requested length. */
export function cleanProjectName(raw: string): string {
  const line = raw.trim().split(/\r?\n/)[0]
    .replace(/^(?:project name|name|title)\s*:\s*/i, '')
    .replace(/^["'`\s]+|["'`\s]+$/g, '')
    .replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()
  const shortened = Array.from(line).slice(0, 20).join('')
  if (Array.from(line).length <= 20) return shortened
  const wordEnd = shortened.lastIndexOf(' ')
  return (wordEnd >= 8 ? shortened.slice(0, wordEnd) : shortened).trim()
}

/** Use a small model on the person's existing tool rather than their build-model pick. */
export function cheapestNamingModel(agent: LocalAgentId, table: ModelTable): string {
  // These tools expose family aliases rather than priced model ids.
  if (agent === 'gemini') return 'flash-lite'
  if (agent === 'devin') return 'swe'
  if (agent === 'cursor') return 'auto'
  const vendor = agent === 'claude-code' ? 'anthropic' : agent === 'codex' ? 'openai' : 'x-ai'
  return [...LOCAL_AGENT_MODELS[agent]].sort((a, b) => {
    const cost = (id: string): number => {
      const p = lookupPricing(table, 'caspian', `${vendor}/${id}`)
      return p.inputPerM * 1000 + p.outputPerM * 32
    }
    return cost(a.id) - cost(b.id)
  })[0].id
}
