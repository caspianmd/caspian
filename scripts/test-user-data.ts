// Opening, updating and uninstalling must not cost anyone a file.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertOutsideInstallDir } from '../src/main/vault/installDir'
import { migrateLegacyLayout } from '../src/main/vault/migrateLegacyLayout'
import { VaultManager } from '../src/main/vault/vaultManager'
import { copyIfMissing } from '../src/main/canvas/migrateCanvasTypes'
// @ts-expect-error plain CommonJS, run by electron-builder
import { listInstalled } from '../build/afterPack.cjs'
import { listBackupFiles, overwriteFromBackup } from '../src/main/canvas/backupFiles'

async function main(): Promise<void> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'caspian-user-data-'))
  const put = (rel: string, text: string): void => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), text)
  }
  const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf-8')
  try {
    // The uninstaller's list: every installed file, then its folders, deepest first.
    put('app/Caspian.exe', '')
    put('app/resources/cli/dist/cli.js', '')
    assert.deepEqual(listInstalled(path.join(root, 'app')).sort(), [
      'Caspian.exe', 'resources\\app-update.yml', 'resources\\cli\\', 'resources\\cli\\dist\\',
      'resources\\cli\\dist\\cli.js', 'resources\\elevate.exe', 'resources\\'
    ].sort())
    const list = listInstalled(path.join(root, 'app'))
    assert.ok(list.indexOf('resources\\cli\\dist\\') < list.indexOf('resources\\cli\\'))

    // A workbench inside the install folder is refused.
    const exe = 'C:\\Apps\\Caspian\\Caspian.exe'
    for (const bad of ['C:\\Apps\\Caspian', 'C:\\Apps\\Caspian\\work', 'c:\\apps\\caspian\\Work']) {
      assert.throws(() => assertOutsideInstallDir(bad, exe, 'win32'), /outside/)
    }
    for (const fine of ['C:\\Apps', 'C:\\Apps\\Caspian work', 'D:\\Caspian', 'C:\\Users\\a\\Documents\\work']) {
      assertOutsideInstallDir(fine, exe, 'win32')
    }
    const mac = '/Applications/Caspian.app/Contents/MacOS/Caspian'
    assert.throws(() => assertOutsideInstallDir('/Applications/Caspian.app/Contents/work', mac, 'darwin'), /outside/)
    assertOutsideInstallDir('/Applications/work', mac, 'darwin')

    // Overwriting from a backup destroys nothing: what the backup lacks or differs on is moved aside.
    put('mirror/notes.md', 'backed up')
    put('mirror/same.md', 'same')
    put('mirror/made/new.md', 'new')
    put('mirror/was-folder', 'a file now')
    put('work/notes.md', 'edited since')
    put('work/same.md', 'same')
    put('work/.gitignore', 'secret.env')
    put('work/app/secret.env', 'ignored by git')
    put('work/untracked.txt', 'never committed')
    put('work/was-folder/inside.txt', 'kept too')
    put('work/app/node_modules/dep.js', 'dependency')
    put('work/.git/config', 'own repo')
    put('work/.caspian/trash/old.txt', 'trashed earlier')
    const from = (rel: string): { from: string; to: string } => ({ from: path.join(root, 'mirror', rel), to: path.join(root, 'work', rel) })
    const result = await overwriteFromBackup(path.join(root, 'work'), ['notes.md', 'same.md', 'made/new.md', 'was-folder'].map(from), 'T')
    assert.equal(result.folder, '.caspian/trash/before-restore-T')
    assert.equal(read('work/notes.md'), 'backed up')
    assert.equal(read('work/made/new.md'), 'new')
    assert.equal(read('work/was-folder'), 'a file now')
    for (const [rel, text] of [['notes.md', 'edited since'], ['app/secret.env', 'ignored by git'], ['untracked.txt', 'never committed'], ['.gitignore', 'secret.env'], ['was-folder/inside.txt', 'kept too']]) {
      assert.equal(read(`work/${result.folder}/${rel}`), text)
    }
    assert.equal(result.moved, 5)
    assert.ok(!existsSync(path.join(root, 'work', result.folder!, 'same.md')))
    assert.equal(read('work/app/node_modules/dep.js'), 'dependency')
    assert.equal(read('work/.git/config'), 'own repo')
    assert.equal(read('work/.caspian/trash/old.txt'), 'trashed earlier')
    assert.ok(!(await listBackupFiles(path.join(root, 'work'))).some((f) => f.startsWith('.git/') || f.includes('node_modules')))

    // Retired features' files stay where they are, and moving the old layout clobbers nothing.
    put('vault/canvases/A/new.md', 'moved')
    put('vault/canvases/A/same.md', 'old copy')
    put('vault/A/same.md', 'current copy')
    const vault = new VaultManager(path.join(root, 'vault'))
    await migrateLegacyLayout(vault)
    assert.equal(read('vault/A/new.md'), 'moved')
    assert.equal(read('vault/A/same.md'), 'current copy')
    assert.equal(read('vault/canvases/A/same.md'), 'old copy')

    // Canvas types are copied out of the app's settings folder, never removed from it.
    put('settings/canvases/type/canvas.json', '{}')
    await copyIfMissing(path.join(root, 'settings/canvases/type'), path.join(root, 'vault/types/type'))
    assert.equal(read('vault/types/type/canvas.json'), '{}')
    assert.equal(read('settings/canvases/type/canvas.json'), '{}')
    put('vault/types/type/canvas.json', 'edited')
    await copyIfMissing(path.join(root, 'settings/canvases/type'), path.join(root, 'vault/types/type'))
    assert.equal(read('vault/types/type/canvas.json'), 'edited')
    assert.ok(!existsSync(path.join(root, 'vault/types/type.copying')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  console.log('user data checks passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
