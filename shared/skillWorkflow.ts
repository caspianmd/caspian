/** A repeatable procedure identified by Chat, rather than an arbitrary answer to save. */
export interface SkillWorkflow {
  name: string
  description: string
  steps: string[]
}

export function validateSkillWorkflow(value: unknown): SkillWorkflow | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const candidate = value as Record<string, unknown>
  const text = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.trim().length >= min && v.length <= max
  if (!text(candidate.name, 3, 80) || !text(candidate.description, 20, 400)) return undefined
  if (!Array.isArray(candidate.steps) || candidate.steps.length < 2 || candidate.steps.length > 12) return undefined
  if (!candidate.steps.every((step) => text(step, 10, 2000))) return undefined
  const steps = candidate.steps.map((step: string) => step.trim())
  if (new Set(steps.map((step) => step.toLowerCase())).size !== steps.length) return undefined
  return { name: candidate.name.trim(), description: candidate.description.trim(), steps }
}

/** Optional structured metadata; malformed or absent suggestions never expose the action. */
export function parseSkillWorkflow(text: string): SkillWorkflow | undefined {
  const section = text.split(/^===WORKFLOW===[ \t]*$/mi)[1]?.split(/^===[A-Z_]+===[ \t]*$/mi)[0]
  if (!section) return undefined
  try {
    const json = section.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    return validateSkillWorkflow(JSON.parse(json))
  } catch {
    return undefined
  }
}

/** Saving opens a reviewable draft containing the reusable steps, not the entire reply. */
export function skillDraftFromWorkflow(value: unknown): { id: string; content: string } | null {
  const workflow = validateSkillWorkflow(value)
  if (!workflow) return null
  const title = workflow.name.replace(/\s+/g, ' ')
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '') || 'new-skill'
  return {
    id,
    content: `---\nname: ${id}\ndescription: ${JSON.stringify(workflow.description)}\n---\n\n# ${title}\n\n${workflow.steps.map((step, index) => `${index + 1}. ${step}`).join('\n\n')}\n`
  }
}
