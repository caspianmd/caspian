// Builds the caspian CLI (cli/) so electron-builder can ship it inside the app (see
// package.json's build.extraResources). Installs the CLI's own dev dependencies first if
// they're missing — it's a separate package with its own lockfile, not part of this one.
import { spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli')
// One command string through the shell (npm is a .cmd on Windows, which can't be spawned
// directly). The arguments are fixed words, never user input.
function run(args) {
  const r = spawnSync(['npm', ...args].join(' '), { cwd: cliDir, stdio: 'inherit', shell: true })
  if (r.status !== 0) process.exit(r.status ?? 1)
}

if (!existsSync(join(cliDir, 'node_modules', 'typescript'))) run(['ci'])
run(['run', 'build'])
