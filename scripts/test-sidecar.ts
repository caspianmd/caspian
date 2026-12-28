import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { VaultManager } from '../src/main/vault/vaultManager'
import { currentProjectDataPath, migrateProjectSidecar, migrateVaultSidecars, readSidecar, sidecarAbsPath, writeSidecar } from '../src/main/canvas/sidecar'
import { collectDataSources } from '../src/main/canvas/canvasData'
import { getDataHistory, restoreDataVersion } from '../src/main/canvas/dataHistory'
import { listBackupFiles, restoredPath } from '../src/main/canvas/backupFiles'
import type { AppState } from '../src/main/state'

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-sidecar-test-'))
  const vault = new VaultManager(root)
  const id = 'test__Project'
  const folder = path.join(root, 'Project')
  const legacy = path.join(folder, 'sidecar.json')
  const target = path.join(folder, '.caspian', 'sidecar.json')
  const data = '{\n  "items": [1, 2], "text": "unchanged"\n}\n'
  try {
    await fs.mkdir(folder)
    await fs.writeFile(legacy, data)
    await fs.mkdir(path.join(root, '.caspian', 'trash', 'Deleted'), { recursive: true })
    await fs.writeFile(path.join(root, '.caspian', 'trash', 'Deleted', 'sidecar.json'), '{}')
    await fs.writeFile(path.join(root, '.caspian', 'settings.json'), '{}')
    // Concurrent opens/readers must share the migration, preserving the exact bytes.
    await Promise.all([migrateVaultSidecars(root), migrateProjectSidecar(folder), readSidecar(vault, id)])
    assert.equal(await fs.readFile(target, 'utf-8'), data)
    await assert.rejects(fs.access(legacy), { code: 'ENOENT' })
    assert.equal(sidecarAbsPath(vault, id), target)
    await migrateVaultSidecars(root)
    assert.deepEqual(await readSidecar(vault, id), JSON.parse(data))
    assert.equal(await readSidecar(vault, 'test__Missing'), null)
    await writeSidecar(vault, 'test__Fresh', { fresh: true })
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'Fresh', '.caspian', 'sidecar.json'), 'utf-8')), { fresh: true })
    await assert.rejects(fs.access(path.join(root, 'Fresh', 'sidecar.json')), { code: 'ENOENT' })

    // Backups keep project metadata.
    const files = await listBackupFiles(root)
    assert.ok(files.includes('Project/.caspian/sidecar.json'))
    assert.ok(files.includes('.caspian/settings.json'))
    assert.ok(!files.some((f) => f.startsWith('.caspian/trash/')))
    const restoreRoot = path.join(root, 'Restored')
    for (const rel of files) {
      const dest = restoredPath(restoreRoot, rel)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.copyFile(path.join(root, rel), dest)
    }
    assert.deepEqual(await readSidecar(new VaultManager(restoreRoot), id), JSON.parse(data))
    await fs.writeFile(path.join(folder, 'code.js'), 'code')

    // Copilot reads the new location; old history restores there without resurrecting legacy files.
    const state = { vault, canvasManager: { sourceDirFor: () => null } } as unknown as AppState
    const sources = await collectDataSources(state, id)
    const sidecarSource = sources.find((s) => s.name === 'sidecar')
    assert.ok(sidecarSource && sidecarSource.kind === 'json')
    assert.equal(sidecarSource.file, target)
    const historyDir = path.join(folder, '.data-history')
    await fs.mkdir(path.join(historyDir, '1'), { recursive: true })
    await fs.writeFile(path.join(historyDir, '1', '0'), '{"before":true}')
    await fs.writeFile(path.join(historyDir, 'history.json'), JSON.stringify({ entries: [{
      n: 1, createdAt: new Date().toISOString(), label: 'Old change', kind: 'change',
      files: [{ rel: 'sidecar.json', existed: true }]
    }] }))
    assert.equal(currentProjectDataPath('backend/data.json'), 'backend/data.json')
    assert.deepEqual((await getDataHistory(state, id))[0].files, ['.caspian/sidecar.json'])
    await restoreDataVersion(state, id, 1)
    assert.deepEqual(await readSidecar(vault, id), { before: true })
    await assert.rejects(fs.access(legacy), { code: 'ENOENT' })
    await restoreDataVersion(state, id, 2)
    assert.equal(await fs.readFile(target, 'utf-8'), data)

    // Never overwrite a new-format sidecar if an old file reappears; preserve both copies.
    await fs.writeFile(legacy, '{"legacy":true}')
    await migrateProjectSidecar(folder)
    assert.equal(await fs.readFile(target, 'utf-8'), data)
    const archive = (await fs.readdir(path.dirname(target))).find((f) => f.startsWith('sidecar.legacy-'))
    assert.ok(archive)
    assert.equal(await fs.readFile(path.join(path.dirname(target), archive), 'utf-8'), '{"legacy":true}')
    await assert.rejects(fs.access(legacy), { code: 'ENOENT' })
    assert.equal(await fs.readFile(path.join(root, '.caspian', 'trash', 'Deleted', 'sidecar.json'), 'utf-8'), '{}')

    // Explorer cannot expose or independently remove metadata, including via direct IPC paths.
    assert.ok(!(await vault.listFolders()).some((f) => f.split('/').includes('.caspian')))
    assert.ok(!(await vault.listCodeFiles()).some((f) => f.path.includes('.caspian/')))
    await assert.rejects(vault.deleteFolder('Project/.caspian'), /metadata cannot be changed separately/)
    await assert.rejects(vault.deleteFolder('Project\\.caspian\\sidecar.json'), /metadata cannot be changed separately/)
    await assert.rejects(vault.movePath('Project/.caspian', 'Moved'), /metadata cannot be changed separately/)
    await assert.rejects(vault.movePath('Project/code.js', 'Project/.caspian/code.js'), /metadata cannot be changed separately/)
    await assert.rejects(vault.deleteFolder('../elsewhere'), /inside this workbench/)
    await vault.movePath('Project', 'Renamed')
    assert.equal(await fs.readFile(path.join(root, 'Renamed', '.caspian', 'sidecar.json'), 'utf-8'), data)
    await vault.deleteFolder('Renamed')
    await assert.rejects(fs.access(path.join(root, 'Renamed')), { code: 'ENOENT' })
    const deleted = (await fs.readdir(path.join(root, '.caspian', 'trash'))).find((f) => f.endsWith('-Renamed'))
    assert.ok(deleted)
    assert.equal(await fs.readFile(path.join(root, '.caspian', 'trash', deleted, '.caspian', 'sidecar.json'), 'utf-8'), data)
    // A recursive whole-project removal (including from a CLI shell) removes hidden metadata too.
    await fs.rm(path.join(root, 'Fresh'), { recursive: true })
    await assert.rejects(fs.access(path.join(root, 'Fresh', '.caspian')), { code: 'ENOENT' })
    console.log('Sidecar checks passed: migration, reads/writes, backup/restore, Copilot, legacy history and deletion protection.')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1 })
