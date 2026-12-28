import { importLibrary, importedItems, commitImport, prepareImport, renderImportedItem } from './imports/store.js'
import type { ImportItem } from './imports/types.js'
import { projectRoot } from './store/paths.js'
import { ask, bold, dim, info, interactive, select } from './ui.js'

/** Shared importer, exposed as both `caspian import` and `/import`. */
export async function importCommand(args: string[], cwd: string, yes = false): Promise<void> {
  const target = projectRoot(cwd)
  const action = args[0]
  if (action === 'list') {
    const items = await importedItems(target)
    info(items.length ? items.map((i) => `${i.id.slice(0, 12)}  ${i.kind}  ${i.title} (${i.provider})`).join('\n') : 'No imports in this project. Use /import <file-or-folder>.')
    return
  }
  if (action === 'show') {
    const matches = (await importedItems(target)).filter((i) => args[1] && i.id.startsWith(args[1]))
    if (matches.length !== 1) throw new Error('Use /import show <unique id> from /import list.')
    info(renderImportedItem(matches[0])); return
  }
  let items: ImportItem[]
  let warnings: string[] = []
  if (action === 'library') items = await importLibrary()
  else {
    const file = args.join(' ') || (interactive() ? await ask('Export file or folder path: ') : '')
    if (!file?.trim()) { info('Usage: caspian import <file-or-folder> [--yes], or import list | show <id> | library. Supports JSON, JSONL, ZIP, Markdown, text, and HTML exports.'); return }
    const prepared = await prepareImport([file.trim().replace(/^"|"$/g, '')])
    items = prepared.items; warnings = prepared.warnings
  }
  for (const warning of warnings) info(dim(warning))
  if (!items.length) { info('No supported content found. Try a Markdown or text export.'); return }
  info(bold(`Found ${items.filter((i) => i.kind === 'history').length} conversations, ${items.filter((i) => i.kind === 'context').length} context documents, ${items.filter((i) => i.kind === 'skill').length} skills.`))
  if (!yes) {
    if (!interactive()) { info('Preview only. Run again with --yes to import.'); return }
    const kind = await select('Import into this project (skills are global)', [
      { value: 'all', label: 'All found items' }, { value: 'history', label: 'History only' },
      { value: 'context', label: 'Context only' }, { value: 'skill', label: 'Skills only' },
      { value: 'choose', label: 'Choose one item' }, { value: 'cancel', label: 'Cancel' }
    ], 0)
    if (!kind || kind === 'cancel') return
    if (kind === 'choose') {
      const id = await select('Choose what to import', items.map((i) => ({ value: i.id, label: i.title, hint: `${i.kind} / ${i.provider}` })), 0)
      if (!id) return
      items = items.filter((i) => i.id === id)
    } else if (kind !== 'all') items = items.filter((i) => i.kind === kind)
  }
  const result = await commitImport(items, target)
  info(`Imported ${result.added} items and ${result.skills} skills; updated ${result.updated}; skipped ${result.skipped} duplicates. /import list shows the saved records.`)
}
