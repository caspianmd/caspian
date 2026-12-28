import { execFile, spawn } from 'child_process'
import { existsSync, promises as fs, readFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { OPEN_SOURCE_MODELS, type OpenSourceModel, type OssCheck, type OssCheckResult } from './openSourceCatalog.js'
import { modelEnabled, readModelAccess, writeModelAccess } from './modelAccess.js'

/**
 * Open-source models, downloaded and run on this computer through Ollama (ollama.com): a free
 * app that fetches models from its library, keeps a broken download's finished part so the
 * next pull resumes it, runs each model on the GPU where it can, and serves them on localhost.
 * Caspian doesn't bundle it — "check if I can run it" offers to install it — and starts its
 * server when one isn't running.
 *
 * Shared by the desktop app (its AI models drawer and chat — main/canvas/openSource.ts) and the
 * CLI (`caspian models`, the built-in agent). Both see the same downloads, the same on/off
 * switches (modelAccess.ts) and the same note of downloads that were cut off
 * (`~/.caspian/open-source.json`).
 */

const OLLAMA_URL = (process.env.OLLAMA_HOST && /^https?:\/\//.test(process.env.OLLAMA_HOST) ? process.env.OLLAMA_HOST : 'http://127.0.0.1:11434').replace(/\/$/, '')
export const OLLAMA_INSTALL_URL = 'https://ollama.com/download'
const IS_WIN = process.platform === 'win32'
const GB = 1024 ** 3
const home = (): string => process.env.CASPIAN_HOME ?? path.join(os.homedir(), '.caspian')

export const ollamaModel = (id: string): OpenSourceModel | undefined => OPEN_SOURCE_MODELS.find((m) => m.id === id)

// ---- Finding and starting Ollama --------------------------------------------------------------

export function findOllama(): string | null {
  const names = IS_WIN ? ['ollama.exe'] : ['ollama']
  const dirs = (process.env.PATH ?? '').split(path.delimiter)
  if (IS_WIN) dirs.push(path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Ollama'))
  else dirs.push('/usr/local/bin', '/usr/bin', '/opt/homebrew/bin', '/Applications/Ollama.app/Contents/Resources')
  for (const dir of dirs) {
    if (!dir) continue
    for (const name of names) {
      const file = path.join(dir, name)
      if (existsSync(file)) return file
    }
  }
  return null
}

export async function ollamaUp(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/version`, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

/** Ollama's server, started in the background if it isn't running. */
export async function ensureOllama(): Promise<void> {
  if (await ollamaUp()) return
  const exe = findOllama()
  if (!exe) throw new Error(`Caspian runs open-source models with Ollama, which isn't installed. Get it free from ${OLLAMA_INSTALL_URL}, then try again.`)
  const child = spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => undefined)
  child.unref()
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500))
    if (await ollamaUp()) return
  }
  throw new Error('Ollama is installed but its server didn’t start. Open the Ollama app, then try again.')
}

/** Where Ollama keeps models: `OLLAMA_MODELS`, else ~/.ollama/models. */
function modelsDir(): string {
  return process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models')
}

/** Installed = Ollama has its manifest. Read from disk, so it works without Ollama running. */
export function isDownloaded(id: string): boolean {
  const [name, tag = 'latest'] = id.split(':')
  return existsSync(path.join(modelsDir(), 'manifests', 'registry.ollama.ai', 'library', name, tag))
}

/** Downloaded, setup finished, and not turned off in the AI models drawer — what may run a call. */
export function isOpenSourceUsable(id: string): boolean {
  return !!ollamaModel(id) && isDownloaded(id) && !pendingSync().includes(id) && modelEnabled('open-source', id)
}

// ---- "Check if I can run it" ------------------------------------------------------------------

async function freeBytes(dir: string): Promise<number | null> {
  // The models folder may not exist yet: measure the nearest folder that does.
  let at = dir
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at)
  try {
    const s = await fs.statfs(at)
    return s.bavail * s.bsize
  } catch {
    return null
  }
}

function nvidiaGpus(): Promise<{ name: string; gb: number }[]> {
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true }, (err, out) => {
      if (err) return resolve([])
      resolve(
        out
          .split(/\r?\n/)
          .map((l) => l.split(',').map((p) => p.trim()))
          .filter((p) => p.length === 2 && Number(p[1]) > 0)
          .map(([name, mib]) => ({ name, gb: Number(mib) / 1024 }))
      )
    })
  })
}

const fmtGB = (n: number): string => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} GB`

export async function checkOpenSource(id: string): Promise<OssCheckResult> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`Unknown model "${id}".`)
  const checks: OssCheck[] = []

  const free = await freeBytes(modelsDir())
  if (free === null) checks.push({ label: 'Disk space', status: 'warn', detail: `Couldn’t measure free space. It needs about ${fmtGB(m.diskGB)}.` })
  else
    checks.push(
      free >= m.diskGB * GB
        ? { label: 'Disk space', status: 'ok', detail: `${fmtGB(free / GB)} free — it needs about ${fmtGB(m.diskGB)} (a ${fmtGB(m.downloadGB)} download).` }
        : { label: 'Disk space', status: 'fail', detail: `Only ${fmtGB(free / GB)} free — it needs about ${fmtGB(m.diskGB)}. Free up space, then check again.` }
    )

  const ram = os.totalmem() / GB
  checks.push(
    ram >= m.minRamGB
      ? { label: 'Memory', status: 'ok', detail: `${fmtGB(ram)} — it needs ${fmtGB(m.minRamGB)}.` }
      : { label: 'Memory', status: 'fail', detail: `${fmtGB(ram)} — it needs at least ${fmtGB(m.minRamGB)} to load. Try a smaller model.` }
  )

  if (process.platform === 'darwin' && process.arch === 'arm64') {
    checks.push({ label: 'GPU', status: 'ok', detail: 'Apple Silicon — runs on the GPU, sharing system memory.' })
  } else {
    const best = (await nvidiaGpus()).sort((a, b) => b.gb - a.gb)[0]
    if (!best)
      checks.push({ label: 'GPU', status: 'warn', detail: 'No NVIDIA GPU found. Ollama may still use an AMD GPU; otherwise it runs on the CPU, which works but is much slower.' })
    else if (best.gb >= m.gpuGB) checks.push({ label: 'GPU', status: 'ok', detail: `${best.name}, ${fmtGB(best.gb)} — enough to run it fully on the GPU.` })
    else checks.push({ label: 'GPU', status: 'warn', detail: `${best.name}, ${fmtGB(best.gb)} — it wants ${fmtGB(m.gpuGB)}, so part of it runs on the CPU. Works, but slower.` })
  }

  if (await ollamaUp()) checks.push({ label: 'Ollama', status: 'ok', detail: 'Installed and running — it downloads and runs the model.' })
  else if (findOllama()) checks.push({ label: 'Ollama', status: 'ok', detail: 'Installed — Caspian starts it when needed.' })
  else
    checks.push({
      label: 'Ollama',
      status: 'fail',
      detail: 'Caspian runs open-source models with Ollama, a free app. Install it, then check again.',
      action: { label: 'Install Ollama', url: OLLAMA_INSTALL_URL }
    })

  return { checks, canSetup: !checks.some((c) => c.status === 'fail') }
}

// ---- Downloads cut off (shared note) ----------------------------------------------------------

const pendingFile = (): string => path.join(home(), 'open-source.json')

function pendingSync(): string[] {
  try {
    const raw = JSON.parse(readFileSync(pendingFile(), 'utf-8')) as { pending?: unknown }
    return Array.isArray(raw.pending) ? raw.pending.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}

/** Models whose download or setup started and hasn't finished — cut off if nothing is running it. */
export async function readPending(): Promise<string[]> {
  return pendingSync()
}

async function setPending(id: string, on: boolean): Promise<void> {
  const list = new Set(pendingSync())
  if (on) list.add(id)
  else list.delete(id)
  await fs.mkdir(path.dirname(pendingFile()), { recursive: true })
  await fs.writeFile(pendingFile(), JSON.stringify({ pending: [...list] }, null, 2), 'utf-8')
}

// ---- Download, setup, delete ------------------------------------------------------------------

/** Reads Ollama's newline-delimited JSON stream. */
async function* jsonLines(res: Response): AsyncGenerator<Record<string, unknown>> {
  if (!res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) yield JSON.parse(line) as Record<string, unknown>
    }
  }
  if (buf.trim()) yield JSON.parse(buf) as Record<string, unknown>
}

/** Ollama's runner can crash loading a model on the graphics card (a Windows "stack-based buffer"
 *  message, "CUDA error") — often only the first time. Say what that means and what to do. */
export function friendlyOllamaError(message: string): string {
  if (!/llama-server process (has terminated|no longer running)|CUDA error|exit status 0x/i.test(message)) return message
  return `Ollama's runner crashed while loading the model (${message.slice(0, 120).replace(/\s+/g, ' ')}…). It often works on a second try. If it keeps happening, update your graphics driver, restart Ollama, or try a smaller model.`
}

async function ollamaError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null
  return friendlyOllamaError(body?.error || `Ollama answered ${res.status}.`)
}

export type PullProgress = { phase: 'downloading'; completed: number; total: number } | { phase: 'setting-up' }

/** Downloads (or resumes downloading) `id`, then sets it up: loads it once with the context
 *  Caspian asks for, which catches a model this computer can't actually run now rather than in
 *  the middle of a request. Ready = switched on in the AI models drawer. Throws on failure;
 *  `signal` pauses (what's downloaded is kept). */
export async function pullOpenSource(id: string, onProgress: (p: PullProgress) => void, signal?: AbortSignal): Promise<void> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`Unknown model "${id}".`)
  await setPending(id, true)
  await ensureOllama()
  // Ollama keeps each layer's finished part, so pulling again carries on where it stopped.
  const res = await fetch(`${OLLAMA_URL}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: m.id, stream: true }),
    signal
  })
  if (!res.ok) throw new Error(await ollamaError(res))
  const layers = new Map<string, { total: number; completed: number }>()
  let done = false
  for await (const line of jsonLines(res)) {
    if (typeof line.error === 'string') throw new Error(line.error)
    if (typeof line.digest === 'string' && typeof line.total === 'number') {
      layers.set(line.digest, { total: line.total, completed: typeof line.completed === 'number' ? line.completed : 0 })
      let total = 0
      let completed = 0
      for (const l of layers.values()) {
        total += l.total
        completed += l.completed
      }
      onProgress({ phase: 'downloading', completed, total: Math.max(total, completed) })
    }
    if (line.status === 'success') done = true
  }
  if (!done) throw new Error('The download ended early.')

  onProgress({ phase: 'setting-up' })
  const warm = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: m.id, prompt: 'Hi', stream: false, options: { num_predict: 1, num_ctx: m.contextTokens } }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) : AbortSignal.timeout(10 * 60_000)
  })
  if (!warm.ok) throw new Error(`Downloaded, but it wouldn’t start: ${await ollamaError(warm)}`)

  await setPending(id, false)
  const access = readModelAccess()
  writeModelAccess({
    disabledTools: access.disabledTools.filter((t) => t !== 'open-source'),
    disabledModels: { ...access.disabledModels, 'open-source': (access.disabledModels['open-source'] ?? []).filter((x) => x !== id) }
  })
}

/** A cut-off download's error, worded for the person: a dropped connection isn't their fault. */
export function pullErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return /fetch failed|ECONNRESET|network|socket|terminated/i.test(message) ? 'The connection dropped. What’s downloaded is kept.' : message
}

/** Removes the model from this computer and turns it off in the AI models drawer. */
export async function deleteOpenSource(id: string): Promise<void> {
  const m = ollamaModel(id)
  if (!m) throw new Error(`Unknown model "${id}".`)
  if (isDownloaded(id)) {
    await ensureOllama()
    const res = await fetch(`${OLLAMA_URL}/api/delete`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: id, name: id })
    })
    if (!res.ok && res.status !== 404) throw new Error(await ollamaError(res))
  }
  await setPending(id, false)
  const access = readModelAccess()
  writeModelAccess({
    ...access,
    disabledModels: { ...access.disabledModels, 'open-source': [...new Set([...(access.disabledModels['open-source'] ?? []), id])] }
  })
}

// ---- Calls ------------------------------------------------------------------------------------

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  images?: string[]
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[]
}

export interface OllamaTool {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface OllamaReply {
  text: string
  toolCalls: { name: string; arguments: Record<string, unknown> }[]
  truncated: boolean
  usage?: { promptTokens: number; completionTokens: number }
}

/** One model turn. Streams text through `onDelta`; tool calls come back whole. */
export async function ollamaChat(
  id: string,
  messages: OllamaMessage[],
  opts: { tools?: OllamaTool[]; maxTokens: number; onDelta?: (delta: string) => void; signal?: AbortSignal }
): Promise<OllamaReply> {
  const m = ollamaModel(id)
  if (!m || !isDownloaded(id)) throw new Error(`${m?.label ?? id} isn’t on this computer. Set it up first (caspian models setup ${id}, or AI models in the Caspian app).`)
  await ensureOllama()
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: id,
      stream: true,
      messages: m.acceptsImages ? messages : messages.map(({ images: _images, ...rest }) => rest),
      ...(opts.tools?.length ? { tools: opts.tools } : {}),
      options: { num_ctx: m.contextTokens, num_predict: opts.maxTokens }
    }),
    signal: opts.signal
  })
  if (!res.ok) throw new Error(`${m.label}: ${await ollamaError(res)}`)
  let text = ''
  let truncated = false
  let usage: OllamaReply['usage']
  const toolCalls: OllamaReply['toolCalls'] = []
  for await (const line of jsonLines(res)) {
    if (typeof line.error === 'string') throw new Error(`${m.label}: ${friendlyOllamaError(line.error)}`)
    const msg = line.message as { content?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] } | undefined
    if (msg?.content) {
      text += msg.content
      opts.onDelta?.(msg.content)
    }
    for (const call of msg?.tool_calls ?? []) {
      if (!call.function?.name) continue
      const args = typeof call.function.arguments === 'string' ? safeJson(call.function.arguments) : (call.function.arguments as Record<string, unknown>) ?? {}
      toolCalls.push({ name: call.function.name, arguments: args })
    }
    if (line.done) {
      truncated = line.done_reason === 'length'
      if (typeof line.prompt_eval_count === 'number' || typeof line.eval_count === 'number')
        usage = { promptTokens: Number(line.prompt_eval_count ?? 0), completionTokens: Number(line.eval_count ?? 0) }
    }
  }
  // Reasoning models write their thinking inline; only the answer is the reply.
  return { text: text.replace(/<think>[\s\S]*?<\/think>\s*/g, ''), toolCalls, truncated, usage }
}

/** Small models often write a tool call as plain text — `{"name": "search", "arguments": {…}}`, in a
 *  code fence, or inside <tool_call> tags — instead of using Ollama's tool field. Those are real
 *  calls: returns them (only for tools that exist) and the text with them removed. */
export function extractTextToolCalls(text: string, toolNames: readonly string[]): { calls: OllamaReply['toolCalls']; rest: string } {
  const calls: OllamaReply['toolCalls'] = []
  const take = (raw: string): boolean => {
    let v: unknown
    try {
      v = JSON.parse(raw)
    } catch {
      return false
    }
    const list = Array.isArray(v) ? v : [v]
    const found: OllamaReply['toolCalls'] = []
    for (const item of list) {
      const o = item as { name?: unknown; arguments?: unknown; parameters?: unknown; function?: { name?: unknown; arguments?: unknown } } | null
      const name = typeof o?.name === 'string' ? o.name : typeof o?.function?.name === 'string' ? o.function.name : ''
      if (!name || !toolNames.includes(name)) return false
      const raw = o?.arguments ?? o?.parameters ?? o?.function?.arguments ?? {}
      const args = typeof raw === 'string' ? safeJson(raw) : (raw as Record<string, unknown>)
      found.push({ name, arguments: args && typeof args === 'object' ? args : {} })
    }
    calls.push(...found)
    return found.length > 0
  }
  let rest = text
  // <tool_call>…</tool_call> blocks (Qwen's own format)
  rest = rest.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g, (m, body: string) => (take(body) ? '' : m))
  // A whole reply that is one JSON call (maybe fenced)
  if (!calls.length) {
    const t = rest.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    if ((t.startsWith('{') || t.startsWith('[')) && take(t)) rest = ''
  }
  return { calls, rest: rest.trim() }
}

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** One prompt in, one reply out — the desktop app's text calls. */
export async function runOpenSource(
  id: string,
  req: { system: string; prompt: string; images?: { mediaType: string; data: string }[]; maxTokens: number; onDelta?: (delta: string) => void; signal?: AbortSignal }
): Promise<{ text: string; truncated: boolean; usage?: { promptTokens: number; completionTokens: number } }> {
  const reply = await ollamaChat(
    id,
    [
      { role: 'system', content: req.system },
      { role: 'user', content: req.prompt, ...(req.images?.length ? { images: req.images.map((i) => i.data) } : {}) }
    ],
    { maxTokens: req.maxTokens, onDelta: req.onDelta, signal: req.signal }
  )
  if (!reply.text.trim()) throw new Error(`${ollamaModel(id)?.label ?? id} returned an empty response. Try different wording.`)
  return reply
}
