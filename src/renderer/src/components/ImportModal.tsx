import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { ImportArchiveEntry, ImportPreview, LocalAgentStatus } from '@shared/ipc'
import type { InstalledCanvas } from '@shared/types'
import { api } from '../lib/api'
import { Icon } from './icons'

const NEW_PROJECT = '__new__'

export function ImportModal({ canvasId = null, onClose, onImported }: {
  canvasId?: string | null; onClose: () => void; onImported?: () => void
}): JSX.Element {
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [archive, setArchive] = useState<ImportArchiveEntry[]>([])
  const [reading, setReading] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [installedTools, setInstalledTools] = useState<LocalAgentStatus[]>([])
  const [checkingTools, setCheckingTools] = useState(true)
  const [projects, setProjects] = useState<InstalledCanvas[]>([])
  const [done, setDone] = useState<Record<string, string>>({})
  const [picking, setPicking] = useState<string | null>(null)
  const [pickTarget, setPickTarget] = useState('')
  const [query, setQuery] = useState('')
  const dialog = useRef<HTMLDivElement>(null)
  const loadProjects = (): void => { void api.canvasInstanceList().then(setProjects).catch(() => setProjects([])) }
  useEffect(() => { loadProjects() }, [])
  const refresh = (): void => {
    if (canvasId) void api.importList(canvasId).then(setArchive).catch((e: unknown) => setStatus(e instanceof Error ? e.message : 'Could not load imports.'))
  }
  useEffect(() => { refresh() }, [canvasId])
  useEffect(() => {
    let cancelled = false
    setCheckingTools(true)
    void api.aiDetectLocalAgents().then((agents) => {
      if (!cancelled) setInstalledTools(agents.filter((agent) => agent.installed))
    }).catch(() => {
      if (!cancelled) setInstalledTools([])
    }).finally(() => {
      if (!cancelled) setCheckingTools(false)
    })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => before?.focus()
  }, [])

  async function prepare(kind: 'file' | 'folder', source?: LocalAgentStatus['id']): Promise<void> {
    setBusy(true); setStatus(''); setReading(''); setDone({}); setPicking(null); setQuery('')
    try {
      const next = await api.importPrepare(kind, source)
      if (next) {
        setPreview(next)
        // Skills are ticked by default; conversations and documents are sent to a project one by one.
        setSelected(new Set(next.items.filter((i) => i.kind === 'skill').map((i) => i.id)))
      }
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Could not read this export.') }
    finally { setBusy(false) }
  }
  async function commitSkills(): Promise<void> {
    if (!preview) return
    setBusy(true); setStatus('')
    try {
      const result = await api.importCommit(null, preview.token, [...selected])
      setStatus(`Imported ${result.skills} skills. Skipped ${result.skipped} duplicates.`)
      setDone((cur) => { const next = { ...cur }; for (const id of selected) next[id] = 'Imported'; return next })
      setSelected(new Set()); onImported?.()
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Import failed. You can safely retry it.') }
    finally { setBusy(false) }
  }
  /** Sends one conversation to an existing project, or to a new project named after it. */
  async function sendItem(item: ImportPreview['items'][number], target: string): Promise<void> {
    if (!preview) return
    setBusy(true); setStatus('')
    try {
      let canvasId = target
      let label = ''
      if (target === NEW_PROJECT) {
        const created = await api.canvasProjectCreateBlank()
        const renamed = await api.canvasInstanceRename(created.manifest.id, item.title.trim().slice(0, 80) || 'Imported chat').catch(() => null)
        const project = renamed ?? created
        canvasId = project.manifest.id
        label = `New project "${project.manifest.name}"`
        loadProjects()
      }
      const projectName = projects.find((p) => p.manifest.id === target)?.manifest.name ?? 'project'
      const result = await api.importCommit(canvasId, preview.token, [item.id])
      if (target !== NEW_PROJECT) label = result.skipped && !result.added && !result.updated ? `Already in "${projectName}"` : `Added to "${projectName}"`
      setDone((cur) => ({ ...cur, [item.id]: label }))
      setPicking(null); refresh(); onImported?.()
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Import failed. You can safely retry it.') }
    finally { setBusy(false) }
  }
  const toolButton: CSSProperties = { border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--bg-elevated)', padding: '7px 11px' }
  const small: CSSProperties = { border: '1px solid var(--border)', fontSize: 11, padding: '4px 8px' }
  const needle = query.trim().toLowerCase()
  const shown = preview ? preview.items.filter((i) => !needle || i.title.toLowerCase().includes(needle)) : []
  const skillItems = shown.filter((i) => i.kind === 'skill')
  const chatItems = shown.filter((i) => i.kind !== 'skill')
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 280, background: 'rgba(6,10,13,.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', WebkitAppRegion: 'no-drag' } as CSSProperties}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="import-title" tabIndex={-1}
        style={{ width: 720, maxWidth: '92vw', maxHeight: '88vh', overflow: 'auto', padding: 22, borderRadius: 'var(--radius-lg)', border: '1px solid var(--border)', background: 'var(--bg-surface)', boxShadow: 'var(--shadow-md)' }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose() }
          if (e.key === 'Tab') {
            const nodes = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]') || [])
            const first = nodes[0], last = nodes[nodes.length - 1]
            if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus() }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus() }
          }
        }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 id="import-title" style={{ flex: 1, fontSize: 16, margin: 0 }}>Import chats, skills & context</h2>
          <button className="btn btn-ghost" aria-label="Close" title="Close" disabled={busy} onClick={onClose}
            style={{ width: 30, height: 30, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="close" size={15} />
          </button>
        </div>
        <p style={{ color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.5 }}>
          Choose a chat export (a .zip straight from Claude, ChatGPT and others, or a .json / .jsonl / .md file), then send each conversation to a new or an existing project.
        </p>
        <div style={{ marginTop: 12 }}>
          <strong style={{ fontSize: 12 }}>Import from</strong>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <button className="btn btn-primary" title="Choose a .zip export, or a chat / skill file" disabled={busy} onClick={() => void prepare('file')} style={{ padding: '7px 11px' }}>Choose zip or file…</button>
            <button className="btn btn-ghost" title="Choose a folder of exports or skills" disabled={busy} onClick={() => void prepare('folder')} style={toolButton}>Choose folder…</button>
            {installedTools.map((tool) => <button key={tool.id} className="btn btn-ghost" title={`Choose ${tool.label} transcript folder`} disabled={busy} onClick={() => void prepare('folder', tool.id)} style={toolButton}>
              {tool.label} folder
            </button>)}
          </div>
          {checkingTools && <p style={{ fontSize: 12, color: 'var(--text-faint)' }}>Checking this computer for AI tools…</p>}
        </div>
        {busy && <p role="status">Working…</p>}
        {status && <p role="status" style={{ fontSize: 13 }}>{status}</p>}
        {preview && <div style={{ marginTop: 12 }}>
          {preview.warnings.map((w, i) => <p key={i} style={{ color: '#e8c547', fontSize: 11 }}>{w}</p>)}
          {preview.items.length > 8 && <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by title" aria-label="Filter by title"
            style={{ width: '100%', boxSizing: 'border-box', marginBottom: 8, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '7px 9px' }} />}
          {!!chatItems.length && <strong style={{ fontSize: 12 }}>Conversations & documents ({chatItems.length})</strong>}
          <div style={{ maxHeight: 340, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
            {chatItems.map((item, index) => <div key={`${item.id}-${index}`} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ flex: 1, minWidth: 180, fontSize: 13 }}>{item.title} <span style={{ color: 'var(--text-muted)' }}>— {item.provider}{item.kind === 'history' ? ` · ${item.count} messages` : ' · document'}</span></span>
                {done[item.id]
                  ? <span style={{ fontSize: 11.5, color: 'var(--cyan-bright)' }}>✓ {done[item.id]}</span>
                  : <>
                    <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => void sendItem(item, NEW_PROJECT)}>Import as a project</button>
                    <button className="btn btn-ghost" style={small} disabled={busy || !projects.length} title={projects.length ? undefined : 'No projects yet'}
                      onClick={() => { setPicking(picking === item.id ? null : item.id); setPickTarget(projects[0]?.manifest.id ?? '') }}>Add to existing project</button>
                  </>}
              </div>
              {picking === item.id && !done[item.id] && <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <select value={pickTarget} onChange={(e) => setPickTarget(e.target.value)} aria-label="Project"
                  style={{ flex: 1, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '6px 8px' }}>
                  {projects.map((p) => <option key={p.manifest.id} value={p.manifest.id}>{p.manifest.name}</option>)}
                </select>
                <button className="btn btn-primary" style={{ fontSize: 11, padding: '5px 10px' }} disabled={busy || !pickTarget} onClick={() => void sendItem(item, pickTarget)}>Add</button>
                <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => setPicking(null)}>Cancel</button>
              </div>}
              <details style={{ fontSize: 11, marginTop: 5 }}><summary>Preview</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.excerpt}</pre></details>
            </div>)}
          </div>
          {!!skillItems.length && <div style={{ marginTop: 14 }}>
            <strong style={{ fontSize: 12 }}>Skills ({skillItems.length})</strong>
            <div style={{ display: 'flex', gap: 8, margin: '6px 0' }}>
              <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => setSelected(new Set(skillItems.filter((i) => !done[i.id]).map((i) => i.id)))}>Select all</button>
              <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => setSelected(new Set())}>Clear selection</button>
            </div>
            <div style={{ maxHeight: 220, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
              {skillItems.map((item, index) => <div key={`${item.id}-${index}`} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
                <label style={{ display: 'flex', gap: 8, fontSize: 13 }}>
                  <input type="checkbox" disabled={busy || !!done[item.id]} checked={selected.has(item.id)} onChange={(e) => setSelected((cur) => { const next = new Set(cur); if (e.target.checked) next.add(item.id); else next.delete(item.id); return next })} />
                  <span>{item.title} <span style={{ color: 'var(--text-muted)' }}>— {item.provider}</span> {done[item.id] && <span style={{ color: 'var(--cyan-bright)' }}>✓ {done[item.id]}</span>}</span>
                </label>
                <details style={{ fontSize: 11, marginTop: 5 }}><summary>Preview</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.excerpt}</pre></details>
              </div>)}
            </div>
            <button className="btn btn-primary" style={{ marginTop: 10 }} disabled={busy || !selected.size} onClick={() => void commitSkills()}>Import selected skills ({selected.size})</button>
          </div>}
          {!preview.items.length && <p>No supported content found in this selection.</p>}
        </div>}
        {!!archive.length && <div style={{ marginTop: 18 }}>
          <strong style={{ fontSize: 13 }}>Imported into this project</strong>
          {archive.map((item) => <button key={item.id} className="btn btn-ghost" disabled={busy} style={{ display: 'block', width: '100%', textAlign: 'left', fontSize: 13 }} onClick={() => {
            setBusy(true)
            void api.importRead(canvasId!, item.id).then(setReading).catch((e: unknown) => setStatus(e instanceof Error ? e.message : 'Could not read import.')).finally(() => setBusy(false))
          }}>{item.title} · {item.provider} · {item.count} {item.kind === 'history' ? 'messages' : 'document'}</button>)}
        </div>}
        {reading && <pre style={{ maxHeight: 320, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 13, border: '1px solid var(--border)', padding: 10 }}>{reading}</pre>}
      </div>
    </div>
  )
}
