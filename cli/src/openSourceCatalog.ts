/** Open-source models — shared by the desktop app (shared/ipc.ts re-exports this) and the CLI.
 *  No Node imports: the app's renderer reads it too. */

/** An open-source model Caspian can download and run on this computer, through Ollama
 *  (ollama.com — a free app that downloads models, resumes broken downloads and uses the GPU).
 *  Sizes are what Ollama's library lists for these tags, rounded up. */
export interface OpenSourceModel {
  /** The Ollama tag: "qwen2.5-coder:7b". */
  id: string
  label: string
  vendor: string
  /** Download size, GB. */
  downloadGB: number
  /** Free disk space needed: the download plus room to unpack and update. */
  diskGB: number
  /** System memory it needs to load at all, GB. */
  minRamGB: number
  /** GPU memory to run fully on the GPU, GB. Less still works — partly on the CPU, slower. */
  gpuGB: number
  /** Context Caspian asks for (Ollama's own default is far too small for a build prompt). */
  contextTokens: number
  acceptsImages?: boolean
  /** One line on what it's good at. */
  blurb: string
}

export const OPEN_SOURCE_MODELS: readonly OpenSourceModel[] = [
  { id: 'qwen2.5-coder:7b', label: 'Qwen2.5 Coder 7B', vendor: 'Alibaba', downloadGB: 4.7, diskGB: 6, minRamGB: 8, gpuGB: 6, contextTokens: 32768, blurb: 'Small, fast coding model.' },
  { id: 'qwen2.5-coder:14b', label: 'Qwen2.5 Coder 14B', vendor: 'Alibaba', downloadGB: 9, diskGB: 11, minRamGB: 16, gpuGB: 11, contextTokens: 32768, blurb: 'Stronger coding model for a mid-range GPU.' },
  { id: 'llama3.1:8b', label: 'Llama 3.1 8B', vendor: 'Meta', downloadGB: 4.9, diskGB: 6, minRamGB: 8, gpuGB: 6, contextTokens: 32768, blurb: 'General-purpose chat and writing.' },
  { id: 'gemma3:12b', label: 'Gemma 3 12B', vendor: 'Google', downloadGB: 8.1, diskGB: 10, minRamGB: 16, gpuGB: 10, contextTokens: 32768, acceptsImages: true, blurb: 'General-purpose, understands images.' },
  { id: 'deepseek-r1:8b', label: 'DeepSeek R1 8B', vendor: 'DeepSeek', downloadGB: 5.2, diskGB: 7, minRamGB: 8, gpuGB: 7, contextTokens: 32768, blurb: 'Reasons step by step before answering.' },
  { id: 'phi4:14b', label: 'Phi-4 14B', vendor: 'Microsoft', downloadGB: 9.1, diskGB: 11, minRamGB: 16, gpuGB: 11, contextTokens: 16384, blurb: 'Compact model strong at reasoning.' },
  { id: 'gpt-oss:20b', label: 'gpt-oss 20B', vendor: 'OpenAI', downloadGB: 14, diskGB: 17, minRamGB: 16, gpuGB: 16, contextTokens: 32768, blurb: "OpenAI's open-weight model; best results of these, needs the most." }
]

/** One line of "check if I can run it". */
export interface OssCheck {
  label: string
  status: 'ok' | 'warn' | 'fail'
  detail: string
  /** Something the person can do about a failing line (install Ollama). */
  action?: { label: string; url: string }
}

export interface OssCheckResult {
  checks: OssCheck[]
  /** Nothing failed — "Setup this model" can go ahead. */
  canSetup: boolean
}

/** Where an open-source model is on this computer. */
export interface OssModelState {
  id: string
  phase: 'not-installed' | 'downloading' | 'setting-up' | 'ready' | 'interrupted' | 'error'
  /** Bytes, while downloading (Ollama's own counts across every layer). */
  completed?: number
  total?: number
  /** For 'error', and for 'interrupted' when there's something to say. */
  message?: string
}
