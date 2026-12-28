/** Types for `modelAccess.ts`, kept free of Node imports so the desktop app's renderer can share them. */

/** 'open-source' = models the desktop app downloads and runs on this computer (through Ollama).
 *  'caspian-image' / 'caspian-video' = OpenRouter's image and video models. */
export type ModelToolId =
  | 'claude-code'
  | 'codex'
  | 'gemini'
  | 'cursor'
  | 'devin'
  | 'grok'
  | 'caspian-pro'
  | 'caspian-image'
  | 'caspian-video'
  | 'open-source'

export type ProModelKind = 'text' | 'image' | 'video'

/** A model added from OpenRouter's catalog (the AI models drawer's search, or `caspian models
 *  add`), on top of the ones Caspian ships. */
export interface AddedProModel {
  id: string
  label: string
  kind: ProModelKind
  acceptsImages?: boolean
  /** Text: dollars per million tokens, from OpenRouter — for estimates. */
  inputPerM?: number
  outputPerM?: number
  /** Video: dollars per second, roughly; and the lengths it can make. */
  usdPerSecond?: number
  durations?: number[]
}

export interface ModelAccess {
  /** Tools turned off as a whole — none of their models are used. */
  disabledTools: ModelToolId[]
  /** Single models turned off, per tool, by the id the tool takes (`--model`). */
  disabledModels: Partial<Record<ModelToolId, string[]>>
  /** Models added from OpenRouter's catalog. */
  addedModels?: AddedProModel[]
}

/** One model from OpenRouter's catalog, as a search finds it. */
export interface OpenRouterModel extends AddedProModel {
  /** OpenRouter's one-line description, shortened. */
  description: string
  /** Text models: it can call tools, which the CLI's agent needs to change files. */
  tools?: boolean
  /** Text models: how much it reads at once, in tokens. */
  contextTokens?: number
}
