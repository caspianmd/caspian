import { spawn } from 'child_process'

/**
 * A desktop notification when a background task ends — with what the OS already has: a
 * PowerShell toast on Windows, osascript on macOS, notify-send on Linux. Best-effort: when none
 * of them works, the run's record and log still say how it went. The text reaches the
 * PowerShell and AppleScript snippets through the environment, never inside the script, so
 * nothing in it is ever run; notify-send takes it as plain arguments (no shell).
 */

const WIN_TOAST = [
  '$ErrorActionPreference = "Stop"',
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$x.LoadXml("<toast><visual><binding template=""ToastGeneric""><text/><text/></binding></visual></toast>")',
  '$t = $x.GetElementsByTagName("text")',
  '$t.Item(0).AppendChild($x.CreateTextNode($env:CASPIAN_NOTIFY_TITLE)) | Out-Null',
  '$t.Item(1).AppendChild($x.CreateTextNode($env:CASPIAN_NOTIFY_BODY)) | Out-Null',
  // PowerShell's own app id: toasts need a registered one, and this one always is.
  '$id = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe"',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))'
].join('; ')

const MAC_NOTE = 'display notification (system attribute "CASPIAN_NOTIFY_BODY") with title (system attribute "CASPIAN_NOTIFY_TITLE")'

/** The command that shows it on `platform` (the texts themselves go in the environment). */
export function notifyCommand(title: string, body: string, platform = process.platform): { cmd: string; args: string[] } {
  if (platform === 'win32') return { cmd: 'powershell', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WIN_TOAST] }
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', MAC_NOTE] }
  return { cmd: 'notify-send', args: ['--app-name=Caspian', '--', title, body] }
}

export function notify(title: string, body: string, timeoutMs = 15_000): Promise<boolean> {
  const [t, b] = [title.slice(0, 120), body.slice(0, 300)]
  const { cmd, args } = notifyCommand(t, b)
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, CASPIAN_NOTIFY_TITLE: t, CASPIAN_NOTIFY_BODY: b }, stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })
}
