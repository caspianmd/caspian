import { parseMissingTool } from '@shared/ipc'

/** A rejection from `ipcRenderer.invoke` arrives with the main-process message
 *  wrapped: `Error occurred in handler for 'channel': Error: <the real message>`, or in
 *  newer Electron `Error invoking remote method 'channel': Error: <the real message>`.
 *  Peel that off so the user sees the message the handler actually threw. */
export function ipcErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback
  let m = err.message
  const wrap = m.match(/^Error (?:occurred in handler for|invoking remote method) ['"][^'"]*['"]:\s*/)
  if (wrap) m = m.slice(wrap[0].length)
  m = m.replace(/^(?:Uncaught\s+)?Error:\s*/, '')
  return m.trim() || fallback
}

/** Surfaces a failed fire-and-forget vault operation (rename, move, delete) instead of
 *  letting it die as a silent unhandled rejection — the caller sees nothing happened
 *  and has no idea why unless this tells them. */
export function reportError(fallback: string) {
  return (err: unknown): void => {
    // A "tool not installed" tag is for components that render install help; a bare alert just shows the sentence.
    window.alert(parseMissingTool(ipcErrorMessage(err, fallback)).message)
  }
}
