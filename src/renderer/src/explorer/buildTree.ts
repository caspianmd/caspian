import type { CodeFileRecord } from '@shared/types'

export interface TreeFolderNode {
  type: 'folder'
  name: string
  relPath: string
  children: TreeNode[]
}

/** A text/code file. Opens in the file editor. */
export interface TreeCodeNode {
  type: 'code'
  name: string
  relPath: string
  code: CodeFileRecord
}

export type TreeNode = TreeCodeNode | TreeFolderNode

function mtimeOf(node: TreeCodeNode): number {
  return node.code.mtime
}

export type SortMode = 'name-asc' | 'name-desc' | 'modified-desc' | 'modified-asc'

/** Builds a folder tree from the folder list + file list the main process returns. */
export function buildTree(folders: string[], codeFiles: CodeFileRecord[] = []): TreeFolderNode {
  const root: TreeFolderNode = { type: 'folder', name: '', relPath: '', children: [] }
  const folderIndex = new Map<string, TreeFolderNode>([['', root]])

  function ensureFolder(relPath: string): TreeFolderNode {
    const existing = folderIndex.get(relPath)
    if (existing) return existing
    const segments = relPath.split('/')
    const name = segments[segments.length - 1]
    const parentPath = segments.slice(0, -1).join('/')
    const parent = ensureFolder(parentPath)
    const node: TreeFolderNode = { type: 'folder', name, relPath, children: [] }
    parent.children.push(node)
    folderIndex.set(relPath, node)
    return node
  }

  const sortedFolders = [...folders].sort((a, b) => a.split('/').length - b.split('/').length)
  for (const f of sortedFolders) ensureFolder(f)

  for (const code of codeFiles) {
    const segments = code.path.split('/')
    const name = segments[segments.length - 1]
    const parent = ensureFolder(segments.slice(0, -1).join('/'))
    parent.children.push({ type: 'code', name, relPath: code.path, code })
  }

  return root
}

export function sortTree(node: TreeFolderNode, mode: SortMode): void {
  const dir = mode.endsWith('asc') ? 1 : -1
  node.children.sort((a, b) => {
    // Folders first, then files.
    if ((a.type === 'folder') !== (b.type === 'folder')) return a.type === 'folder' ? -1 : 1
    if (mode.startsWith('modified') && a.type !== 'folder' && b.type !== 'folder') {
      return (mtimeOf(a) - mtimeOf(b)) * dir
    }
    return a.name.localeCompare(b.name) * dir
  })
  for (const child of node.children) {
    if (child.type === 'folder') sortTree(child, mode)
  }
}

/** Re-sequences the root's own top-level rows (project folders, mainly) to match a
 *  user-chosen manual order — layered on top of `sortTree`'s name/modified sort, and
 *  only at the root: subfolders inside a project keep the regular sort untouched.
 *  Entries named in `order` are placed by their index there; anything not listed
 *  keeps its existing (already-sorted) relative position, via a stable sort, so a
 *  freshly created project that hasn't been manually moved yet just falls in where
 *  the normal sort would put it instead of jumping to one end. */
export function applyTopLevelOrder(root: TreeFolderNode, order: string[]): void {
  if (order.length === 0) return
  const indexOf = (relPath: string): number => {
    const idx = order.indexOf(relPath)
    return idx === -1 ? Infinity : idx
  }
  root.children = [...root.children].sort((a, b) => indexOf(a.relPath) - indexOf(b.relPath))
}
