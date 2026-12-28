import { useCallback, useEffect, useState } from 'react'
import type { InstalledCanvas, PublicUser } from '@shared/types'
import type { DatabaseInfo, SpaceOverview } from '@shared/ipc'
import { DrawerHeader } from '../panels/DrawerHeader'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { api } from '../lib/api'
import { ipcErrorMessage } from '../lib/reportError'

interface DatabasePanelProps {
  activeCanvas: InstalledCanvas | null
  onOpenSettings: () => void
  onClose?: () => void
}

const muted: React.CSSProperties = { fontSize: 12, lineHeight: 1.55, color: 'var(--text-muted)' }

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function ago(iso: string | null, now: number): string {
  if (!iso) return 'not yet'
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h ago` : formatDate(iso)
}

/** The active project's accounts and spaces (User registration on): its database.json and
 *  spaces.json. */
export function DatabasePanel({ activeCanvas, onOpenSettings, onClose }: DatabasePanelProps): JSX.Element {
  const canvasId = activeCanvas?.manifest.id ?? null
  const [info, setInfo] = useState<DatabaseInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<PublicUser | null>(null)

  const load = useCallback(async () => {
    if (!canvasId) {
      setInfo(null)
      return
    }
    try {
      setInfo(await api.canvasDatabaseGet(canvasId))
      setError(null)
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not load this project’s users.'))
    }
  }, [canvasId])

  useEffect(() => {
    setInfo(null)
    void load()
  }, [load, canvasId])

  // Someone signed in / registered / signed out inside the project: refresh the list.
  useEffect(() => {
    return api.onCanvasAuthChanged((e) => {
      if (e.canvasId === canvasId) void load()
    })
  }, [canvasId, load])

  async function remove(user: PublicUser): Promise<void> {
    if (!canvasId) return
    setConfirm(null)
    try {
      await api.canvasDatabaseDeleteUser(canvasId, user.id)
      await load()
    } catch (err) {
      setError(ipcErrorMessage(err, 'Could not remove that user.'))
    }
  }

  async function signOut(): Promise<void> {
    if (!canvasId) return
    await api.canvasDatabaseSignOut(canvasId).catch(() => undefined)
    await load()
  }

  const users = info?.users ?? []
  const fields = info?.fields ?? []

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-surface)' }}>
      <DrawerHeader icon="database" title="Database" onClose={onClose} />
      {!activeCanvas ? (
        <div style={{ padding: 16, fontSize: 13, color: 'var(--text-faint)' }}>Open a project to see its users.</div>
      ) : !info ? (
        <div style={{ padding: 16, fontSize: 13, color: 'var(--text-faint)' }}>{error ?? 'Loading…'}</div>
      ) : !info.available ? (
        <div style={{ padding: 16, fontSize: 13, lineHeight: 1.55 }}>
          <p style={{ margin: '0 0 10px' }}>{info.reason}</p>
          {/Project Settings/.test(info.reason ?? '') && (
            <button className="btn btn-ghost" onClick={onOpenSettings}>
              Open Project Settings
            </button>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 14px', fontSize: 13 }}>
          <p style={{ ...muted, margin: '0 0 12px' }}>
            Accounts created while using this project in Caspian, stored in its database.json.
          </p>

          {info.error && <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--danger)' }}>{info.error}</div>}

          {info.signedInUserId && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                marginBottom: 12,
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--cyan-glow)',
                fontSize: 12
              }}
            >
              <span style={{ flex: 1 }}>
                Signed in here as <b>{info.users.find((u) => u.id === info.signedInUserId)?.email ?? 'a user'}</b>
              </span>
              <button className="btn btn-ghost" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          )}

          {users.length === 0 ? (
            <div style={{ padding: '18px 12px', textAlign: 'center', border: '1px dashed var(--border)', borderRadius: 8, ...muted }}>
              No users yet.
              {!info.exists && <div style={{ marginTop: 6 }}>database.json is created when the first person signs up.</div>}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={muted}>
                {users.length} {users.length === 1 ? 'user' : 'users'}
              </div>
              {users.map((u) => (
                <div key={u.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.name || u.email}</div>
                      {u.name && <div style={{ ...muted, overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.email}</div>}
                    </div>
                    {u.id === info.signedInUserId && <span style={{ fontSize: 11, color: 'var(--cyan-bright)' }}>signed in</span>}
                    <button className="btn btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirm(u)}>
                      Remove
                    </button>
                  </div>
                  <div style={{ ...muted, fontSize: 11.5, marginTop: 4 }}>
                    Joined {formatDate(u.createdAt)}
                    {fields
                      .filter((f) => u.fields[f.id] !== null && u.fields[f.id] !== undefined && u.fields[f.id] !== '')
                      .map((f) => (
                        <span key={f.id}>
                          {' · '}
                          {f.label}: {String(u.fields[f.id])}
                        </span>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeCanvas.manifest.capabilities.includes('spaces') && (
            <SpacesSection canvasId={activeCanvas.manifest.id} spaces={info.spaces} onChanged={() => void load()} />
          )}

          <div style={{ marginTop: 20 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>User fields</div>
            <p style={{ ...muted, margin: '0 0 6px' }}>
              Every user has an email, a password (stored only as a hash) and a name.
              {fields.length ? ' This project also asks for:' : ' This project asks for nothing else.'}
            </p>
            {fields.map((f) => (
              <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                <span>
                  {f.label} <span style={{ color: 'var(--text-faint)' }}>({f.id})</span>
                </span>
                <span style={{ color: 'var(--text-faint)' }}>
                  {f.type}
                  {f.required ? ', required' : ''}
                </span>
              </div>
            ))}
          </div>

          {error && <div style={{ marginTop: 12, fontSize: 12, color: 'var(--danger)' }}>{error}</div>}

          <div style={{ marginTop: 16 }}>
            <button className="btn btn-ghost" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <ConfirmDialog
          title={`Remove ${confirm.email}?`}
          body="Their account is deleted from this project’s database.json. This can’t be undone."
          confirmLabel="Remove"
          danger
          onConfirm={() => void remove(confirm)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}

/** The groups people created (for Road Ledger, road associations): who runs each and how
 *  many members it has. Never a space's data. The owner can delete one. */
function SpacesSection({
  canvasId,
  spaces,
  onChanged
}: {
  canvasId: string
  spaces: SpaceOverview[]
  onChanged: () => void
}): JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<SpaceOverview | null>(null)

  return (
    <div style={{ marginTop: 20 }}>
      <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>Spaces</div>
      <p style={{ ...muted, margin: '0 0 8px' }}>
        Groups people created and run themselves in this project. Only their admins see what’s inside.
      </p>
      {spaces.length === 0 ? (
        <div style={{ ...muted, fontSize: 12 }}>None yet.</div>
      ) : (
        spaces.map((s) => (
          <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: '1px solid var(--border-soft)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</div>
              <div style={{ ...muted, fontSize: 11.5 }}>
                ?a={s.slug} · {s.members} {s.members === 1 ? 'member' : 'members'} · admins: {s.admins.join(', ')}
              </div>
            </div>
            <button className="btn btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirm(s)}>
              Delete
            </button>
          </div>
        ))
      )}
      {error && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--danger)' }}>{error}</div>}
      {confirm && (
        <ConfirmDialog
          title={`Delete ${confirm.name}?`}
          body={`The space and everything its admins saved in it are deleted. This can’t be undone.`}
          confirmLabel="Delete"
          danger
          onConfirm={() => {
            const target = confirm
            setConfirm(null)
            void api
              .canvasDatabaseDeleteSpace(canvasId, target.id)
              .then(onChanged)
              .catch((err: unknown) => setError(ipcErrorMessage(err, 'Could not delete that space.')))
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}
