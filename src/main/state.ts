import type { BrowserWindow } from 'electron'
import { VaultManager } from './vault/vaultManager'
import { VaultWatcher } from './vault/watcher'
import { migrateLegacyLayout } from './vault/migrateLegacyLayout'
import { assertOutsideInstallDir } from './vault/installDir'
import { CanvasManager } from './canvas/canvasManager'
import { migrateCanvasTypesIntoVault } from './canvas/migrateCanvasTypes'
import { migrateVaultSidecars } from './canvas/sidecar'
import { setActiveVaultPath } from './resourcePaths'
import { stopAllBackends } from './canvas/backendProcess'
import { IPC } from '../../shared/ipc'

export class AppState {
  vault: VaultManager | null = null
  watcher: VaultWatcher | null = null
  /** The window dialogs (vault picker, etc.) are parented to. */
  mainWindow: BrowserWindow | null = null
  /** Every open window — a "new window" is just another one of these sharing this state. */
  windows: BrowserWindow[] = []

  /** Called after a vault finishes opening (any path — picker, last-opened,
   *  restore). Set by `main/index.ts`; used to kick the auto-backup check. */
  onVaultOpened: (() => void) | null = null

  constructor(readonly canvasManager: CanvasManager) {}

  async openVault(vaultPath: string): Promise<void> {
    assertOutsideInstallDir(vaultPath)
    await this.closeVault()
    const vault = new VaultManager(vaultPath)
    await vault.init()
    await migrateLegacyLayout(vault)
    await migrateCanvasTypesIntoVault(vault)
    await migrateVaultSidecars(vaultPath)
    // User canvas types live inside the vault — point the canvas roots at this one.
    setActiveVaultPath(vaultPath)
    await this.canvasManager.load()
    await this.canvasManager.loadApprovals(vault)
    this.vault = vault

    const watcher = new VaultWatcher(vaultPath, () => {
      void this.rescanAndBroadcast()
    })
    watcher.start()
    this.watcher = watcher

    this.onVaultOpened?.()
  }

  async closeVault(): Promise<void> {
    await this.watcher?.stop()
    this.watcher = null
    this.vault = null
    // Stop all backend processes when vault closes
    await stopAllBackends(this)
    setActiveVaultPath(null)
    await this.canvasManager.load()
  }

  /** Windows won't let you rename/delete a directory that chokidar has an active watch
   *  handle open on (or a file inside it) — EPERM, every time, not just transiently.
   *  Since every mutation that goes through here already rescans + broadcasts itself
   *  afterward, the watcher was only ever needed to catch changes from *outside* the
   *  app anyway — pausing it for the moment our own rename/delete needs is safe. */
  async withoutWatcher<T>(fn: () => Promise<T>): Promise<T> {
    const watcher = this.watcher
    await watcher?.stop()
    try {
      return await fn()
    } finally {
      watcher?.start()
    }
  }

  /** Tells every window the folder changed on disk, so they re-list folders/files. */
  async rescanAndBroadcast(): Promise<void> {
    if (!this.vault) return
    for (const win of this.windows) {
      if (!win.isDestroyed()) win.webContents.send(IPC.onVaultChanged)
    }
  }
}
