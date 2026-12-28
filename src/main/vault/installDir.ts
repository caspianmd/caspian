import path from 'path'

/** The folder an update or uninstall replaces wholesale: the .app bundle on macOS, the folder
 *  holding the executable elsewhere. */
export function installDir(execPath: string, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  const dir = p.dirname(execPath)
  return platform === 'darwin' && /\.app\/Contents\/MacOS$/.test(dir) ? p.dirname(p.dirname(dir)) : dir
}

/** The Windows uninstaller (also run by every update) removes the install folder with everything
 *  in it, so a workbench must never live there. */
export function assertOutsideInstallDir(folder: string, execPath = process.execPath, platform: NodeJS.Platform = process.platform): void {
  const p = platform === 'win32' ? path.win32 : path.posix
  const root = installDir(execPath, platform)
  const rel = p.relative(root, p.resolve(folder))
  if (rel === '..' || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel)) return
  throw new Error(`Choose a folder outside ${root}: updating or uninstalling Caspian deletes everything in it.`)
}
