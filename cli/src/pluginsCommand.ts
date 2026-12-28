import { spawn } from 'child_process'
import { NO_GOOGLE_CLIENT, googleConnect, googleDisconnect, googleStatus, type GooglePluginId } from './google.js'
import { PLUGIN_NAMES, type ChatPluginId } from './pluginContext.js'
import { bold, cyan, dim, green, info, red, yellow } from './ui.js'
import { readPlugins, setPlugins, type PluginSwitch } from './workspace.js'

/**
 * `caspian plugins` — the CLI's side of the desktop app's Plugins drawer. Same switches
 * (~/.caspian/plugins.json) and the same Google connection (~/.caspian/google.json), so a
 * plugin set up in either works in both — in requests and in background tasks.
 */

export const PLUGINS_HELP = `${bold('caspian plugins')} — what requests can read (shared with the desktop app)

  caspian plugins                       list them, on or off
  caspian plugins connect <plugin>      sign in with Google (calendar, gmail) and turn it on
  caspian plugins enable|disable <plugin>   calendar, gmail, chrome, camera
  caspian plugins disconnect            sign out of Google (turns calendar and gmail off)

Requests about your schedule or email read them when they're on; a request that needs one
that isn't connected offers to connect it.`

const ALIASES: Record<string, PluginSwitch> = {
  calendar: 'googleCalendar',
  'google-calendar': 'googleCalendar',
  googlecalendar: 'googleCalendar',
  gmail: 'gmail',
  mail: 'gmail',
  email: 'gmail',
  chrome: 'chrome',
  camera: 'camera'
}

export function parsePlugin(word: string): PluginSwitch | null {
  return ALIASES[word.trim().toLowerCase()] ?? null
}

const NAMES: Record<PluginSwitch, string> = { ...PLUGIN_NAMES, camera: 'Camera' }

/** Opens `url` in the default browser; the link is printed too, for a machine without one. */
export function openBrowser(url: string): void {
  info(dim(`Opening your browser to sign in with Google. If it doesn't open, go to:\n${url}`))
  try {
    const child =
      process.platform === 'win32'
        ? spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    /* the printed link is enough */
  }
}

/** Connects (if needed) and turns on one plugin. Google plugins sign in in the browser. */
export async function connectPlugin(id: ChatPluginId | PluginSwitch): Promise<void> {
  if (id === 'googleCalendar' || id === 'gmail') {
    const st = await googleStatus()
    if (!st.configured) throw new Error(NO_GOOGLE_CLIENT)
    if (!(st.email && !st.needsReconnect && st.granted.includes(id))) {
      info(dim('Waiting for you to finish in the browser… (Ctrl+C cancels)'))
      const after = await googleConnect(id as GooglePluginId, { openUrl: openBrowser })
      info(`${green('✓')} Signed in to Google as ${bold(after.email ?? '')}.`)
    }
  }
  await setPlugins({ [id]: true })
  info(`${green('✓')} ${NAMES[id]} is on.`)
  if (id === 'chrome') info(dim('Chrome has to be started with --remote-debugging-port=9222 (and its own --user-data-dir) for Caspian to read a tab.'))
}

async function list(): Promise<string[]> {
  const p = await readPlugins()
  const g = await googleStatus()
  const google = (id: GooglePluginId): string =>
    !g.configured
      ? dim('add your own Google OAuth client first')
      : g.needsReconnect
        ? red(`sign-in expired — caspian plugins connect ${id === 'gmail' ? 'gmail' : 'calendar'}`)
        : g.email && g.granted.includes(id)
          ? cyan(`connected as ${g.email}`)
          : dim(`not connected — caspian plugins connect ${id === 'gmail' ? 'gmail' : 'calendar'}`)
  const on = (v: boolean | undefined): string => (v ? green('on ') : dim('off'))
  return [
    `${on(p.googleCalendar)} ${bold('Google Calendar')} ${google('googleCalendar')}`,
    `${on(p.gmail)} ${bold('Gmail')} ${google('gmail')}`,
    `${on(p.chrome)} ${bold('Chrome')} ${dim(p.chromeEndpoint)}`,
    `${on(p.camera)} ${bold('Camera')} ${dim('(desktop app only)')}`,
    '',
    dim('caspian plugins connect|enable|disable <plugin> · caspian plugins --help')
  ]
}

/** `caspian plugins …` (and `/plugins …` in a session) → exit code. */
export async function pluginsCommand(args: string[]): Promise<number> {
  const [sub, target] = args
  try {
    if (!sub) {
      for (const l of await list()) info(l)
      return 0
    }
    if (sub === '--help' || sub === '-h' || sub === 'help') {
      info(PLUGINS_HELP)
      return 0
    }
    if (sub === 'disconnect') {
      await googleDisconnect()
      await setPlugins({ googleCalendar: false, gmail: false })
      info(`${green('✓')} Signed out of Google. Google Calendar and Gmail are off.`)
      return 0
    }
    const id = target ? parsePlugin(target) : null
    if (!id) {
      info(PLUGINS_HELP)
      return 1
    }
    if (sub === 'connect' || sub === 'enable') {
      await connectPlugin(id)
      return 0
    }
    if (sub === 'disable') {
      await setPlugins({ [id]: false })
      info(`${NAMES[id]} is off.`)
      return 0
    }
    info(PLUGINS_HELP)
    return 1
  } catch (err) {
    info(red(err instanceof Error ? err.message : String(err)))
    return 1
  }
}

/** Before a request: the plugins it needs that aren't connected. Interactive — ask to connect
 *  each now (the CLI's version of the app's in-chat card); returns the ones still missing. */
export async function offerPlugins(missing: ChatPluginId[], interactiveAsk: (question: string) => Promise<boolean>): Promise<ChatPluginId[]> {
  const left: ChatPluginId[] = []
  for (const id of missing) {
    const why = id === 'gmail' ? 'read your inbox' : id === 'googleCalendar' ? 'see your calendar' : 'read your open Chrome tab'
    if (await interactiveAsk(`${PLUGIN_NAMES[id]} isn't connected. Connect it now so I can ${why}?`)) {
      try {
        await connectPlugin(id)
        continue
      } catch (err) {
        info(yellow(`! ${err instanceof Error ? err.message : String(err)}`))
      }
    }
    left.push(id)
  }
  return left
}
