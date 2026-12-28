import { useEffect, useMemo, useState } from 'react'
import type { CodeFileRecord, InstalledCanvas } from '@shared/types'
import type { CliDraft } from '@shared/ipc'
import { api } from '../lib/api'
import { reportError } from '../lib/reportError'
import { ContextMenu, type ContextMenuState, type MenuEntry } from '../components/ContextMenu'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Icon, type IconName } from '../components/icons'
import { applyTopLevelOrder, buildTree, sortTree, type SortMode, type TreeFolderNode, type TreeNode } from './buildTree'
import { InlineInput } from './InlineInput'

interface FileExplorerProps {
  vaultAbsPath: string
  folders: string[]
  /** Text/code files to list alongside the folders (open in the file editor). */
  codeFiles: CodeFileRecord[]
  /** Relative path of the code file currently open in the dock, if any. */
  activeCodePath: string | null
  /** Top-level folder name -> the canvas id that owns it (bare types and instances
   *  alike) — see AppShell. Only instance ids (containing "__") can actually be
   *  renamed; a bare type's folder can still be deleted (its accumulated sidecar
   *  data), just not renamed (its id is the type id, permanently). */
  canvasFolders: Map<string, string>
  /** Project creation belongs to No-code builder; Chat keeps the explorer read-only. */
  allowProjectCreation?: boolean
  /** Title of a "Design my canvas" build currently running in the background — shown
   *  as a spinner-badged, non-expandable placeholder row at the top of the tree until
   *  it resolves into a real canvas folder (see AppShell's `pendingDesign`). */
  pendingDesignTitle?: string
  /** The build failed (it waits in the canvas area for Retry / Delete). */
  pendingDesignFailed?: boolean
  /** The canvas area is showing this build right now. */
  pendingDesignActive?: boolean
  /** Brings the canvas area back to the build. */
  onOpenPendingDesign?: () => void
  /** Sessions the `caspian` CLI left as temporary projects — dashed rows under the build. */
  cliDrafts?: CliDraft[]
  onOpenCliDraft?: (id: string) => void
  /** Canvas ids with a "Change this canvas" revision running — their (already real)
   *  top-level folder row gets a spinner badge alongside its name. */
  revisingCanvasIds?: Set<string>
  onCanvasCreated: (canvas: InstalledCanvas) => void
  onCreateProject: () => void
  /** A folder click, in addition to expanding/collapsing it — resolves to a no-op in
   *  AppShell for a folder that isn't (part of) any canvas's own tree. */
  onOpenFolder: (relPath: string) => void
  onOpenCodeFile: (relPath: string) => void
  onMoveRequest: (relPath: string, isFolder: boolean) => void
  onRenameCanvas: (canvasId: string, title: string) => void
  onDeleteCanvas: (canvasId: string) => void
}

const SORT_LABEL: Record<SortMode, string> = {
  'name-asc': 'Name (A to Z)',
  'name-desc': 'Name (Z to A)',
  'modified-desc': 'Modified time (new to old)',
  'modified-asc': 'Modified time (old to new)'
}

export function FileExplorer(props: FileExplorerProps): JSX.Element {
  const {
    vaultAbsPath,
    folders,
    codeFiles,
    activeCodePath,
    canvasFolders,
    allowProjectCreation = true,
    pendingDesignTitle,
    pendingDesignFailed,
    pendingDesignActive,
    onOpenPendingDesign,
    cliDrafts = [],
    onOpenCliDraft,
    revisingCanvasIds,
    onCanvasCreated,
    onCreateProject,
    onOpenFolder,
    onOpenCodeFile,
    onMoveRequest,
    onRenameCanvas,
    onDeleteCanvas
  } = props

  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loadedExpanded, setLoadedExpanded] = useState(false)
  const [expandedSettingsReady, setExpandedSettingsReady] = useState(false)
  /** Manual top-level order (mainly project folders) — see `applyTopLevelOrder`. Empty
   *  until loaded/set, which just means "no manual order yet, use the regular sort". */
  const [topLevelOrder, setTopLevelOrder] = useState<string[]>([])
  const [sortMode, setSortMode] = useState<SortMode>('name-asc')
  const [selectedPath, setSelectedPath] = useState<string>('')
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<
    { relPath: string; isFolder: boolean; label: string; canvasId?: string } | null
  >(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  /** Canvas ids currently being duplicated — the copy's own row in the tree isn't
   *  there until the deep copy (renderer, folder, backend re-install) finishes, so
   *  there's nothing else to spin; this just disables the source's own row briefly. */
  const [duplicating, setDuplicating] = useState<Set<string>>(new Set())

  async function duplicateCanvas(canvasId: string): Promise<void> {
    setDuplicating((cur) => new Set(cur).add(canvasId))
    try {
      const copy = await api.canvasInstanceDuplicate(canvasId)
      if (copy) onCanvasCreated(copy)
    } catch (err) {
      reportError('Could not copy this project.')(err)
    } finally {
      setDuplicating((cur) => {
        const next = new Set(cur)
        next.delete(canvasId)
        return next
      })
    }
  }


  if (!loadedExpanded) {
    setLoadedExpanded(true)
    void api.vaultGetSettings().then((s) => {
      const stored = (s.expandedFolders as string[] | undefined) ?? []
      setExpanded(new Set(stored))
      setExpandedSettingsReady(true)
      setTopLevelOrder((s.topLevelOrder as string[] | undefined) ?? [])
    })
  }

  const tree = useMemo(() => {
    const root = buildTree(folders, codeFiles)
    sortTree(root, sortMode)
    applyTopLevelOrder(root, topLevelOrder)
    return root
  }, [folders, codeFiles, sortMode, topLevelOrder])

  /** Swaps a top-level row with its previous/next sibling (in whatever order is
   *  currently rendered) and persists the full resulting order. */
  function moveTopLevel(relPath: string, direction: 'up' | 'down'): void {
    const ids = tree.children.map((c) => c.relPath)
    const idx = ids.indexOf(relPath)
    if (idx === -1) return
    const swapWith = direction === 'up' ? idx - 1 : idx + 1
    if (swapWith < 0 || swapWith >= ids.length) return
    const next = [...ids]
    ;[next[idx], next[swapWith]] = [next[swapWith], next[idx]]
    setTopLevelOrder(next)
    void api.vaultSetSettings({ topLevelOrder: next })
  }

  function persistExpanded(next: Set<string>): void {
    setExpanded(next)
    void api.vaultSetSettings({ expandedFolders: [...next] })
  }

  /** A top-level row is a project's own folder (as opposed to a subfolder inside one,
   *  like its assets/) exactly when it's a canvas folder with no "/" in its
   *  path — canvasFolders only maps top-level project folders in the first place, but
   *  the no-slash check keeps this correct even if that ever changes. */
  function isTopLevelProjectFolder(relPath: string): boolean {
    return canvasFolders.has(relPath) && !relPath.includes('/')
  }

  function toggleFolder(relPath: string): void {
    const next = new Set(expanded)
    if (next.has(relPath)) {
      next.delete(relPath)
    } else {
      // Accordion at the project level: opening one project folder closes every other
      // one, so the tree doesn't fill up with several projects' contents at once.
      if (isTopLevelProjectFolder(relPath)) {
        for (const path of next) {
          if (isTopLevelProjectFolder(path)) next.delete(path)
        }
      }
      next.add(relPath)
    }
    persistExpanded(next)
  }

  function collapseAll(): void {
    persistExpanded(new Set())
  }

  function folderMenuItems(node: TreeFolderNode): MenuEntry[] {
    const items: MenuEntry[] = [
      {
        type: 'item',
        label: 'Copy path',
        icon: 'copy',
        onClick: () => void navigator.clipboard.writeText(`${vaultAbsPath}/${node.relPath}`)
      }
    ]

    const canvasId = canvasFolders.get(node.relPath)
    if (canvasId) {
      // Reordering only makes sense among the top-level rows the user actually sees
      // as a list of projects — a canvas's own folder is always one of those.
      const topIds = tree.children.map((c) => c.relPath)
      const topIdx = topIds.indexOf(node.relPath)
      items.push(
        { type: 'separator' },
        { type: 'item', label: 'Move up', icon: 'chevron-up', disabled: topIdx <= 0, onClick: () => moveTopLevel(node.relPath, 'up') },
        {
          type: 'item',
          label: 'Move down',
          icon: 'chevron-down',
          disabled: topIdx === -1 || topIdx >= topIds.length - 1,
          onClick: () => moveTopLevel(node.relPath, 'down')
        }
      )
      // This is a canvas's own top-level folder — rename/delete go through the
      // canvas-aware handlers (id change / instance-record cleanup),
      // never the plain file move/delete.
      items.push({ type: 'separator' })
      if (canvasId.includes('__')) {
        items.push({ type: 'item', label: 'Rename', icon: 'pencil', onClick: () => setRenamingPath(node.relPath) })
        items.push({
          type: 'item',
          label: 'Make a copy',
          icon: 'copy',
          onClick: () => void duplicateCanvas(canvasId)
        })
      }
      items.push({
        type: 'item',
        label: 'Delete project',
        icon: 'trash',
        danger: true,
        onClick: () => setConfirmDelete({ relPath: node.relPath, isFolder: true, label: node.name, canvasId })
      })
    } else {
      items.push(
        { type: 'separator' },
        { type: 'item', label: 'Rename', icon: 'pencil', onClick: () => setRenamingPath(node.relPath) },
        {
          type: 'item',
          label: 'Delete',
          icon: 'trash',
          danger: true,
          onClick: () => setConfirmDelete({ relPath: node.relPath, isFolder: true, label: node.name })
        }
      )
    }
    return items
  }

  /** A project's own top-level folder is a closed set — nothing moves into or out of it here. */
  function isLockedFolder(relPath: string): boolean {
    return canvasFolders.has(relPath)
  }

  function handleDrop(targetFolder: string, payload: string): void {
    let parsed: { relPath: string; isFolder: boolean }
    try {
      parsed = JSON.parse(payload)
    } catch {
      return
    }
    if (parsed.relPath === targetFolder) return
    if (parsed.isFolder && (targetFolder === parsed.relPath || targetFolder.startsWith(`${parsed.relPath}/`))) return
    if (isLockedFolder(targetFolder) || isLockedFolder(dirOf(parsed.relPath))) return
    const name = baseName(parsed.relPath)
    const newPath = targetFolder ? `${targetFolder}/${name}` : name
    if (newPath === parsed.relPath) return
    void api.vaultMovePath(parsed.relPath, newPath, parsed.isFolder).catch(reportError('Could not move it.'))
  }

  function renderRow(node: TreeNode, depth: number): JSX.Element {
    const isRenaming = renamingPath === node.relPath
    if (isRenaming && node.type === 'folder') {
      return (
        <InlineInput
          key={node.relPath}
          initialValue={node.name}
          indent={depth}
          icon={<Icon name={node.type} size={14} style={{ color: 'var(--text-faint)' }} />}
          onCancel={() => setRenamingPath(null)}
          onCommit={(value) => {
            setRenamingPath(null)
            const canvasId = canvasFolders.get(node.relPath)
            if (canvasId) {
              onRenameCanvas(canvasId, value)
              return
            }
            const parent = dirOf(node.relPath)
            const newPath = parent ? `${parent}/${value}` : value
            if (newPath !== node.relPath) {
              void api.vaultMovePath(node.relPath, newPath, true).catch(reportError('Could not rename it.'))
            }
          }}
        />
      )
    }

    if (node.type === 'code') {
      const active = node.relPath === activeCodePath
      return (
        <button
          key={node.relPath}
          onClick={() => {
            setSelectedPath(dirOf(node.relPath))
            onOpenCodeFile(node.relPath)
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            setSelectedPath(dirOf(node.relPath))
            setMenu({
              x: e.clientX,
              y: e.clientY,
              items: [
                { type: 'item', label: 'Copy path', icon: 'copy', onClick: () => void navigator.clipboard.writeText(node.relPath) },
                {
                  type: 'item',
                  label: 'Copy absolute path',
                  icon: 'copy',
                  onClick: () => void navigator.clipboard.writeText(`${vaultAbsPath}/${node.relPath}`)
                }
              ]
            })
          }}
          className="focus-ring tree-row"
          title={node.relPath}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            width: '100%',
            textAlign: 'left',
            padding: '5px 8px',
            paddingLeft: 8 + depth * 14,
            borderRadius: 'var(--radius-sm)',
            fontSize: 13,
            color: active ? 'var(--cyan-bright)' : 'var(--text-muted)',
            background: active ? 'var(--cyan-glow)' : 'transparent'
          }}
        >
          <Icon name="code" size={14} style={{ color: active ? 'var(--cyan-bright)' : 'var(--text-faint)' }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{node.name}</span>
        </button>
      )
    }

    const isOpen = expanded.has(node.relPath) || node.relPath === ''
    const isRoot = node.relPath === ''
    return (
      <div key={node.relPath || 'root'}>
        {!isRoot && (
          <button
            draggable={!canvasFolders.has(node.relPath)}
            onDragStart={(e) => e.dataTransfer.setData('text/plain', JSON.stringify({ relPath: node.relPath, isFolder: true }))}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setDragOver(node.relPath)
            }}
            onDragLeave={() => setDragOver((cur) => (cur === node.relPath ? null : cur))}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setDragOver(null)
              handleDrop(node.relPath, e.dataTransfer.getData('text/plain'))
            }}
            onClick={() => {
              setSelectedPath(node.relPath)
              toggleFolder(node.relPath)
              onOpenFolder(node.relPath)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              setSelectedPath(node.relPath)
              setMenu({ x: e.clientX, y: e.clientY, items: folderMenuItems(node) })
            }}
            className="focus-ring tree-row"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              width: '100%',
              textAlign: 'left',
              padding: '5px 8px',
              paddingLeft: 4 + depth * 14,
              borderRadius: 'var(--radius-sm)',
              fontSize: 13,
              fontWeight: 500,
              color: 'var(--text)',
              background: dragOver === node.relPath ? 'var(--cyan-glow)' : 'transparent'
            }}
          >
            <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={13} style={{ color: 'var(--text-faint)' }} />
            <Icon name={isOpen ? 'folder-open' : 'folder'} size={14} style={{ color: 'var(--text-faint)' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.name}</span>
            {revisingCanvasIds?.has(canvasFolders.get(node.relPath) ?? '') && (
              <div className="caspian-spinner" title="Applying a change…" style={{ width: 11, height: 11, flexShrink: 0, marginLeft: 2 }} />
            )}
          </button>
        )}
        {isOpen && (
          <div>
            {node.children.map((child) => renderRow(child, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '6px 8px' }}>
        {allowProjectCreation && <ToolbarButton icon="layers" title="New project" onClick={onCreateProject} />}
        <ToolbarButton
          icon="sort"
          title="Change sort order"
          onClick={(e) => {
            const rect = (e.target as HTMLElement).getBoundingClientRect()
            setMenu({
              x: rect.left,
              y: rect.bottom + 4,
              items: (Object.keys(SORT_LABEL) as SortMode[]).map((mode) => ({
                type: 'item',
                label: SORT_LABEL[mode],
                icon: mode === sortMode ? 'check' : undefined,
                onClick: () => setSortMode(mode)
              }))
            })
          }}
        />
        <ToolbarButton icon="collapse" title="Collapse all" onClick={collapseAll} />
      </div>

      <div
        className="scroll-region"
        style={{ flex: 1, padding: '2px 6px 12px' }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          handleDrop('', e.dataTransfer.getData('text/plain'))
        }}
        onClick={() => setSelectedPath('')}
      >
        <button
          className="focus-ring"
          onClick={(e) => {
            e.stopPropagation()
            onCreateProject()
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            width: '100%',
            padding: '6px 8px',
            marginBottom: 6,
            border: '1px dashed var(--border)',
            borderRadius: 'var(--radius-sm)',
            background: 'transparent',
            color: 'var(--text-faint)',
            fontSize: 12,
            textAlign: 'left',
            cursor: 'pointer'
          }}
        >
          <Icon name="plus" size={13} style={{ color: 'var(--text-faint)' }} />
          New Project
        </button>
        {pendingDesignTitle && (
          <div
            role="button"
            tabIndex={0}
            title={pendingDesignFailed ? 'Build failed — open to retry' : 'Building… — open to watch'}
            onClick={onOpenPendingDesign}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onOpenPendingDesign?.()
            }}
            style={{
              cursor: 'pointer',
              background: pendingDesignActive ? 'var(--cyan-glow)' : undefined,
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              width: '100%',
              padding: '5px 8px',
              paddingLeft: 4,
              borderRadius: 'var(--radius-sm)',
              fontSize: 13,
              fontWeight: 500,
              color: 'var(--text-faint)'
            }}
          >
            {/* Same width as the chevron the real folder row would have — nothing to
                expand yet, so no chevron, but the name stays aligned with real rows. */}
            <span style={{ width: 13, flexShrink: 0 }} />
            {pendingDesignFailed ? (
              <Icon name="alert" size={12} style={{ flexShrink: 0, color: 'var(--danger)' }} />
            ) : (
              <div className="caspian-spinner" style={{ width: 12, height: 12, flexShrink: 0 }} />
            )}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {pendingDesignTitle}
            </span>
          </div>
        )}
        {cliDrafts.map((d) => (
          <div
            key={d.id}
            role="button"
            tabIndex={0}
            title={`Temporary project from a caspian CLI session in ${d.cwd} — open to make it a project`}
            onClick={() => onOpenCliDraft?.(d.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onOpenCliDraft?.(d.id)
            }}
            style={{
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              width: '100%',
              padding: '5px 8px',
              paddingLeft: 4,
              borderRadius: 'var(--radius-sm)',
              fontSize: 13,
              fontWeight: 500,
              color: 'var(--text-faint)',
              fontStyle: 'italic'
            }}
          >
            <span style={{ width: 13, flexShrink: 0 }} />
            <Icon name="code" size={12} style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{d.name}</span>
            <span style={{ fontSize: 10, fontStyle: 'normal', border: '1px solid var(--border)', borderRadius: 4, padding: '0 4px', flexShrink: 0 }}>draft</span>
          </div>
        ))}
        {tree.children.length === 0 && !pendingDesignTitle && !cliDrafts.length && (
          <div style={{ fontSize: 12, color: 'var(--text-faint)', padding: '10px 8px', lineHeight: 1.5 }}>
            Empty folder. Use the new-project icon above to get started.
          </div>
        )}
        {tree.children.map((child) => renderRow(child, 0))}
      </div>

      {menu && <ContextMenu state={menu} onClose={() => setMenu(null)} />}

      {confirmDelete && (
        <ConfirmDialog
          title={confirmDelete.canvasId ? `Delete project "${confirmDelete.label}"?` : `Delete "${confirmDelete.label}"?`}
          body={
            confirmDelete.canvasId
              ? 'This deletes the project and everything saved in it. This action cannot be undone.'
              : 'The folder and everything inside it will be moved to .caspian/trash.'
          }
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => {
            const target = confirmDelete
            setConfirmDelete(null)
            if (target.canvasId) onDeleteCanvas(target.canvasId)
            else void api.vaultDeleteFolder(target.relPath).catch(reportError('Could not delete it.'))
          }}
        />
      )}

    </div>
  )
}

function ToolbarButton({
  icon,
  title,
  onClick
}: {
  icon: IconName
  title: string
  onClick: (e: React.MouseEvent) => void
}): JSX.Element {
  return (
    <button
      title={title}
      onClick={onClick}
      className="btn btn-ghost focus-ring"
      style={{ padding: 7, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <Icon name={icon} size={18} />
    </button>
  )
}

function dirOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? '' : relPath.slice(0, idx)
}

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? relPath : relPath.slice(idx + 1)
}
