import { randomUUID } from 'node:crypto'
import { chargedText, estimateCostText } from '../../../cli/src/hostedEstimate.js'
import { meterRunCost } from '../canvas/runCost'
import { assertOutsideInstallDir } from '../vault/installDir'
import { openrouterKeySource, saveOpenrouterKey } from '../../../cli/src/openrouter.js'
import { commitImport, copyImportLinks, importLibrary, importedItems, listImports, prepareImport, previewImport, renderImportedItem } from '../../../cli/src/imports/store.js'
import type { ImportItem } from '../../../cli/src/imports/types.js'
import { searchOpenRouter } from '../../../cli/src/openrouterCatalog.js'
import { makeImage, mediaSlug, pickMediaModel, secondsFor, startVideo, waitForVideo, type MediaRequest } from '../../../cli/src/mediaGen.js'
import { writeArtefactBytes } from '../canvas/artefacts'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import {
  IPC,
  LOCAL_AGENTS,
  type AiModelOverride,
  type OpenRouterSearchResult,
  type CopilotMediaJob,
  type RouteTier,
  type CopilotArtefact,
  type AppPrefs,
  type CanvasContextInfo,
  type CliTaskAction,
  type CliTaskAddInput,
  type CopilotChatMessage,
  type LocalAgentStatus,
  type LocalAgentId,
  type DatabaseInfo,
  type ProjectSettings,
  type CanvasBuildEstimate,
  type CanvasDesignImage,
  type CanvasChatFile,
  type DesignStartOpts,
  type CanvasPick,
  type RestoreMode,
  type VaultSettings
} from '../../../shared/ipc'
import type { AppState } from '../state'
import { readAppSettings, readAppPrefs, readTokenUsage, recordVaultOpened, writeAppPrefs } from '../appSettings'
import { checkForUpdates, installUpdate } from '../updater'
import { getCliStatus } from '../cliInstall'
import { draftDescription, listCliDrafts, removeCliDraft } from '../cliDrafts'
import { applyCopilotTask, cliTaskAction, cliTaskAdd, cliTaskLog, listCliTasks, promoteDraftTasks } from '../cliTasks'
import { dispatchBridgeCall } from '../canvas/bridgeDispatch'
import { buildRouteOptions } from '../canvas/routeOptions'
import { artefactAbsForOpen, artefactPreview, writeArtefacts } from '../canvas/artefacts'
import { importAsset, type AssetKind } from '../canvas/assets'
import { installCanvasFromFolder } from '../canvas/customCanvas'
import { userCanvasesRoot } from '../resourcePaths'
import { addInstance, listInstances, removeInstance, renameInstance, type CanvasInstanceRecord } from '../canvas/instances'
import { duplicateCanvasInstance } from '../canvas/duplicateCanvas'
import { canvasFolderAbs, uniqueCanvasSlug } from '../canvas/canvasPaths'
import { buildCanvasUrl } from '../canvas/canvasUrl'
import {
  copyProjectSettings,
  deleteProjectSettings,
  getProjectSettings,
  renameProjectSettings,
  setProjectSettings
} from '../canvas/projectSettings'
import { usersAccess } from '../canvas/registrationAccess'
import { currentPage, pageSummaries } from '../canvas/pages'
import {
  deleteUser,
  endSession,
  endSessionsFor,
  readDatabase,
  renameSession,
  sessionUser,
  setSessionListener,
  toPublicUser
} from '../canvas/userDatabase'
import { deleteSpaceAsOwner, readSpaces } from '../canvas/spaces'
import { isLocalAgentInstalled, modelCatalog, usableLocalAgents } from '../canvas/localAgents'
import { readModelAccess, writeModelAccess, type ModelAccess } from '../../../cli/src/modelAccess.js'
import { cancelOpenSource, checkOpenSource, deleteOpenSource, openSourceStates, setupOpenSource } from '../canvas/openSource'
import { localToolUsage } from '../canvas/planLimits'
import type { VaultManager } from '../vault/vaultManager'
import { writeSidecar } from '../canvas/sidecar'
import { checkEmbeddable, fetchCachedHtml } from '../canvas/webpage'
import { chromePageContext } from '../plugins'
import { googleConnect, googleDisconnect, googleSetClient, googleStatus } from '../google'
import type { GooglePluginId } from '../../../shared/ipc'
import { deleteSkillLocal, listSkillsLocal, saveSkillLocal } from '../caspianWorkspace'
import { setCameraPluginEnabled } from '../canvas/cameraPermission'
import { backendStatus, startBackend, stopBackend, stopBackendByUser } from '../canvas/backendProcess'
import * as gitBackup from '../canvas/gitBackup'
import { captureCanvasThumbnail, thumbnailUrlFor } from '../canvas/thumbnail'
import {
  askAboutCanvas,
  cancelCopilotTurn,
  cancelCurrentDesign,
  cancellableCopilotTurn,
  designCanvasFromPrompt,
  enhanceCanvasPrompt,
  estimateDesignFromPromptCost,
  estimateReviseFromPromptCost,
  refineCopilotMessage,
  summarizeForCopilot,
  nameProjectFromPrompt,
  answerDataQuestion,
  estimateDataAnswerCost,
  forkBundledCanvas,
  refreshContextSummary,
  reviseCanvasFromPrompt,
  missingPlugins
} from '../canvas/designCanvas'
import { appendCopilotMessage, importCopilotConversation, readCopilotChat, updateCopilotMessage } from '../canvas/copilotChat'
import { applyDataChange, getDataHistory, restoreDataVersion } from '../canvas/dataHistory'
import {
  deleteVersionsFrom,
  getVersionsInfo,
  resolveCandidate,
  setCurrentVersion
} from '../canvas/canvasVersions'
import {
  contextStatus,
  ensureContextText,
  hashText,
  recordCanvasEvent,
  saveContextText,
  validateContext
} from '../canvas/canvasContext'
import { beginContextBusy, isContextBusy, withContextBusy } from '../canvas/contextLock'
import { discardPreparedRepo, getPreparedRepo, prepareRepo } from '../canvas/repoClone'
import { checkRepoRequirements } from '../canvas/repoRequirements'
import { logEvent } from '../debugLog'
import { renameWithRetry } from '../vault/vaultManager'
import { HOST_API_VERSION } from '../../../shared/types'
import type { BridgeMethod, InstalledCanvas, VaultInfo } from '../../../shared/types'
import { canvasFolderName } from '../../../shared/canvasId'
import type { CreateWindowOptions } from '../window'

/** Every installed canvas (bare type or instance) owns a top-level vault folder — load-bearing
 *  (the canvas's visible data lives there), so it isn't deletable, renameable, or movable
 *  via the UI. Computed fresh per call
 *  since the canvas/instance list can change at runtime. */
async function reservedRootFolders(state: AppState): Promise<Set<string>> {
  const names = state.canvasManager.list().map((m) => m.id)
  if (state.vault) {
    const instances = await listInstances(state.vault)
    names.push(...instances.map((r) => r.id))
  }
  const reserved = new Set<string>()
  for (const id of names) {
    const folder = canvasFolderName(id)
    reserved.add(folder)
  }
  return reserved
}

/** Reconstructs the InstalledCanvas shape the renderer already knows how to display,
 *  using the instance's own title/description in place of the underlying type's. An
 *  instance IS just another InstalledCanvas as far as the renderer is concerned — its
 *  `manifest.id` is the composite id that routes storage/approval via
 *  CanvasManager's typeIdOf(). */
/** Reconstructs the InstalledCanvas shape the renderer already knows how to display,
 *  using the instance's own title/description in place of the underlying type's. An
 *  instance IS just another InstalledCanvas as far as the renderer is concerned — its
 *  `manifest.id` is the composite id that routes storage/approval via
 *  CanvasManager's typeIdOf(). */
export async function toInstanceView(state: AppState, record: CanvasInstanceRecord): Promise<InstalledCanvas | null> {
  // The instance's own renderer fork (if it has been changed with AI) wins over the
  // shared canvas type — that's where any AI edits and added capabilities live.
  const typeManifest = state.canvasManager.getManifest(record.id) ?? state.canvasManager.getManifest(record.typeId)
  if (!typeManifest) {
    // The type this project was built on is gone (its canvas.json/dist folder is
    // missing from the vault's .caspian/canvas-types — e.g. deleted by hand, or never
    // moved over from the old per-machine folder). Surface it as a visibly broken
    // card instead of quietly vanishing from "select project".
    return {
      manifest: {
        id: record.id,
        name: record.title,
        version: '0.0.0',
        author: '',
        apiVersion: HOST_API_VERSION,
        renderer: '',
        description: record.description,
        schema: {},
        capabilities: []
      },
      entryUrl: '',
      approvedCapabilities: [],
      missingType: true
    }
  }
  // A screenshot captured from the live canvas (any type) is the real preview; an
  // image-anchor with no capture yet still falls back to its own source image; every
  // other type with no capture yet shows a type icon on the card.
  const captured = await thumbnailUrlFor(state.vault, record.id)
  const thumbnailUrl =
    captured ??
    (record.typeId === 'image-anchor' && record.assetId
      ? buildCanvasUrl(record.id, `/__assets__/${record.assetId}`)
      : null)
  return {
    manifest: {
      ...typeManifest,
      id: record.id,
      name: record.title,
      description: record.description || typeManifest.description
    },
    entryUrl: buildCanvasUrl(record.id, typeManifest.renderer),
    approvedCapabilities: state.canvasManager.getApprovedCapabilities(record.id),
    thumbnailUrl,
    userRegistration: state.vault ? (await getProjectSettings(state.vault, record.id)).userRegistration : false,
    // Every instance can be changed with AI: user-owned ones in place, a built-in
    // one via a per-instance renderer fork created on the first change.
    revisable: record.id.includes('__')
  }
}

function vaultInfo(vaultPath: string): VaultInfo {
  return { path: vaultPath, name: path.basename(vaultPath) }
}

/** Canvas types whose instances are seeded from a user-picked file, and which asset
 *  kind's file-picker filter to use for that pick — see `assets.ts#ASSET_KIND_CONFIG`. */
const FILE_SEED_KIND: Record<string, AssetKind> = {
  'image-anchor': 'image',
  'model-viewer': 'model'
}

export function registerIpcHandlers(
  state: AppState,
  spawnWindow: (opts?: CreateWindowOptions) => BrowserWindow
): void {
  ipcMain.handle(IPC.vaultPickAndOpen, async () => {
    const result = await dialog.showOpenDialog(state.mainWindow!, {
      title: 'Choose or create a folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const vaultPath = result.filePaths[0]
    try {
      assertOutsideInstallDir(vaultPath)
    } catch (err) {
      await dialog.showMessageBox(state.mainWindow!, { type: 'warning', message: (err as Error).message })
      return null
    }
    await state.openVault(vaultPath)
    await recordVaultOpened(vaultPath)
    return vaultInfo(vaultPath)
  })

  ipcMain.handle(IPC.vaultCreateNew, async (_e, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Folder name cannot be empty.')
    if (/[\\/:*?"<>|]/.test(trimmed)) throw new Error('Folder name contains invalid characters.')

    const result = await dialog.showOpenDialog(state.mainWindow!, {
      title: `Choose a location for "${trimmed}"`,
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null

    const vaultPath = path.join(result.filePaths[0], trimmed)
    try {
      await fs.access(vaultPath)
      throw new Error(`A folder named "${trimmed}" already exists there.`)
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('A folder named')) throw err
      // ENOENT from fs.access means the path is free — fall through and create it.
    }

    assertOutsideInstallDir(vaultPath)
    await fs.mkdir(vaultPath, { recursive: true })
    await state.openVault(vaultPath)
    await recordVaultOpened(vaultPath)
    return vaultInfo(vaultPath)
  })

  ipcMain.handle(IPC.vaultOpenLast, async () => {
    const settings = await readAppSettings()
    if (!settings.lastVaultPath) return null
    try {
      await state.openVault(settings.lastVaultPath)
      await recordVaultOpened(settings.lastVaultPath)
      return vaultInfo(settings.lastVaultPath)
    } catch {
      return null
    }
  })

  ipcMain.handle(IPC.vaultOpenPath, async (_e, vaultPath: string) => {
    try {
      await state.openVault(vaultPath)
      await recordVaultOpened(vaultPath)
      return vaultInfo(vaultPath)
    } catch {
      return null
    }
  })

  ipcMain.handle(IPC.vaultGetCurrent, async () => {
    return state.vault ? vaultInfo(state.vault.vaultPath) : null
  })

  ipcMain.handle(IPC.vaultListRecent, async () => {
    const settings = await readAppSettings()
    const paths = settings.recentVaultPaths ?? []
    const existing: VaultInfo[] = []
    for (const p of paths) {
      try {
        await fs.access(p)
        existing.push(vaultInfo(p))
      } catch {
        /* vault folder no longer exists — drop it from the list silently */
      }
    }
    return existing
  })

  ipcMain.handle(IPC.vaultClose, async () => {
    await state.closeVault()
  })

  ipcMain.handle(IPC.vaultListFolders, async () => {
    return (await state.vault?.listFolders()) ?? []
  })

  ipcMain.handle(IPC.vaultListCodeFiles, async () => {
    return (await state.vault?.listCodeFiles()) ?? []
  })

  ipcMain.handle(IPC.vaultReadCodeFile, async (_e, relPath: string) => {
    return (await state.vault?.readCodeFile(relPath)) ?? null
  })

  ipcMain.handle(IPC.vaultWriteCodeFile, async (_e, relPath: string, content: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    await state.vault.writeCodeFile(relPath, content)
  })

  ipcMain.handle(IPC.vaultGetSettings, async () => {
    return (await state.vault?.readJson<VaultSettings>('settings.json', {})) ?? {}
  })

  ipcMain.handle(IPC.vaultSetSettings, async (_e, patch: Partial<VaultSettings>) => {
    if (!state.vault) return {}
    const current = await state.vault.readJson<VaultSettings>('settings.json', {})
    const next = { ...current, ...patch }
    await state.vault.writeJson('settings.json', next)
    return next
  })

  ipcMain.handle(IPC.vaultCreateFolder, async (_e, relPath: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    await state.vault.createFolder(relPath)
    await state.rescanAndBroadcast()
  })

  ipcMain.handle(IPC.vaultMovePath, async (_e, fromRelPath: string, toRelPath: string, isFolder: boolean) => {
    if (!state.vault) throw new Error('No folder is open.')
    if (isFolder && (await reservedRootFolders(state)).has(fromRelPath)) {
      throw new Error(`"${fromRelPath}" is a reserved folder and can't be renamed or moved.`)
    }
    // Windows refuses to rename a path the vault watcher has an active handle on.
    await state.withoutWatcher(() => state.vault!.movePath(fromRelPath, toRelPath))
    await state.rescanAndBroadcast()
  })

  ipcMain.handle(IPC.vaultDeleteFolder, async (_e, relPath: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    if ((await reservedRootFolders(state)).has(relPath)) {
      throw new Error(`"${relPath}" is a reserved folder and can't be deleted.`)
    }
    await state.withoutWatcher(() => state.vault!.deleteFolder(relPath))
    await state.rescanAndBroadcast()
  })

  ipcMain.handle(IPC.canvasList, async () => {
    return state.canvasManager
      .list()
      .map((m) => state.canvasManager.toInstalledCanvas(m.id))
      .filter((c): c is NonNullable<typeof c> => c !== null)
  })

  ipcMain.handle(IPC.canvasApprove, async (_e, id: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    await state.canvasManager.approve(id, state.vault)
  })

  ipcMain.handle(IPC.canvasRevoke, async (_e, id: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    await state.canvasManager.revoke(id, state.vault)
  })

  ipcMain.handle(IPC.canvasBridgeCall, async (_e, canvasId: string, method: BridgeMethod, params: unknown) => {
    return dispatchBridgeCall(state, canvasId, method, params)
  })

  ipcMain.handle(IPC.canvasInstanceList, async () => {
    if (!state.vault) return []
    const records = await listInstances(state.vault)
    const views = await Promise.all(records.map((r) => toInstanceView(state, r)))
    return views.filter((c): c is InstalledCanvas => c !== null)
  })

  ipcMain.handle(
    IPC.canvasInstanceCreate,
    async (
      _e,
      typeId: string,
      title: string,
      description: string,
      opts?: {
        url?: string
        cache?: boolean
        mapView?: { center: { lat: number; lng: number }; zoom: number }
        userRegistration?: boolean
      }
    ) => {
      if (!state.vault) throw new Error('No folder is open.')
      const typeManifest = state.canvasManager.getManifest(typeId)
      if (!typeManifest) throw new Error(`Unknown project type "${typeId}".`)

      const trimmedTitle = title.trim()
      if (!trimmedTitle) throw new Error('Title cannot be empty.')

      const slug = await uniqueCanvasSlug(state.vault, trimmedTitle)
      const instanceId = `${typeId}__${slug}`

      let assetId: string | undefined
      let sidecarData: unknown

      if (typeId === 'map') {
        // No upload — the create modal's own map picker already lets the user choose
        // where it opens by default; falls back to a whole-world view if that's somehow
        // missing (opts is a loose, caller-supplied shape).
        sidecarData = { center: opts?.mapView?.center ?? { lat: 20, lng: 0 }, zoom: opts?.mapView?.zoom ?? 2, pins: {} }
      } else if (typeId === 'webpage') {
        const url = opts?.url?.trim()
        if (!url) throw new Error('A URL is required.')
        const check = await checkEmbeddable(url)
        if (!check.ok) throw new Error(check.reason ?? 'This site can\'t be embedded.')

        const cached = !!opts?.cache
        if (cached) {
          const html = await fetchCachedHtml(url)
          // Written under assets/ (not the canvas folder directly) so the existing
          // asset.url bridge method / canvas://…/__assets__/ serving path can reach it —
          // same mechanism image-anchor and model-viewer already use for their files.
          const dir = path.join(canvasFolderAbs(state.vault, instanceId), 'assets')
          await fs.mkdir(dir, { recursive: true })
          await fs.writeFile(path.join(dir, 'page.html'), html, 'utf-8')
        }
        sidecarData = { url, cached, pins: {}, regions: {} }
      } else if (typeId in FILE_SEED_KIND) {
        // File-backed kinds (image/model plus every domain canvas that starts from an
        // imported document) all share the same "pick a file, copy it in" flow — only
        // which file-picker filter to use differs, looked up by typeId.
        if (!state.mainWindow) throw new Error('No folder is open.')
        const imported = await importAsset(state.mainWindow, state.vault, instanceId, FILE_SEED_KIND[typeId])
        if (!imported) return null
        assetId = imported.assetId
        sidecarData = { assetId, pins: {} }
      } else {
        // Every other known type needs no upload at creation time — bundled ones that do
        // their own setup on first open (Maritime Map asks for an API key itself) and any
        // custom canvas installed via canvasTypeInstallFromFolder alike — so they all start
        // from the same empty seed Map does.
        sidecarData = { pins: {} }
      }

      const record: CanvasInstanceRecord = {
        id: instanceId,
        typeId,
        title: trimmedTitle,
        description: description.trim(),
        assetId,
        createdAt: new Date().toISOString()
      }
      await addInstance(state.vault, record)
      // "User registration" is checked by default in Create a new project.
      await setProjectSettings(state.vault, instanceId, { userRegistration: opts?.userRegistration !== false })
      // Seed the sidecar now so the canvas opens straight onto the file/site/view the
      // user just set up, instead of an empty "load one" state.
      await writeSidecar(state.vault, instanceId, sidecarData)

      return await toInstanceView(state, record)
    }
  )

  ipcMain.handle(IPC.canvasProjectCreateBlank, async (_e, excludeCanvasId?: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    const typeId = 'blank-project'
    const typeManifest = state.canvasManager.getManifest(typeId)
    if (!typeManifest) throw new Error('The blank project template is missing. Restart or reinstall Caspian.')
    const instances = await listInstances(state.vault)
    const untouchedProjects = instances
      .filter((record) => record.id !== excludeCanvasId && record.typeId === typeId && /^New Project \d+$/i.test(record.title))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    for (const record of untouchedProjects) {
      const dir = state.canvasManager.sourceDirFor(record.id)
      if (!dir) continue
      const [chat, versions] = await Promise.all([readCopilotChat(dir), getVersionsInfo(dir)])
      const hasUserMessages = chat.some((message) => message.role === 'user')
      const hasBuiltAnything = versions.count > 1 || versions.candidate !== null
      if (!hasUserMessages && !hasBuiltAnything) {
        const existing = await toInstanceView(state, record)
        if (existing) return existing
      }
    }
    const existingNumbers = instances.flatMap((record) => {
      const match = record.title.match(/^New Project (\d+)$/i)
      return match ? [Number(match[1])] : []
    })
    const title = `New Project ${Math.max(0, ...existingNumbers) + 1}`
    const slug = await uniqueCanvasSlug(state.vault, title)
    const id = `${typeId}__${slug}`
    const record: CanvasInstanceRecord = { id, typeId, title, description: '', createdAt: new Date().toISOString() }
    await addInstance(state.vault, record)
    await setProjectSettings(state.vault, id, { userRegistration: false })
    await writeSidecar(state.vault, id, { pins: {} })
    const typeDir = state.canvasManager.sourceDirFor(typeId)
    if (!typeDir) throw new Error('The blank project template is missing from Caspian.')
    await forkBundledCanvas(id, typeDir, typeManifest)
    await state.canvasManager.load()
    return (await toInstanceView(state, record))!
  })

  ipcMain.handle(IPC.canvasInstanceRename, async (_e, id: string, title: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    const trimmedTitle = title.trim()
    if (!trimmedTitle) throw new Error('Title cannot be empty.')

    const instances = await listInstances(state.vault)
    const record = instances.find((r) => r.id === id)
    if (!record) throw new Error(`Unknown project instance "${id}".`)

    const oldImportTarget = state.canvasManager.sourceDirFor(id)
    const oldFolderName = canvasFolderName(id)
    const newFolderName = await uniqueCanvasSlug(state.vault, trimmedTitle, oldFolderName)
    const newId = newFolderName === oldFolderName ? id : `${record.typeId}__${newFolderName}`

    if (newId !== id) {
      // Stop backend process before renaming the folder — it respawns lazily
      // under the new path on the next backend.call.
      await stopBackend(state, id)

      // Windows refuses to rename a path the vault watcher has an active handle on.
      await state.withoutWatcher(() => renameWithRetry(canvasFolderAbs(state.vault!, id), canvasFolderAbs(state.vault!, newId)))
    }

    if (newId !== id) {
      await state.canvasManager.renameFork(id, newId)
      const newImportTarget = state.canvasManager.sourceDirFor(newId)
      if (oldImportTarget && newImportTarget) await copyImportLinks(oldImportTarget, newImportTarget)
      await renameProjectSettings(state.vault, id, newId)
      renameSession(id, newId)
    }
    const updated = await renameInstance(state.vault, id, newId, trimmedTitle)
    await state.rescanAndBroadcast()
    return await toInstanceView(state, updated)
  })

  ipcMain.handle(IPC.canvasInstanceDelete, async (_e, id: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    // Stop backend process before deleting the folder — killing first avoids
    // Windows EBUSY on a db file the child still holds open.
    await stopBackend(state, id)
    // Trashes the whole folder — sidecar, assets and data — in
    // one move, same as any other folder delete; not a special canvas-only code path.
    await state.withoutWatcher(() => state.vault!.deleteFolder(canvasFolderName(id)))
    await removeInstance(state.vault, id)
    await state.canvasManager.deleteFork(id)
    await deleteProjectSettings(state.vault, id)
    endSession(id)
    await state.rescanAndBroadcast()
  })

  ipcMain.handle(IPC.canvasInstanceDuplicate, async (_e, id: string) => {
    const record = await duplicateCanvasInstance(state, id)
    if (state.vault) {
      await copyProjectSettings(state.vault, id, record.id)
    }
    return await toInstanceView(state, record)
  })

  ipcMain.handle(IPC.canvasTypeInstallFromFolder, async () => {
    if (!state.mainWindow) throw new Error('No window available.')
    return installCanvasFromFolder(state.mainWindow, state.canvasManager, userCanvasesRoot())
  })

  ipcMain.handle(
    IPC.canvasEnhancePrompt,
    async (_e, title: string, description: string, apiUrl?: string, images?: CanvasDesignImage[]) => {
      const prompt = await enhanceCanvasPrompt({ title, description, apiUrl, images })
      return { prompt }
    }
  )

  ipcMain.handle(
    IPC.canvasEstimateDesignFromPrompt,
    async (_e, title: string, description: string, apiUrl?: string, modelOverride?: AiModelOverride, repoTempId?: string) => {
      return estimateDesignFromPromptCost(title, description, apiUrl, modelOverride, repoTempId)
    }
  )

  ipcMain.handle(IPC.canvasPrepareRepo, async (_e, url: string) => prepareRepo(url))
  ipcMain.handle(IPC.canvasRecheckRepo, async (_e, tempId: string) => {
    const repo = getPreparedRepo(tempId)
    if (!repo) throw new Error('That repository is no longer available. Go back and clone it again.')
    return checkRepoRequirements(repo.dir)
  })
  ipcMain.handle(IPC.canvasDiscardRepo, async (_e, tempId: string) => discardPreparedRepo(tempId))

  ipcMain.handle(
    IPC.canvasDesignFromPrompt,
    async (
      e,
      title: string,
      description: string,
      apiUrl?: string,
      images?: CanvasDesignImage[],
      opts?: DesignStartOpts & { modelOverride?: AiModelOverride }
    ) => {
      const emit = (p: unknown): void => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.onCanvasDesignProgress, p)
      }
      logEvent('BUILD start', `"${title}"${opts?.repo ? ` from repo ${opts.repo.tempId}` : ''}`)
      let record: Awaited<ReturnType<typeof designCanvasFromPrompt>>
      let charged: { costUsd?: number; estimate: CanvasBuildEstimate | null }
      try {
        const estimate = await estimateDesignFromPromptCost(title, description, apiUrl, opts?.modelOverride, opts?.repo?.tempId).catch(() => null)
        const run = await meterRunCost(() => designCanvasFromPrompt(state, title, description, emit, apiUrl, images, opts))
        record = run.result
        charged = { costUsd: run.costUsd, estimate }
      } catch (err) {
        logEvent(`BUILD FAILED "${title}"`, err)
        throw err
      }
      logEvent('BUILD done', `"${title}" -> ${record.id}`)
      void postCopilotSummary(record.id, { kind: 'created', title, description })
        .then(() => postRunCost(record.id, 'build', charged.costUsd, charged.estimate))
      return await toInstanceView(state, record)
    }
  )

  ipcMain.handle(IPC.canvasBackendStatus, (_e, canvasId: string) => backendStatus(canvasId))

  ipcMain.handle(IPC.canvasBackendStart, async (_e, canvasId: string) => {
    // A backend is unsandboxed code: like a page's own backend.call, starting it needs the user's approval.
    if (!state.canvasManager.getManifest(canvasId)?.capabilities.includes('backend')) {
      throw new Error('This project has no backend.')
    }
    if (!state.canvasManager.getApprovedCapabilities(canvasId).includes('backend')) {
      throw new Error("Approve this project's backend first: open the project and confirm the prompt.")
    }
    await startBackend(state, canvasId)
  })

  ipcMain.handle(IPC.canvasBackendStop, async (_e, canvasId: string) => {
    await stopBackendByUser(state, canvasId)
  })

  ipcMain.handle(IPC.canvasCancelDesign, async () => {
    cancelCurrentDesign()
  })

  ipcMain.handle(IPC.canvasEstimateReviseFromPrompt, async (_e, canvasId: string, instruction: string, modelOverride?: AiModelOverride) => {
    return estimateReviseFromPromptCost(state, canvasId, instruction, modelOverride)
  })

  ipcMain.handle(IPC.canvasArtefactPreview, async (_e, canvasId: string, relPath: string) => {
    if (!state.vault) return { kind: 'missing' }
    return artefactPreview(state.vault, canvasId, relPath)
  })

  ipcMain.handle(IPC.canvasArtefactOpen, async (_e, canvasId: string, relPath: string, how: 'open' | 'reveal') => {
    if (!state.vault) throw new Error('No folder is open.')
    const abs = await artefactAbsForOpen(state.vault, canvasId, relPath)
    if (how === 'reveal') shell.showItemInFolder(abs)
    else {
      const failed = await shell.openPath(abs)
      if (failed) throw new Error(failed)
    }
  })

  ipcMain.handle(IPC.canvasBuildRouteOptions, async (_e, canvasId: string, instruction: string, suggestedTier?: RouteTier) => {
    return buildRouteOptions(state, canvasId, instruction, suggestedTier)
  })

  ipcMain.handle(
    IPC.canvasReviseFromPrompt,
    async (e, canvasId: string, instruction: string, opts?: { refinePrompt?: boolean; modelOverride?: AiModelOverride; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }) => {
      const emit = (p: unknown): void => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.onCanvasDesignProgress, p)
      }
      // Read-only Context tab for as long as the model works on this project.
      logEvent('REVISE start', `${canvasId}: ${instruction.slice(0, 200)}`)
      try {
        const estimate = await estimateReviseFromPromptCost(state, canvasId, instruction, opts?.modelOverride).catch(() => null)
        const { costUsd } = await meterRunCost(() => withContextBusy(state, canvasId, () => reviseCanvasFromPrompt(state, canvasId, instruction, emit, opts)))
        await postRunCost(canvasId, 'change', costUsd, estimate)
      } catch (err) {
        logEvent(`REVISE FAILED ${canvasId}`, err)
        throw err
      }
      logEvent('REVISE done', canvasId)
    }
  )

  const namingProjects = new Set<string>()
  async function autoNameProject(canvasId: string, prompt: string): Promise<void> {
    const vault = state.vault
    if (!vault || namingProjects.has(canvasId)) return
    namingProjects.add(canvasId)
    try {
      const record = (await listInstances(vault)).find((r) => r.id === canvasId)
      const dir = state.canvasManager.sourceDirFor(canvasId)
      if (!record || record.typeId !== 'blank-project' || !/^New Project \d+$/i.test(record.title) || !dir) return
      if ((await readCopilotChat(dir)).some((m) => m.role === 'user')) return
      const title = await nameProjectFromPrompt(prompt)
      if (!title || state.vault !== vault) return
      // A manual rename or deletion while the model ran always wins. Keep the id/folder
      // stable: Copilot and pending proposals may still be using them.
      const current = (await listInstances(vault)).find((r) => r.id === canvasId)
      if (!current || current.title !== record.title) return
      await renameInstance(vault, canvasId, canvasId, title)
      await state.rescanAndBroadcast()
    } catch (err) {
      console.warn('[caspian] could not save the project name:', err)
    } finally {
      namingProjects.delete(canvasId)
    }
  }

  ipcMain.handle(IPC.canvasCopilotChatGet, async (_e, canvasId: string) => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir) return []
    const chat = await readCopilotChat(dir)
    // A video still being made when the app last closed: pick its job back up.
    for (const m of chat) if (m.kind === 'media' && m.media?.status === 'working' && m.media.jobId) watchVideo(canvasId, m.id)
    return chat
  })

  /** Makes a picture for a chat turn and saves it in the project's Artefacts/ folder. */
  async function makeChatImage(canvasId: string, req: MediaRequest & { file?: string }, signal?: AbortSignal): Promise<{ artefact?: CopilotArtefact; error?: string }> {
    try {
      if (!state.vault) throw new Error('no folder is open')
      const model = pickMediaModel('image')
      const [file] = await makeImage({ model: model.id, prompt: req.prompt, aspectRatio: req.aspectRatio, signal })
      const artefact = await writeArtefactBytes(state.vault, canvasId, req.file || `images/${mediaSlug(req.prompt)}`, file.bytes, file.ext)
      return { artefact }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  const chatChanged = (canvasId: string): void => {
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(IPC.onCopilotChatChanged, { canvasId })
  }

  /** Videos being waited on, by chat turn — so reopening the chat doesn't start a second wait. */
  const watchingVideos = new Set<string>()

  /** Waits for a turn's video job, saves the video in Artefacts/, and turns the message into an
   *  answer with it (or an error). Runs in the background; tells every window when it's done. */
  function watchVideo(canvasId: string, turnId: string): void {
    const key = `${canvasId}:${turnId}`
    if (watchingVideos.has(key)) return
    watchingVideos.add(key)
    void (async () => {
      const dir = state.canvasManager.sourceDirFor(canvasId)
      if (!dir) return
      const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
      const job = msg?.media
      if (!msg || !job?.jobId) return
      let patch: Partial<CopilotChatMessage>
      try {
        const files = await waitForVideo(job.jobId)
        if (!state.vault) throw new Error('no folder is open')
        const saved: CopilotArtefact[] = []
        for (const f of files) saved.push(await writeArtefactBytes(state.vault, canvasId, job.file, f.bytes, f.ext))
        patch = { kind: 'answer', media: undefined, artefacts: [...(msg.artefacts ?? []), ...saved] }
      } catch (err) {
        patch = { kind: 'error', media: undefined, text: `${msg.text}\n\nThe video couldn't be made: ${err instanceof Error ? err.message : String(err)}` }
      }
      await updateCopilotMessage(dir, turnId, patch).catch(() => undefined)
      chatChanged(canvasId)
    })().finally(() => watchingVideos.delete(key))
  }

  ipcMain.handle(IPC.canvasCopilotMakeVideo, async (_e, canvasId: string, turnId: string, modelId: string) => {
    const dir = requireCanvasDir(canvasId)
    const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
    const job = msg?.media
    if (!msg || msg.kind !== 'media' || !job || job.status !== 'waiting') throw new Error('That video is no longer waiting.')
    const model = pickMediaModel('video', modelId)
    const seconds = secondsFor(model, job.seconds)
    const jobId = await startVideo({ model: model.id, prompt: job.prompt, seconds, aspectRatio: job.aspectRatio })
    const patch: Partial<CopilotChatMessage> = { media: { ...job, seconds, model: model.id, jobId, status: 'working' } }
    await updateCopilotMessage(dir, turnId, patch)
    watchVideo(canvasId, turnId)
    return { ...msg, ...patch }
  })

  ipcMain.handle(IPC.canvasCopilotRefine, async (_e, canvasId: string, message: string, picks?: CanvasPick[], images?: CanvasDesignImage[], files?: CanvasChatFile[]) => {
    return cancellableCopilotTurn(canvasId, (signal) => {
      void autoNameProject(canvasId, message)
      return refineCopilotMessage(state, canvasId, message, picks, signal, images, files)
    })
  })

  ipcMain.handle(IPC.canvasCopilotCancel, async (_e, canvasId: string) => {
    cancelCopilotTurn(canvasId)
  })

  ipcMain.handle(
    IPC.canvasCopilotAsk,
    async (_e, canvasId: string, message: string, opts?: { refinePrompt?: boolean; picks?: CanvasPick[]; images?: CanvasDesignImage[]; files?: CanvasChatFile[] }) => {
      const dir = state.canvasManager.sourceDirFor(canvasId)
      if (!dir) throw new Error('That project is no longer installed.')
      const trimmed = message.trim()
      if (!trimmed) throw new Error('Type a message first.')
      return withContextBusy(state, canvasId, () => cancellableCopilotTurn(canvasId, async (signal) => {
        void autoNameProject(canvasId, trimmed)
        const { intent, reply: answer, estimatedTokens, suggestedModel, suggestedTier, needsUserRegistration, dataQueries, question, dataResultChars, dataWrites, dataPreview, taskAction, artefacts: toSave, media, workflow } =
          await askAboutCanvas(
          state,
          canvasId,
          message,
          { ...opts, signal }
        )
        // Both sides of the turn are saved only once it's answered — a stopped or failed turn
        // leaves no unanswered message behind (the panel shows the message while it waits).
        if (signal.aborted) throw new Error('Copilot stopped.')
        // Files the answer made go to the project's Artefacts/ folder; the chat previews them.
        let reply = answer
        let artefacts: CopilotArtefact[] | undefined
        if (toSave?.length) {
          if (!state.vault) reply += '\n\n_The files couldn\'t be saved: no folder is open._'
          else {
            const { saved, failed } = await writeArtefacts(state.vault, canvasId, toSave)
            if (saved.length) artefacts = saved
            if (failed.length) reply += `\n\n_Couldn't save: ${failed.join(', ')}._`
          }
        }
        const userMessage = await appendCopilotMessage(dir, {
          role: 'user',
          text: trimmed,
          pickedLabels: opts?.picks?.map((p) => p.label),
          attachmentNames: [...(opts?.images ?? []).map((i) => i.name || 'Image'), ...(opts?.files ?? []).map((f) => f.name)]
        })
        // A picture is made now (seconds, a few cents); a video waits for the person's OK to its price.
        let mediaJob: CopilotMediaJob | undefined
        if (intent === 'media' && media) {
          if (media.kind === 'image') {
            const made = await makeChatImage(canvasId, media, signal)
            if (signal.aborted) throw new Error('Copilot stopped.')
            if (made.artefact) artefacts = [...(artefacts ?? []), made.artefact]
            if (made.error) reply += `\n\n_Couldn't make the picture: ${made.error}_`
          } else {
            const model = (() => {
              try {
                return pickMediaModel('video')
              } catch {
                return null
              }
            })()
            mediaJob = {
              kind: 'video',
              prompt: media.prompt,
              seconds: model ? secondsFor(model, media.seconds ?? 6) : (media.seconds ?? 6),
              aspectRatio: media.aspectRatio,
              file: media.file || `videos/${mediaSlug(media.prompt)}.mp4`,
              status: 'waiting'
            }
          }
        }
        const pluginRequests = await missingPlugins(trimmed).catch(() => [])
        const assistantMessage = await appendCopilotMessage(dir, {
          role: 'assistant',
          text: reply,
          media: mediaJob,
          workflow,
          pluginRequests: pluginRequests.length ? pluginRequests : undefined,
          kind: intent === 'change' ? 'proposal' : intent === 'dataQuery' || intent === 'dataChange' || intent === 'task' ? intent : mediaJob ? 'media' : 'answer',
          // What's actually built once confirmed is this plan, not the raw message — so
          // what the user approved is exactly what gets sent to the canvas model, not a
          // second, potentially different interpretation of their original wording.
          instruction: intent === 'change' ? reply : undefined,
          images: intent === 'change' ? opts?.images : undefined,
          files: intent === 'change' ? opts?.files : undefined,
          estimatedTokens,
          suggestedModel,
          suggestedTier,
          needsUserRegistration,
          dataQueries,
          question,
          dataResultChars,
          dataWrites,
          dataPreview,
          taskAction,
          artefacts
        })
        // The question joins the project's context (Change log) so later calls — on any
        // provider — know what was asked, not just what was built.
        await recordCanvasEvent(dir, 'asked', trimmed, contextSeed(canvasId)).catch(() => undefined)
        return { userMessage, assistantMessage }
      }))
    }
  )

  /** A 'dataQuery' turn, looked up by id — throws if it's gone or already settled. */
  const pendingDataTurn = async (canvasId: string, turnId: string): Promise<{ dir: string; msg: CopilotChatMessage }> => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir) throw new Error('That project is no longer installed.')
    const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
    if (!msg || msg.kind !== 'dataQuery' || !msg.dataQueries?.length || !msg.question) throw new Error('That lookup is no longer waiting.')
    return { dir, msg }
  }

  ipcMain.handle(
    IPC.canvasCopilotEstimateDataAnswer,
    async (_e, canvasId: string, turnId: string, modelOverride?: AiModelOverride) => {
      const { msg } = await pendingDataTurn(canvasId, turnId)
      return estimateDataAnswerCost(state, canvasId, msg.question!, msg.dataResultChars ?? 0, modelOverride)
    }
  )

  ipcMain.handle(
    IPC.canvasCopilotAnswerFromData,
    async (_e, canvasId: string, turnId: string, modelOverride?: AiModelOverride) => {
      const { dir, msg } = await pendingDataTurn(canvasId, turnId)
      return cancellableCopilotTurn(canvasId, async (signal) => {
        const estimate = await estimateDataAnswerCost(state, canvasId, msg.question!, msg.dataResultChars ?? 0, modelOverride).catch(() => null)
        const { result: answer, costUsd } = await meterRunCost(() => answerDataQuestion(state, canvasId, msg.question!, msg.dataQueries!, { modelOverride, signal }))
        if (signal.aborted) throw new Error('Copilot stopped.')
        const patch = { kind: 'answer' as const, text: costUsd === undefined ? answer : `${answer}\n\n_${chargedNote('answer', costUsd, estimate)}_` }
        await updateCopilotMessage(dir, turnId, patch)
        return { ...msg, ...patch }
      })
    }
  )

  ipcMain.handle(IPC.canvasCopilotApplyDataChange, async (_e, canvasId: string, turnId: string) => {
    const dir = requireCanvasDir(canvasId)
    const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
    if (!msg || msg.kind !== 'dataChange' || !msg.dataWrites?.length) throw new Error('That data change is no longer waiting.')
    let patch: Partial<CopilotChatMessage>
    try {
      const n = await applyDataChange(state, canvasId, msg.dataWrites, msg.text)
      patch = { kind: 'applied', text: `${msg.text}\n\nDone — saved in History as D${n}.`, dataVersion: n }
      // Joins the project's context (Change log) like an applied code change does.
      await recordCanvasEvent(dir, 'applied', `Data change: ${msg.text}`, contextSeed(canvasId)).catch(() => undefined)
    } catch (err) {
      patch = { kind: 'error', text: `Data change failed: ${err instanceof Error ? err.message : String(err)}` }
    }
    await updateCopilotMessage(dir, turnId, patch)
    return { ...msg, ...patch }
  })

  ipcMain.handle(IPC.canvasCopilotApplyTask, async (_e, canvasId: string, turnId: string) => {
    const dir = requireCanvasDir(canvasId)
    const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
    if (!msg || msg.kind !== 'task' || !msg.taskAction) throw new Error('That task suggestion is no longer waiting.')
    let patch: Partial<CopilotChatMessage>
    try {
      const said = await applyCopilotTask(state, canvasId, msg.taskAction)
      const firstLine = said.split('\n')[0]?.replace(/^[✓■▶↺◆]\s*/, '').trim()
      patch = { kind: 'applied', text: `${msg.text}\n\nDone${firstLine ? ` — ${firstLine}` : ''}. The Tasks tab shows it.` }
    } catch (err) {
      patch = { kind: 'error', text: `Couldn't do that: ${err instanceof Error ? err.message : String(err)}` }
    }
    await updateCopilotMessage(dir, turnId, patch)
    return { ...msg, ...patch }
  })

  ipcMain.handle(IPC.canvasDataHistoryGet, (_e, canvasId: string) => getDataHistory(state, canvasId))

  ipcMain.handle(IPC.canvasDataHistoryRestore, async (_e, canvasId: string, n: number) => {
    await restoreDataVersion(state, canvasId, n)
  })

  ipcMain.handle(IPC.canvasCopilotDismissProposal, async (_e, canvasId: string, turnId: string) => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir) return
    const msg = (await readCopilotChat(dir)).find((m) => m.id === turnId)
    const text =
      msg?.kind === 'dataQuery' ? 'Skipped — the data wasn’t read.'
      : msg?.kind === 'dataChange' ? 'Dismissed — the data was left as it is.'
      : msg?.kind === 'task' ? 'Dismissed — the tasks were left as they are.'
      : msg?.kind === 'media' ? 'Skipped — no video was made.'
      : 'Dismissed without applying.'
    // A video already being made can't be called back; only a waiting one is skipped.
    if (msg?.kind === 'media' && msg.media?.status === 'working') return
    await updateCopilotMessage(dir, turnId, { kind: 'dismissed', text, ...(msg?.kind === 'media' ? { media: undefined } : {}) })
  })

  ipcMain.handle(
    IPC.canvasCopilotFinalizeProposal,
    async (_e, canvasId: string, turnId: string, outcome: 'applied' | 'rejected' | 'error', detail?: string) => {
      const dir = state.canvasManager.sourceDirFor(canvasId)
      if (!dir) return
      if (outcome === 'applied') {
        const info = await getVersionsInfo(dir)
        await updateCopilotMessage(dir, turnId, {
          kind: 'applied',
          text: `Applied as v${info.current}.`,
          version: info.current
        })
      } else if (outcome === 'rejected') {
        await updateCopilotMessage(dir, turnId, { kind: 'rejected', text: 'Rejected — the canvas was left unchanged.' })
      } else {
        await updateCopilotMessage(dir, turnId, { kind: 'error', text: `Change failed: ${detail ?? 'Unknown error.'}` })
      }
      // Chat mode and the drawer each show this chat — the one that didn't finalize it reloads.
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(IPC.onCopilotChatChanged, { canvasId })
      }
    }
  )

  /** Posts Copilot's summary of what was just built into the project's chat, in the background
   *  (a cheap-model call — the build itself has already finished), and tells every window so an
   *  open Copilot panel shows it. Nothing is posted when the summary can't be written. */
  const postCopilotSummary = async (canvasId: string, event: Parameters<typeof summarizeForCopilot>[2]): Promise<void> => {
    const text = await summarizeForCopilot(state, canvasId, event)
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!text || !dir) return
    await appendCopilotMessage(dir, { role: 'assistant', text, kind: 'summary' }).catch(() => undefined)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.onCopilotChatChanged, { canvasId })
    }
  }

  const chargedNote = (what: 'build' | 'change' | 'answer', costUsd: number, estimate: CanvasBuildEstimate | null): string => {
    const guessed = estimate && !estimate.localAgent ? ` The estimate was ${estimateCostText(estimate)}.` : ''
    return `OpenRouter charged ${chargedText(costUsd)} for this ${what}.${guessed}`
  }

  /** Puts what OpenRouter charged for a run into the project's chat, to set against the estimate. */
  const postRunCost = async (canvasId: string, what: 'build' | 'change', costUsd: number | undefined, estimate: CanvasBuildEstimate | null): Promise<void> => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (costUsd === undefined || !dir) return
    await appendCopilotMessage(dir, { role: 'assistant', text: chargedNote(what, costUsd, estimate), kind: 'summary' }).catch(() => undefined)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(IPC.onCopilotChatChanged, { canvasId })
    }
  }

  /** Seed for a project's context when it has none yet: its manifest description/name. */
  const contextSeed = (canvasId: string): { brief: string; title: string } => {
    const manifest = state.canvasManager.getManifest(canvasId)
    return { brief: manifest?.description ?? '', title: manifest?.name ?? '' }
  }

  ipcMain.handle(IPC.canvasContextGet, async (_e, canvasId: string): Promise<CanvasContextInfo> => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    // Only a user-owned project can hold a context (a bundled type nobody has changed yet
    // has a read-only folder; its first AI change forks it, and the file starts then).
    if (!dir || !state.canvasManager.isUserOwned(canvasId)) {
      return { available: false, text: '', hash: '', busy: false, problems: [] }
    }
    const seed = contextSeed(canvasId)
    const text = await ensureContextText(dir, seed.brief, seed.title)
    return { available: true, text, hash: hashText(text), busy: isContextBusy(canvasId), problems: validateContext(text) }
  })

  // ---- User registration: project settings and local users ----

  setSessionListener((canvasId, user, source) => {
    for (const win of state.windows) {
      if (!win.isDestroyed()) win.webContents.send(IPC.onCanvasAuthChanged, { canvasId, user, source })
    }
  })

  ipcMain.handle(IPC.aiKeyStatus, () => ({ source: openrouterKeySource() }))
  ipcMain.handle(IPC.aiKeySet, (_e, key: string) => {
    saveOpenrouterKey(String(key ?? ''))
    return { source: openrouterKeySource() }
  })
  ipcMain.handle(IPC.aiDetectLocalAgents, (): Promise<LocalAgentStatus[]> => usableLocalAgents())
  ipcMain.handle(IPC.aiModelCatalog, () => modelCatalog())
  ipcMain.handle(IPC.aiModelAccessSet, (_e, access: ModelAccess) => writeModelAccess(access))
  ipcMain.handle(IPC.aiModelAccessGet, () => readModelAccess())
  ipcMain.handle(IPC.aiOpenRouterSearch, async (_e, query: string): Promise<OpenRouterSearchResult> => {
    try {
      return { results: await searchOpenRouter(String(query ?? '').slice(0, 200), { limit: 40 }) }
    } catch (err) {
      return { results: [], error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(IPC.ossCheck, (_e, id: string) => checkOpenSource(id))
  ipcMain.handle(IPC.ossSetup, (_e, id: string) => setupOpenSource(id))
  ipcMain.handle(IPC.ossCancel, (_e, id: string) => cancelOpenSource(id))
  ipcMain.handle(IPC.ossDelete, async (_e, id: string) => {
    await deleteOpenSource(id)
    // A deleted model can't stay the chat's pick.
    if ((await readAppPrefs()).openSourceModel === id) await writeAppPrefs({ openSourceModel: null })
  })
  ipcMain.handle(IPC.ossStates, () => openSourceStates())
  ipcMain.handle(IPC.aiLocalToolUsage, () => localToolUsage(isLocalAgentInstalled))

  ipcMain.handle(IPC.projectSettingsGet, async (_e, canvasId: string) => {
    if (!state.vault) throw new Error('No folder is open.')
    return getProjectSettings(state.vault, canvasId)
  })

  ipcMain.handle(IPC.projectSettingsSet, async (_e, canvasId: string, patch: Partial<ProjectSettings>) => {
    if (!state.vault) throw new Error('No folder is open.')
    const next = await setProjectSettings(state.vault, canvasId, patch)
    // Turning User registration off signs out whoever was signed in to this project.
    if (!next.userRegistration) endSession(canvasId)
    return next
  })

  ipcMain.handle(IPC.canvasDatabaseGet, async (_e, canvasId: string): Promise<DatabaseInfo> => {
    const manifest = state.canvasManager.getManifest(canvasId)
    const pages = manifest ? pageSummaries(manifest) : []
    const empty = { exists: false, fields: [], users: [], signedInUserId: null, pages, spaces: [] }
    // The panel still lists users of a project whose permission isn't approved yet.
    const access = await usersAccess(state, canvasId, { requireApproval: false })
    if (!access.ok) return { available: false, reason: access.reason, ...empty }
    let db
    try {
      db = await readDatabase(access.dir)
    } catch (err) {
      return { available: true, ...empty, exists: true, error: err instanceof Error ? err.message : String(err) }
    }
    const signedIn = await sessionUser(canvasId, access.dir)
    const spaces = (await readSpaces(access.dir)).spaces.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      admins: s.admins,
      members: Object.keys(s.byEmail).length,
      createdAt: s.createdAt
    }))
    return {
      spaces,
      available: true,
      exists: !!db,
      fields: db?.users.fields ?? [],
      users: (db?.users.records ?? [])
        .map((r) => toPublicUser(r))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
      signedInUserId: signedIn?.id ?? null,
      pages
    }
  })

  ipcMain.handle(IPC.canvasCurrentPage, (_e, canvasId: string) => currentPage(canvasId))

  ipcMain.handle(IPC.canvasDatabaseDeleteUser, async (_e, canvasId: string, userId: string) => {
    const access = await usersAccess(state, canvasId, { requireApproval: false })
    if (!access.ok) throw new Error(access.reason)
    await deleteUser(access.dir, userId)
    endSessionsFor(canvasId, userId)
  })

  ipcMain.handle(IPC.canvasDatabaseDeleteSpace, async (_e, canvasId: string, spaceId: string) => {
    const access = await usersAccess(state, canvasId, { requireApproval: false })
    if (!access.ok) throw new Error(access.reason)
    await deleteSpaceAsOwner(access.dir, spaceId)
  })

  ipcMain.handle(IPC.canvasDatabaseSignOut, async (_e, canvasId: string) => {
    endSession(canvasId)
  })

  ipcMain.handle(IPC.canvasContextSave, async (_e, canvasId: string, text: string, baseHash: string) => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir || !state.canvasManager.isUserOwned(canvasId)) throw new Error('That project has no context file.')
    if (isContextBusy(canvasId)) throw new Error('Copilot is working on this project — the context is read-only until it finishes.')
    return saveContextText(dir, text, baseHash)
  })

  ipcMain.handle(IPC.canvasContextStatus, async (_e, canvasId: string) => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    const busy = isContextBusy(canvasId)
    if (!dir || !state.canvasManager.isUserOwned(canvasId)) return { busy, problems: [] }
    return { busy, problems: (await contextStatus(dir)).problems }
  })

  const requireCanvasDir = (canvasId: string): string => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir) throw new Error('That project is no longer installed.')
    return dir
  }

  ipcMain.handle(IPC.canvasVersionsGet, async (_e, canvasId: string) => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    return dir ? getVersionsInfo(dir) : { count: 0, current: 0, candidate: null, entries: [] }
  })

  ipcMain.handle(IPC.canvasVersionSetCurrent, async (_e, canvasId: string, n: number) => {
    await setCurrentVersion(requireCanvasDir(canvasId), n)
    await state.canvasManager.load()
    if (state.vault) await state.canvasManager.approve(canvasId, state.vault)
  })

  ipcMain.handle(IPC.canvasVersionDeleteFrom, async (_e, canvasId: string, n: number) => {
    await deleteVersionsFrom(requireCanvasDir(canvasId), n)
    await state.canvasManager.load()
    if (state.vault) await state.canvasManager.approve(canvasId, state.vault)
  })

  ipcMain.handle(IPC.canvasCandidateResolve, async (_e, canvasId: string, accept: boolean) => {
    const dir = requireCanvasDir(canvasId)
    // Held from before the change is resolved until its context write-back (log line +
    // the AI's summary refresh) has finished, so the Context tab is read-only throughout.
    const release = beginContextBusy(state, canvasId)
    let refreshing = false
    try {
      // A rejection doesn't return its instruction, so read it off the pending candidate first.
      const pending = (await getVersionsInfo(dir)).candidate?.instruction ?? null
      const res = await resolveCandidate(dir, accept)
      const instruction = res.accepted ? res.instruction : pending
      // Both outcomes join the project's context (Change log) so the next call knows what was
      // applied and what was turned down.
      if (instruction) {
        await recordCanvasEvent(dir, res.accepted ? 'applied' : 'rejected', instruction, contextSeed(canvasId)).catch(() => undefined)
      }
      if (res.accepted && res.instruction) {
        // Refreshing Decisions / Current state is a cheap-model call — don't hold up the
        // Accept click for it; the busy lock is released when it settles.
        refreshing = true
        void refreshContextSummary(dir, res.instruction).finally(release)
        void postCopilotSummary(canvasId, { kind: 'changed', instruction: res.instruction })
      }
    } finally {
      if (!refreshing) release()
    }
    await state.canvasManager.load()
    if (state.vault) await state.canvasManager.approve(canvasId, state.vault)
  })

  ipcMain.handle(
    IPC.canvasCaptureThumbnail,
    async (e, canvasId: string, rect: { x: number; y: number; width: number; height: number }) => {
      if (!state.vault) return null
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return null
      await captureCanvasThumbnail(win, state.vault, canvasId, {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      })
      return thumbnailUrlFor(state.vault, canvasId)
    }
  )

  ipcMain.handle(IPC.gitBackupNow, async () => gitBackup.gitBackupNow(state))
  ipcMain.handle(IPC.gitBackupList, async () => gitBackup.listGitBackups())
  ipcMain.handle(IPC.gitBackupRestore, async (_e, sha: string, mode: RestoreMode) =>
    gitBackup.restoreGitBackup(state, sha, mode)
  )
  ipcMain.handle(IPC.gitBackupTest, async () => gitBackup.testGitBackupConnection())



  ipcMain.handle(IPC.windowOpenNew, async () => {
    spawnWindow()
  })

  ipcMain.handle(IPC.appGetPrefs, async () => {
    const prefs = await readAppPrefs()
    setCameraPluginEnabled(prefs.plugins.camera)
    return prefs
  })

  ipcMain.handle(IPC.appSetPrefs, async (_e, patch: Partial<AppPrefs>) => {
    await writeAppPrefs(patch)
    const prefs = await readAppPrefs()
    if (patch.plugins && 'camera' in patch.plugins) setCameraPluginEnabled(prefs.plugins.camera)
    return prefs
  })

  ipcMain.handle(IPC.googleStatus, () => googleStatus())
  ipcMain.handle(IPC.googleSetClient, (_e, id: string, secret: string) => googleSetClient(String(id ?? ''), String(secret ?? '')))
  ipcMain.handle(IPC.googleConnect, (_e, plugin: GooglePluginId) => googleConnect(plugin))
  ipcMain.handle(IPC.googleDisconnect, () => googleDisconnect())
  ipcMain.handle(IPC.pluginsChromeConnect, async (_e, endpoint: string) => chromePageContext(endpoint))
  ipcMain.handle(IPC.pluginsChromeContext, async () => {
    const plugins = (await readAppPrefs()).plugins
    if (!plugins.chrome) return null
    return chromePageContext(plugins.chromeEndpoint)
  })
  const importPreviews = new Map<string, { at: number; sender: number; items: ImportItem[] }>()
  const importTarget = (canvasId: string): string => {
    const dir = state.canvasManager.sourceDirFor(canvasId)
    if (!dir) throw new Error('That project is no longer available.')
    return dir
  }
  ipcMain.handle(IPC.importPrepare, async (event, kind: string, source?: LocalAgentId) => {
    for (const [token, preview] of importPreviews) {
      if (Date.now() - preview.at > 10 * 60_000) importPreviews.delete(token)
    }
    let prepared: { items: ImportItem[]; warnings: string[] }
    if (kind === 'library') prepared = { items: await importLibrary(), warnings: [] }
    else {
      if (kind !== 'file' && kind !== 'folder') throw new Error('Choose files, a folder, or the shared library.')
      const sourceAgent = source ? LOCAL_AGENTS.find((agent) => agent.id === source) : undefined
      if (source && (!sourceAgent || kind !== 'folder')) throw new Error('Choose a supported AI tool and its transcript folder.')
      const home = app.getPath('home')
      const transcriptFolders: Partial<Record<LocalAgentId, string>> = {
        'claude-code': path.join(home, '.claude', 'projects'),
        codex: path.join(home, '.codex', 'sessions'),
        gemini: path.join(home, '.gemini', 'tmp')
      }
      let defaultPath = home
      const candidatePath = source ? transcriptFolders[source] : undefined
      if (candidatePath) {
        try {
          if ((await fs.stat(candidatePath)).isDirectory()) defaultPath = candidatePath
        } catch { /* The tool is installed, but its transcript folder may not exist yet. */ }
      }
      const options: Electron.OpenDialogOptions = {
        title: sourceAgent ? `Choose a ${sourceAgent.label} transcript or export folder` : 'Choose a chat export (.zip, .json, .jsonl), skill or document',
        defaultPath,
        properties: kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
        ...(kind === 'file' ? { filters: [{ name: 'Chat exports and skills', extensions: ['zip', 'json', 'jsonl', 'ndjson', 'md', 'txt', 'html', 'htm'] }] } : {})
      }
      const picked = state.mainWindow ? await dialog.showOpenDialog(state.mainWindow, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || !picked.filePaths.length) return null
      prepared = await prepareImport(picked.filePaths)
    }
    // Keep one bounded preview per window; commit uses the reviewed snapshot, not new file contents.
    for (const [token, preview] of importPreviews) if (preview.sender === event.sender.id) importPreviews.delete(token)
    const token = randomUUID()
    importPreviews.set(token, { at: Date.now(), sender: event.sender.id, items: prepared.items })
    return previewImport(prepared.items, prepared.warnings, token)
  })
  ipcMain.handle(IPC.importCommit, async (event, canvasId: string | null, token: string, ids: string[]) => {
    const preview = importPreviews.get(token)
    if (!preview || preview.sender !== event.sender.id || Date.now() - preview.at > 10 * 60_000) throw new Error('This preview expired. Choose the export again.')
    if (!Array.isArray(ids)) throw new Error('Choose the items to import.')
    const selected = preview.items.filter((i) => ids.includes(i.id))
    if (!selected.length) throw new Error('Choose at least one item.')
    if (!canvasId && selected.some((i) => i.kind !== 'skill')) throw new Error('Open a project to import history or context. Skills can be imported globally.')
    const result = await commitImport(selected, canvasId ? importTarget(canvasId) : '')
    // Reference material alone never shows up in the chat panel, so also put each imported
    // conversation into the project's chat, where the person can read it and carry on.
    if (canvasId) {
      const dir = importTarget(canvasId)
      for (const item of selected) {
        if (item.kind === 'history' && item.messages?.length) await importCopilotConversation(dir, item.id, item.title, item.provider, item.messages)
      }
    }
    // The review list stays open while each conversation is sent to its own project, so keep the
    // snapshot (and restart its 10-minute window) instead of discarding it after the first commit.
    preview.at = Date.now()
    return result
  })
  ipcMain.handle(IPC.importList, async (_event, canvasId: string) => listImports(importTarget(canvasId)))
  ipcMain.handle(IPC.importRead, async (_event, canvasId: string, id: string) => {
    const item = (await importedItems(importTarget(canvasId))).find((i) => i.id === id)
    if (!item) throw new Error('That import is no longer available.')
    return renderImportedItem(item)
  })

  ipcMain.handle(IPC.skillsList, async () => {
    return listSkillsLocal()
  })
  ipcMain.handle(IPC.skillsSave, async (_e, id: string, content: string) => {
    await saveSkillLocal(id, content)
    return listSkillsLocal()
  })
  ipcMain.handle(IPC.skillsDelete, async (_e, id: string) => {
    await deleteSkillLocal(id)
    return listSkillsLocal()
  })

  ipcMain.handle(IPC.appGetVersion, async () => app.getVersion())

  ipcMain.handle(IPC.appCheckForUpdates, async () => checkForUpdates(state))

  ipcMain.handle(IPC.appInstallUpdate, async () => installUpdate(state))

  ipcMain.handle(IPC.appGetTokenUsage, async () => readTokenUsage())
  ipcMain.handle(IPC.appGetCliStatus, async () => getCliStatus())

  ipcMain.handle(IPC.cliDraftsList, async () => listCliDrafts())
  ipcMain.handle(IPC.cliDraftRemove, async (_e, id: string) => removeCliDraft(id))
  ipcMain.handle(IPC.cliDraftBrief, async (_e, id: string) => {
    const draft = (await listCliDrafts()).find((d) => d.id === id)
    if (!draft) throw new Error('That draft is gone — it may have been made into a project already.')
    const prompt = await enhanceCanvasPrompt({ title: draft.name, description: draftDescription(draft) })
    return { title: draft.name, prompt }
  })

  ipcMain.handle(IPC.cliTasksList, async () => listCliTasks(state))
  ipcMain.handle(IPC.cliTaskAdd, async (_e, input: CliTaskAddInput) => cliTaskAdd(state, input))
  ipcMain.handle(IPC.cliDraftPromoted, async (_e, draftId: string, canvasId: string) => promoteDraftTasks(state, draftId, canvasId))
  ipcMain.handle(IPC.cliTaskAction, async (_e, id: string, action: CliTaskAction) => cliTaskAction(id, action))
  ipcMain.handle(IPC.cliTaskLog, async (_e, taskId: string, runId: string) => cliTaskLog(taskId, runId))
}
