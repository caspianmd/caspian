// Runs the development build beside an installed Caspian, with its own data folder
// ("Caspian Dev": installed project types, settings, sign-in), so trying unreleased
// features never touches the installed app's projects. Override with CASPIAN_USER_DATA.
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const base =
  process.platform === 'win32'
    ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'))
const userData = process.env.CASPIAN_USER_DATA ?? join(base, 'Caspian Dev')
console.log(`Caspian dev build, data folder: ${userData}`)
const child = spawn('npm', ['run', 'dev'], { stdio: 'inherit', shell: true, env: { ...process.env, CASPIAN_USER_DATA: userData } })
child.on('exit', (code) => process.exit(code ?? 0))
