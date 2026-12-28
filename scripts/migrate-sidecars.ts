import { promises as fs } from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { migrateProjectSidecar, SIDECAR_REL_PATH } from '../src/main/canvas/sidecar'

/** Dry run by default. Pass --apply followed by the workbench folders to migrate.
 * Uses the same migration as the app and verifies every moved file byte-for-byte. */
async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const roots = process.argv.slice(2).filter((arg) => arg !== '--apply')
  if (!roots.length) throw new Error('Supply at least one workbench folder.')
  const plans: { folder: string; data: Buffer; sha256: string }[] = []
  for (const root of roots) {
    const resolvedRoot = await fs.realpath(root)
    for (const entry of await fs.readdir(resolvedRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const folder = path.join(resolvedRoot, entry.name)
      if (path.dirname(folder) !== resolvedRoot) throw new Error('Project escaped the workbench folder.')
      const legacy = path.join(folder, 'sidecar.json')
      const legacyStat = await fs.lstat(legacy).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      })
      if (!legacyStat) continue
      if (!legacyStat.isFile()) throw new Error(`Not a regular file: ${legacy}`)
      const data = await fs.readFile(legacy)
      const existing = await fs.readFile(path.join(folder, SIDECAR_REL_PATH)).catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      })
      if (existing && !existing.equals(data)) throw new Error(`Conflicting sidecars need review: ${folder}`)
      plans.push({ folder, data, sha256: createHash('sha256').update(data).digest('hex') })
    }
  }
  for (const plan of plans) {
    if (apply) {
      const target = await migrateProjectSidecar(plan.folder)
      const actual = await fs.readFile(target)
      if (!actual.equals(plan.data)) throw new Error(`Verification failed: ${target}`)
      try {
        await fs.access(path.join(plan.folder, 'sidecar.json'))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          console.log(`Verified: ${target} (${actual.length} bytes; SHA-256 ${plan.sha256})`)
          continue
        }
        throw err
      }
      throw new Error(`Legacy sidecar still exists: ${plan.folder}`)
    }
    console.log(`Would migrate: ${plan.folder} (${plan.data.length} bytes; SHA-256 ${plan.sha256})`)
  }
  console.log(`${apply ? 'Migrated and verified' : 'Ready to migrate'} ${plans.length} project sidecars.`)
}

main().catch((err) => { console.error(err); process.exitCode = 1 })
