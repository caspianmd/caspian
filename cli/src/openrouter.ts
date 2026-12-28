import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Your own OpenRouter key: what the built-in agent, the desktop's hosted models and image/video
 * generation run on. Shared by the desktop app and the CLI. It comes from OPENROUTER_API_KEY, or
 * from ~/.caspian/openrouter.key (readable by you only), written by `caspian settings` or the AI
 * models drawer. It is never handed to the AI coding tools Caspian runs (`withoutOpenRouterKey`).
 */

export const OPENROUTER_API = 'https://openrouter.ai/api/v1'
export const OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY'
export const OPENROUTER_LABEL = 'OpenRouter (your key)'
export const NO_KEY_MESSAGE = `Add your OpenRouter key first: in the app under AI models, with caspian settings, or in ${OPENROUTER_KEY_ENV}. Keys are made at https://openrouter.ai/keys.`

export const openrouterKeyFile = (): string => path.join(process.env.CASPIAN_HOME || path.join(os.homedir(), '.caspian'), 'openrouter.key')

/** Where the key in use comes from. The environment wins over the saved file. */
export function openrouterKeySource(): 'env' | 'file' | null {
  if (process.env[OPENROUTER_KEY_ENV]?.trim()) return 'env'
  return savedKey() ? 'file' : null
}

function savedKey(): string | null {
  try {
    return readFileSync(openrouterKeyFile(), 'utf8').trim() || null
  } catch {
    return null
  }
}

export const openrouterKey = (): string | null => process.env[OPENROUTER_KEY_ENV]?.trim() || savedKey()

/** Saves the key; null or '' clears it (the file is left, empty). */
export function saveOpenrouterKey(key: string | null): void {
  const value = (key ?? '').trim()
  if (/\s/.test(value)) throw new Error('That doesn’t look like a key: it has spaces or line breaks in it.')
  const file = openrouterKeyFile()
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, value ? `${value}\n` : '', { mode: 0o600 })
  // `mode` only applies when the file is created.
  try { chmodSync(file, 0o600) } catch { /* Windows has no such permissions. */ }
}

/** `env` without the key, for anything that runs someone else's program or a model's command. */
export function withoutOpenRouterKey(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  // Windows treats variable names case-insensitively.
  for (const name of Object.keys(out)) if (name.toUpperCase() === OPENROUTER_KEY_ENV) delete out[name]
  return out
}
