// Windows only: lists every file the installer puts on disk, so the uninstaller (which also runs
// on every update) can remove exactly those and nothing the user put in the same folder.
const fs = require('node:fs')
const path = require('node:path')

/** Added to resources/ after this hook runs. */
const LATE_FILES = ['resources\\app-update.yml', 'resources\\elevate.exe']

/** Files first, then folders (marked with a trailing backslash) deepest first. */
function listInstalled(appDir) {
  const files = new Set(LATE_FILES)
  const folders = new Set(['resources\\'])
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + e.name
      if (!e.isDirectory()) files.add(rel)
      else {
        folders.add(`${rel}\\`)
        walk(path.join(dir, e.name), `${rel}\\`)
      }
    }
  }
  walk(appDir, '')
  const depth = (p) => p.split('\\').length
  return [...files, ...[...folders].sort((a, b) => depth(b) - depth(a))]
}

exports.default = async function afterPack({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'win32') return
  // UTF-16LE without a BOM: what NSIS's FileReadUTF16LE reads.
  const text = listInstalled(appOutDir).map((line) => `${line}\r\n`).join('')
  fs.writeFileSync(path.join(appOutDir, 'resources', 'install-manifest.txt'), Buffer.from(text, 'utf16le'))
}
exports.listInstalled = listInstalled
