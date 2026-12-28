import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import type { CliDraft, CliTask, CliTaskAction, CliTaskAddInput, CliTaskRun, CliTasksState } from '@shared/ipc'
import type { InstalledCanvas } from '@shared/types'
import { api } from '../lib/api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DrawerShell } from './DrawerHeader'
import { errText, fmtDate } from './settingsShared'

/** Right-sidebar Tasks drawer: the `caspian` CLI's background tasks (main/cliTasks.ts) — what's
 *  scheduled, what ran and how it went, with run now / stop / pause / resume / done / delete.
 *  Filtered to the open project's tasks, the drafts', the unlinked ones, or all; new ones are
 *  added here for the open project, a draft or nothing (also from a terminal, or the project's
 *  Copilot). */

const STATUS_MARK: Record<CliTaskRun['status'], { text: string; color: string }> = {
  ok: { text: '✓', color: 'var(--success, #3fb950)' },
  failed: { text: '✗', color: 'var(--danger)' },
  timeout: { text: '⏱', color: 'var(--warning, #d29922)' },
  stopped: { text: '■', color: 'var(--warning, #d29922)' }
}

function ago(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  if (!(mins >= 1)) return 'just now'
  if (mins < 60) return `${mins}m ago`
  if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`
  return `${Math.round(mins / 1440)}d ago`
}

const folderName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p

const badge: CSSProperties = { fontSize: 10, border: '1px solid var(--border)', borderRadius: 4, padding: '0 5px', flexShrink: 0, whiteSpace: 'nowrap' }
const meta: CSSProperties = { fontSize: 11.5, color: 'var(--text-faint)', lineHeight: 1.5 }
/** The card's buttons: smaller than a drawer's usual ghost button, four to a row. */
const small: CSSProperties = { fontSize: 12, padding: '3px 8px' }

function stateBadge(t: CliTask): JSX.Element {
  if (t.running) return <span style={{ ...badge, color: 'var(--cyan-bright)', borderColor: 'var(--cyan-bright)' }}>running</span>
  if (t.status === 'paused') return <span style={{ ...badge, color: 'var(--warning, #d29922)' }}>paused</span>
  if (t.status === 'done') return <span style={badge}>done</span>
  return <span style={badge}>{t.scheduleText}</span>
}

function RunRow({ task, run }: { task: CliTask; run: CliTaskRun }): JSX.Element {
  const [log, setLog] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const mark = STATUS_MARK[run.status]
  async function toggle(): Promise<void> {
    if (!open && log === null) setLog(await api.cliTaskLog(task.id, run.id).catch((e) => errText(e, 'Could not read the output.')))
    setOpen(!open)
  }
  const what = [fmtDate(run.start), run.trigger === 'manual' ? 'by hand' : '', run.model ?? run.tool ?? '', run.files.length ? `changed ${run.files.length} file${run.files.length === 1 ? '' : 's'}` : '']
  return (
    <div style={{ borderTop: '1px solid var(--border-soft)', padding: '6px 0' }}>
      <button onClick={() => void toggle()} className="focus-ring" style={{ display: 'flex', gap: 6, width: '100%', textAlign: 'left', alignItems: 'baseline' }}>
        <span style={{ color: mark.color, flexShrink: 0 }}>{mark.text}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={meta}>{what.filter(Boolean).join(' · ')}</span>
          {(run.error || run.summary) && (
            <span style={{ display: 'block', fontSize: 12, color: run.error ? 'var(--danger)' : 'var(--text-muted)', wordBreak: 'break-word' }}>{run.error ?? run.summary}</span>
          )}
        </span>
        <span style={{ ...meta, flexShrink: 0 }}>{open ? 'hide' : 'output'}</span>
      </button>
      {open && (
        <pre style={{ margin: '6px 0 0', padding: 8, maxHeight: 280, overflow: 'auto', fontSize: 11, background: 'var(--bg-deep)', border: '1px solid var(--border)', borderRadius: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {log}
        </pre>
      )}
    </div>
  )
}

/** "Project: Shop", "Draft: api", "No project" — what a task belongs to. */
function linkLabel(t: CliTask): string {
  if (t.scratch) return 'No project'
  if (!t.link) return ''
  return `${t.link.kind === 'draft' ? 'Draft' : 'Project'}: ${t.linkName ?? (t.link.kind === 'draft' ? t.link.id.slice(0, 8) : 'in another folder')}`
}

function TaskCard({ task, busy, onAction }: { task: CliTask; busy: boolean; onAction: (a: CliTaskAction) => void }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const last = task.runs[0]
  const access = task.edits ? (task.shell ? 'edits + shell' : 'edits') : 'read-only'
  const next = task.status === 'active' && task.scheduled && task.nextRunAt ? `next ${fmtDate(task.nextRunAt)}` : ''
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, background: 'var(--bg-elevated)', opacity: task.status === 'done' ? 0.7 : 1 }}>
      <button onClick={() => setExpanded(!expanded)} className="focus-ring" style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', textAlign: 'left' }}>
        <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{task.title}</span>
        {stateBadge(task)}
      </button>
      <div style={meta} title={task.cwd}>
        {[next, access, task.model ?? task.agent ?? '', linkLabel(task) || folderName(task.cwd)].filter(Boolean).join(' · ')}
      </div>
      <div style={{ fontSize: 12, marginTop: 4, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {last ? (
          <>
            <span style={{ color: STATUS_MARK[last.status].color }}>{STATUS_MARK[last.status].text}</span> {ago(last.end)}
            {(last.error || last.summary) && ` — ${last.error ?? last.summary}`}
          </>
        ) : (
          <span style={{ color: 'var(--text-faint)' }}>Never run</span>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
        {task.running ? (
          <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('stop')}>
            {busy ? 'Stopping…' : 'Stop'}
          </button>
        ) : (
          <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('run')}>
            Run now
          </button>
        )}
        {task.scheduled && task.status === 'active' && (
          <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('pause')}>
            Pause
          </button>
        )}
        {task.status === 'paused' && (
          <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('resume')}>
            Resume
          </button>
        )}
        {task.status === 'done' ? (
          <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('reopen')}>
            Reopen
          </button>
        ) : (
          !task.scheduled && (
            <button className="btn btn-ghost" style={small} disabled={busy} onClick={() => onAction('done')}>
              Mark done
            </button>
          )
        )}
        <button className="btn btn-ghost" disabled={busy || task.running} style={{ ...small, marginLeft: 'auto', color: 'var(--danger)' }} onClick={() => onAction('remove')}>
          Delete
        </button>
      </div>
      {expanded && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 6 }}>{task.request}</div>
          <div style={{ ...meta, marginBottom: 4, wordBreak: 'break-all' }}>
            {task.scheduleText} · {task.cwd} · id {task.id}
          </div>
          {task.runs.length ? task.runs.map((r) => <RunRow key={r.id} task={task} run={r} />) : <div style={meta}>No runs yet.</div>}
        </div>
      )}
    </div>
  )
}

type Filter = 'project' | 'drafts' | 'unlinked' | 'all'

const WHEN_PRESETS = [
  { value: 'backlog', label: 'When I say (backlog)' },
  { value: 'daily 09:00', label: 'Every day at 09:00' },
  { value: 'weekdays 09:00', label: 'Weekdays at 09:00' },
  { value: 'weekly mon 09:00', label: 'Mondays at 09:00' },
  { value: 'every 2h', label: 'Every 2 hours' },
  { value: 'custom', label: 'Something else…' }
]

const field: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  background: 'var(--bg-elevated)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  fontSize: 12.5,
  fontFamily: 'inherit',
  padding: '6px 8px',
  outline: 'none'
}

/** A new task: what it does, when, and what it's for — the open project (read-only, in its
 *  folder), a draft (its folder; may change files if asked) or nothing (read-only). */
function AddTaskForm({ activeCanvas, drafts, onDone, onCancel }: { activeCanvas: InstalledCanvas | null; drafts: CliDraft[]; onDone: (said: string) => void; onCancel: () => void }): JSX.Element {
  const [request, setRequest] = useState('')
  const [preset, setPreset] = useState('daily 09:00')
  const [custom, setCustom] = useState('')
  const [target, setTarget] = useState(activeCanvas ? `canvas:${activeCanvas.manifest.id}` : 'none')
  const [edits, setEdits] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draftTarget = target.startsWith('draft:')

  async function save(): Promise<void> {
    const forWhat: CliTaskAddInput['for'] = target.startsWith('canvas:')
      ? { kind: 'canvas', canvasId: target.slice(7) }
      : draftTarget
        ? { kind: 'draft', draftId: target.slice(6) }
        : { kind: 'none' }
    setSaving(true)
    setError(null)
    try {
      onDone(await api.cliTaskAdd({ request, when: preset === 'custom' ? custom : preset, for: forWhat, edits: draftTarget && edits }))
    } catch (e) {
      setError(errText(e, 'Could not add the task.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
      <textarea
        autoFocus
        rows={3}
        style={{ ...field, resize: 'vertical' }}
        placeholder="What should it do each time? e.g. Check every link on the site and list the broken ones."
        value={request}
        onChange={(e) => setRequest(e.target.value)}
      />
      <select style={field} value={preset} onChange={(e) => setPreset(e.target.value)}>
        {WHEN_PRESETS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      {preset === 'custom' && (
        <input style={field} placeholder='e.g. "daily 18:30", "every 30m", "at fri 17:00", "cron 0 9 * * 1-5"' value={custom} onChange={(e) => setCustom(e.target.value)} />
      )}
      <select style={field} value={target} onChange={(e) => setTarget(e.target.value)}>
        {activeCanvas && <option value={`canvas:${activeCanvas.manifest.id}`}>For this project: {activeCanvas.manifest.name}</option>}
        {drafts.map((d) => (
          <option key={d.id} value={`draft:${d.id}`}>
            For the draft: {d.name}
          </option>
        ))}
        <option value="none">For nothing in particular</option>
      </select>
      {draftTarget ? (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
          <input type="checkbox" checked={edits} onChange={(e) => setEdits(e.target.checked)} />
          May change files in the draft's folder
        </label>
      ) : (
        <div style={meta}>
          {target === 'none' ? 'Runs in a folder of its own and only reports.' : "Runs in the project's folder and only reports — changes to a project go through its Copilot."}
        </div>
      )}
      {error && <div style={{ fontSize: 12, color: 'var(--danger)', whiteSpace: 'pre-wrap' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost" style={small} onClick={onCancel}>
          Cancel
        </button>
        <button className="btn btn-primary" style={small} disabled={saving || !request.trim() || (preset === 'custom' && !custom.trim())} onClick={() => void save()}>
          {saving ? 'Adding…' : 'Add task'}
        </button>
      </div>
    </div>
  )
}

export function TasksPanel({ activeCanvas, drafts, onClose }: { activeCanvas: InstalledCanvas | null; drafts: CliDraft[]; onClose?: () => void }): JSX.Element {
  const [state, setState] = useState<CliTasksState | null>(null)
  const [filter, setFilter] = useState<Filter>(activeCanvas ? 'project' : 'all')
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [removing, setRemoving] = useState<CliTask | null>(null)

  const load = useCallback(() => void api.cliTasksList().then(setState).catch((e) => setMsg(errText(e, 'Could not read the tasks.'))), [])
  useEffect(() => {
    load()
    const off = api.onCliTasksChanged(load)
    // "next run" and "x ago" go stale on their own; the heartbeat file isn't watched.
    const timer = setInterval(load, 30_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [load])

  async function act(task: CliTask, action: CliTaskAction): Promise<void> {
    if (action === 'remove' && removing?.id !== task.id) {
      setRemoving(task)
      return
    }
    setRemoving(null)
    setBusy(task.id)
    setMsg(null)
    try {
      await api.cliTaskAction(task.id, action)
      load()
    } catch (e) {
      setMsg(errText(e, 'That didn\'t work.'))
    } finally {
      setBusy(null)
    }
  }

  // The open project's own tasks (by id: canvas ids don't repeat across Workbenches).
  const inFilter = (t: CliTask): boolean =>
    filter === 'all' ||
    (filter === 'project' && t.link?.kind === 'canvas' && t.link.id === activeCanvas?.manifest.id) ||
    (filter === 'drafts' && t.link?.kind === 'draft') ||
    (filter === 'unlinked' && !t.link)
  const tasks = (state?.tasks ?? []).filter(inFilter)
  const filters: { value: Filter; label: string }[] = [
    ...(activeCanvas ? [{ value: 'project' as const, label: 'This project' }] : []),
    { value: 'drafts', label: 'Drafts' },
    { value: 'unlinked', label: 'Unlinked' },
    { value: 'all', label: 'All' }
  ]
  useEffect(() => {
    if (!activeCanvas && filter === 'project') setFilter('all')
  }, [activeCanvas, filter])
  const shown = tasks.filter((t) => showDone || t.status !== 'done')
  const doneCount = tasks.length - tasks.filter((t) => t.status !== 'done').length
  const scheduled = tasks.some((t) => t.status === 'active' && t.scheduled)
  // Overdue: no tick for 5 minutes since the last one — or since the runner went in.
  const lastSign = state?.lastTick ?? state?.runnerSince
  const stale = !lastSign || Date.now() - Date.parse(lastSign) > 5 * 60_000

  return (
    <DrawerShell icon="activity" title="Tasks" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', lineHeight: 1.5 }}>
          Requests that run in the background — on a schedule, once, or when you say. Add one here, ask the project's Copilot (&quot;check for broken
          links every morning&quot;), or use <code>caspian tasks add</code> in a terminal.
        </div>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          {filters.map((f) => (
            <button
              key={f.value}
              className="btn btn-ghost"
              onClick={() => setFilter(f.value)}
              style={{ ...small, color: filter === f.value ? 'var(--cyan-bright)' : undefined, background: filter === f.value ? 'var(--cyan-glow)' : undefined }}
            >
              {f.label}
            </button>
          ))}
          {!adding && (
            <button className="btn btn-primary" style={{ ...small, marginLeft: 'auto' }} onClick={() => setAdding(true)}>
              New task
            </button>
          )}
        </div>
        {adding && (
          <AddTaskForm
            activeCanvas={activeCanvas}
            drafts={drafts}
            onCancel={() => setAdding(false)}
            onDone={(said) => {
              setAdding(false)
              setNote(said.split('\n').filter((l) => !l.startsWith('  ')).join(' ').replace(/^✓\s*/, '') || 'Added.')
              load()
            }}
          />
        )}
        {note && <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'pre-wrap' }}>{note}</div>}
        {scheduled && stale && (
          <div style={{ fontSize: 12, color: 'var(--warning, #d29922)', lineHeight: 1.5 }}>
            The background runner {state?.lastTick ? `last ran ${ago(state.lastTick)}` : "hasn't run yet"}, so scheduled tasks are waiting. Run <code>caspian tasks status</code> in a terminal to check it.
          </div>
        )}
        {state && !shown.length && (
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
            {tasks.length ? 'Nothing left to do.' : filter === 'project' ? 'This project has no tasks yet.' : 'No tasks here yet.'}
          </div>
        )}
        {shown.map((t) => (
          <TaskCard key={t.id} task={t} busy={busy === t.id} onAction={(a) => void act(t, a)} />
        ))}
        {doneCount > 0 && (
          <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide done' : `Show done (${doneCount})`}
          </button>
        )}
        {msg && <div style={{ fontSize: 12, color: 'var(--danger)', whiteSpace: 'pre-wrap' }}>{msg}</div>}
        {removing && (
          <ConfirmDialog
            title="Delete this task?"
            body={`"${removing.title}" and its run history go for good. Projects it ran in keep their sessions.`}
            confirmLabel="Delete"
            danger
            onConfirm={() => void act(removing, 'remove')}
            onCancel={() => setRemoving(null)}
          />
        )}
      </div>
    </DrawerShell>
  )
}
