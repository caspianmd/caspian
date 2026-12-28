export type ImportKind = 'history' | 'context' | 'skill'
export interface ImportedMessage { role: 'user' | 'assistant'; text: string; at?: string }
export interface ImportItem {
  id: string
  kind: ImportKind
  title: string
  provider: string
  source: string
  messages?: ImportedMessage[]
  content?: string
  skillName?: string
  resources?: { name: string; data: string }[]
}
export interface ImportPreview { token: string; items: { id: string; kind: ImportKind; title: string; provider: string; count: number; excerpt: string }[]; warnings: string[] }
export interface ImportResult { added: number; updated: number; skipped: number; skills: number; warnings: string[] }
export interface ImportArchiveEntry { id: string; kind: ImportKind; title: string; provider: string; count: number }
