import { readFileSync, renameSync } from 'fs'

/**
 * Reading settings files. One that doesn't parse is renamed to `<name>.corrupt-<time>` before the
 * caller falls back to defaults, so the next save can't overwrite what was in it.
 */
export function readJsonFileSync<T>(file: string): T | null {
  let text: string
  try {
    text = readFileSync(file, 'utf-8')
  } catch {
    return null // missing, or not readable right now: nothing to set aside
  }
  text = text.replace(/^\uFEFF/, '') // Notepad's byte-order mark
  if (!text.trim()) return null
  try {
    return JSON.parse(text) as T
  } catch {
    const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    try {
      renameSync(file, aside)
      console.warn(`caspian: ${file} couldn't be read; it was kept as ${aside}`)
    } catch {
      /* gone already (another reader moved it), or locked */
    }
    return null
  }
}
