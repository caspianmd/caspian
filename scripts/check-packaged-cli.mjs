// Runs the CLI inside a packaged app, on the app's own runtime, as the installed `caspian`
// command does: `--version`, then an import preview of a ZIP, which needs a runtime package.
// Usage, after electron-builder: node scripts/check-packaged-cli.mjs [unpacked folder]
import { spawnSync } from 'child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.resolve(repo, JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf-8')).build.directories.output)
const layouts = {
  win32: [['win-unpacked', 'Caspian.exe', 'resources']],
  linux: [['linux-unpacked', 'caspian', 'resources']],
  darwin: ['mac', 'mac-arm64', 'mac-universal'].map((d) => [d, 'Caspian.app/Contents/MacOS/Caspian', 'Caspian.app/Contents/Resources'])
}
const found = (layouts[process.platform] ?? [])
  .map(([dir, exe, resources]) => {
    const base = process.argv[2] ? path.resolve(process.argv[2]) : path.join(out, dir)
    return { exe: path.join(base, exe), cli: path.join(base, resources, 'cli') }
  })
  .find((a) => existsSync(a.exe))
if (!found) {
  console.error(`No packaged app found under ${out}. Build one first: npx electron-builder --dir`)
  process.exit(1)
}

// A copy away from the repository, so no node_modules further up can stand in for a missing one.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'caspian-packaged-cli-'))
let failed = false
try {
  const cli = path.join(tmp, 'cli')
  cpSync(found.cli, cli, { recursive: true })
  // An empty ZIP: just the end-of-directory record.
  writeFileSync(path.join(tmp, 'empty.zip'), Buffer.from([0x50, 0x4b, 0x05, 0x06, ...Array(18).fill(0)]))
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CASPIAN_HOME: path.join(tmp, 'home'), CASPIAN_NO_UPDATE_CHECK: '1' }
  const check = (args, expected) => {
    const r = spawnSync(found.exe, [path.join(cli, 'dist', 'src', 'cli.js'), ...args], { cwd: tmp, env, encoding: 'utf-8', timeout: 60_000, input: '' })
    const output = `${r.stdout ?? ''}${r.stderr ?? ''}`
    const ok = r.status === 0 && expected.test(output)
    console.log(`${ok ? 'ok  ' : 'FAIL'} caspian ${args.join(' ')}`)
    if (!ok) {
      console.error(output || String(r.error ?? `exit ${r.status}`))
      failed = true
    }
  }
  const { version } = JSON.parse(readFileSync(path.join(cli, 'package.json'), 'utf-8'))
  check(['--version'], new RegExp(version.replace(/[.+]/g, '\\$&')))
  check(['import', 'empty.zip'], /No supported content found/)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
