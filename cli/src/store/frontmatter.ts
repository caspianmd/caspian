/**
 * The YAML frontmatter caspian writes on memories and handoffs — a deliberately small subset
 * (flat `key: value` lines, strings and null), so there's no YAML dependency and a hand-edited
 * file still reads. Values that could be misread are written as JSON strings, which is valid YAML.
 */

export type Frontmatter = Record<string, string | null>

const PLAIN = /^[A-Za-z0-9][\w .,/@()+-]*$/

function value(v: string | null): string {
  if (v === null) return 'null'
  // Plain only when YAML can't take it for something else (a number, a bool, "key: value"…).
  return PLAIN.test(v) && !/: /.test(v) && !/^(true|false|null|yes|no|~|[\d.+-]+)$/i.test(v) && v === v.trim() ? v : JSON.stringify(v)
}

export function stringify(meta: Frontmatter, body: string): string {
  const lines = Object.entries(meta).map(([k, v]) => `${k}: ${value(v)}`)
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`
}

/** `text` → its frontmatter and body. Text without frontmatter is all body. */
export function parse(text: string): { meta: Frontmatter; body: string } {
  const t = text.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t)
  if (!m) return { meta: {}, body: t.trim() }
  const meta: Frontmatter = {}
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(line)
    if (!kv) continue
    const raw = kv[2].trim()
    if (raw === '' || raw === 'null' || raw === '~') meta[kv[1]] = null
    else if (raw.startsWith('"')) {
      try {
        meta[kv[1]] = String(JSON.parse(raw))
      } catch {
        meta[kv[1]] = raw.slice(1, raw.endsWith('"') ? -1 : undefined)
      }
    } else if (raw.startsWith("'") && raw.endsWith("'")) meta[kv[1]] = raw.slice(1, -1).replace(/''/g, "'")
    else meta[kv[1]] = raw
  }
  return { meta, body: m[2].trim() }
}
