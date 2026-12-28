import { ImportModal } from '../components/ImportModal'
import { useEffect, useState } from 'react'
import type { CaspianSkill } from '@shared/ipc'
import { api } from '../lib/api'
import { DrawerShell } from './DrawerHeader'

const field = { width: '100%', boxSizing: 'border-box' as const, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', fontSize: 12, padding: '7px 9px' }
const compactButton = { width: '100%', minHeight: 28, boxSizing: 'border-box' as const, border: '1px solid var(--border)', borderRadius: 6, padding: '5px 8px', fontSize: 11, textAlign: 'left' as const }
const actionButton = { border: '1px solid var(--border)', fontSize: 11, padding: '5px 8px' }

export interface SkillDraft {
  id: string
  content: string
}

export function SkillsPanel({ onClose, initialDraft }: { onClose?: () => void; initialDraft?: SkillDraft | null }): JSX.Element {
  const [skills, setSkills] = useState<CaspianSkill[]>([])
  const [importOpen, setImportOpen] = useState(false)
  const [id, setId] = useState('')
  const [content, setContent] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    void api.skillsList().then((list) => setSkills(list)).catch(() => setStatus('Could not load skills.'))
  }, [])
  useEffect(() => {
    if (!initialDraft) return
    setId(initialDraft.id)
    setContent(initialDraft.content)
    setSelected(null)
    setStatus('Review and save this skill. It will be available in every chat and in the Caspian CLI.')
  }, [initialDraft])

  function edit(skill: CaspianSkill): void {
    setSelected(skill.id)
    setId(skill.id)
    setContent(skill.content)
    setStatus(null)
  }

  function newSkill(): void {
    setSelected(null)
    setId('')
    setContent('---\nname: new-skill\ndescription: Describe when this skill should be used.\n---\n\n# New skill\n\nWrite the reusable instructions here.\n')
    setStatus(null)
  }

  function closeEditor(): void {
    setSelected(null)
    setId('')
    setContent('')
  }

  async function save(): Promise<void> {
    setBusy(true)
    setStatus(null)
    try {
      const list = await api.skillsSave(id.trim().toLowerCase(), content)
      setSkills(list)
      const savedId = id.trim().toLowerCase()
      setId(savedId)
      setSelected(savedId)
      setStatus('Saved. This skill is available in every Caspian chat and CLI session.')
    } catch (err) { setStatus(err instanceof Error ? err.message : 'Could not save the skill.') }
    finally { setBusy(false) }
  }

  async function remove(): Promise<void> {
    if (!selected) return
    setBusy(true)
    setStatus(null)
    try {
      const list = await api.skillsDelete(selected)
      setSkills(list)
      setId('')
      setContent('')
      setSelected(null)
      setStatus('Removed.')
    } catch (err) { setStatus(err instanceof Error ? err.message : 'Could not remove the skill.') }
    finally { setBusy(false) }
  }

  const editorOpen = id !== '' || content !== ''
  const editor = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, width: '100%', boxSizing: 'border-box', border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '-4px -4px 0 0' }}>
        <button type="button" aria-label="Close editor" title="Close editor" disabled={busy} onClick={closeEditor} style={{ width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: '1px solid var(--border)', borderRadius: 5, color: 'var(--text-muted)', background: 'transparent', fontSize: 17, lineHeight: 1, cursor: busy ? 'default' : 'pointer' }}>×</button>
      </div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', fontSize: 10.5, color: 'var(--text-muted)' }}>
        Skill name
        <input value={id} disabled={busy} onChange={(event) => setId(event.target.value)} placeholder="e.g. review-accessibility" style={{ ...field, fontSize: 11 }} />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-muted)', minHeight: 0 }}>
        SKILL.md
        <textarea value={content} disabled={busy} onChange={(event) => setContent(event.target.value)} spellCheck={false} style={{ ...field, minHeight: 280, resize: 'vertical', fontFamily: 'var(--font-mono, monospace)', lineHeight: 1.5 }} />
      </label>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <button className="btn btn-primary" style={{ ...compactButton, textAlign: 'center', borderColor: 'var(--cyan-bright)' }} disabled={busy || !id.trim() || !content.trim()} onClick={() => void save()}>Save skill</button>
        {selected && <button className="btn btn-ghost" style={{ ...compactButton, color: 'var(--red, #ef6b73)', borderColor: 'var(--red, #ef6b73)', textAlign: 'center' }} disabled={busy} onClick={() => void remove()}>Remove skill</button>}
        <button className="btn btn-ghost" style={{ ...compactButton, background: 'transparent', textAlign: 'center' }} disabled={busy} onClick={closeEditor}>Close editor</button>
      </div>
      {status && <div role="status" style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>{status}</div>}
    </div>
  )

  return (
    <DrawerShell icon="docs" title="Skills" onClose={onClose}>
      {importOpen && <ImportModal onClose={() => setImportOpen(false)} onImported={() => { void api.skillsList().then(setSkills) }} />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0 }}>
        <p style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--text-muted)', margin: 0 }}>
          Skills are reusable instructions available in every project chat and Caspian CLI session. They are stored on this computer, in ~/.caspian/skills.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <strong style={{ fontSize: 12 }}>Your Skills</strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button className="btn btn-ghost" style={actionButton} disabled={busy} onClick={() => setImportOpen(true)}>Import</button>
            <button className="btn btn-ghost" style={actionButton} disabled={busy} onClick={newSkill}>New skill</button>
          </div>
        </div>
        {/* A saved skill's editor opens directly under its own name; a new or drafted skill's opens above the list. */}
        {editorOpen && selected === null && editor}
        {skills.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
            {skills.map((skill) => (
              <div key={skill.id} style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
                <button className={selected === skill.id ? 'btn btn-primary' : 'btn btn-ghost'} style={{ ...compactButton, display: 'flex', justifyContent: 'flex-start' }} disabled={busy} onClick={() => edit(skill)}>{skill.id}</button>
                {editorOpen && selected === skill.id && editor}
              </div>
            ))}
          </div>
        )}
        {!editorOpen && skills.length === 0 && (
          <div style={{ border: '1px dashed var(--border)', borderRadius: 8, padding: 14, color: 'var(--text-faint)', fontSize: 11.5, lineHeight: 1.5 }}>
            No skills yet. Start one here or save an assistant reply from any Chat panel.
          </div>
        )}
        {!editorOpen && status && <div role="status" style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5 }}>{status}</div>}
      </div>
    </DrawerShell>
  )
}
