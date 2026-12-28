// Runs the test files with CASPIAN_HOME pointed at a fresh temp folder, so nothing a test does
// (directly, or in a `caspian` it spawns) can reach the real ~/.caspian. Removed afterwards.
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

const home = mkdtempSync(path.join(tmpdir(), 'caspian-test-home-'))
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, CASPIAN_HOME: home, CASPIAN_TEST_HOME: home }
})
rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
process.exit(r.status ?? 1)
