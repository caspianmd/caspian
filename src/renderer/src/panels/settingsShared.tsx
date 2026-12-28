import type { CSSProperties } from 'react'

/** Shared bits pulled out of the old Settings modal — used by the
 *  right-sidebar drawers. */

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, n | 0)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}

export function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function errText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

export const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 12.5
}
export const thStyle: CSSProperties = {
  textAlign: 'left',
  padding: '6px 8px',
  borderBottom: '1px solid var(--border-soft)',
  color: 'var(--text-faint)',
  fontWeight: 500
}
export const tdStyle: CSSProperties = {
  padding: '8px',
  borderBottom: '1px solid var(--border-soft)',
  verticalAlign: 'top'
}
