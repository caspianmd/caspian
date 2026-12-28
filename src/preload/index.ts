import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../../shared/ipc'
import type { CaspianApi, UpdateStatus } from '../../shared/ipc'
import type { BridgeMethod, BridgeMethodMap } from '../../shared/types'

const api: CaspianApi = {
  vaultPickAndOpen: () => ipcRenderer.invoke(IPC.vaultPickAndOpen),
  vaultCreateNew: (name) => ipcRenderer.invoke(IPC.vaultCreateNew, name),
  vaultOpenLast: () => ipcRenderer.invoke(IPC.vaultOpenLast),
  vaultOpenPath: (vaultPath) => ipcRenderer.invoke(IPC.vaultOpenPath, vaultPath),
  vaultGetCurrent: () => ipcRenderer.invoke(IPC.vaultGetCurrent),
  vaultListRecent: () => ipcRenderer.invoke(IPC.vaultListRecent),
  vaultClose: () => ipcRenderer.invoke(IPC.vaultClose),
  vaultListFolders: () => ipcRenderer.invoke(IPC.vaultListFolders),
  vaultListCodeFiles: () => ipcRenderer.invoke(IPC.vaultListCodeFiles),
  vaultReadCodeFile: (relPath) => ipcRenderer.invoke(IPC.vaultReadCodeFile, relPath),
  vaultWriteCodeFile: (relPath, content) => ipcRenderer.invoke(IPC.vaultWriteCodeFile, relPath, content),
  vaultGetSettings: () => ipcRenderer.invoke(IPC.vaultGetSettings),
  vaultSetSettings: (patch) => ipcRenderer.invoke(IPC.vaultSetSettings, patch),

  vaultCreateFolder: (relPath) => ipcRenderer.invoke(IPC.vaultCreateFolder, relPath),
  vaultMovePath: (fromRelPath, toRelPath, isFolder) =>
    ipcRenderer.invoke(IPC.vaultMovePath, fromRelPath, toRelPath, isFolder),
  vaultDeleteFolder: (relPath) => ipcRenderer.invoke(IPC.vaultDeleteFolder, relPath),

  canvasList: () => ipcRenderer.invoke(IPC.canvasList),
  canvasApprove: (id) => ipcRenderer.invoke(IPC.canvasApprove, id),
  canvasRevoke: (id) => ipcRenderer.invoke(IPC.canvasRevoke, id),
  canvasBridgeCall: <M extends BridgeMethod>(
    canvasId: string,
    method: M,
    params: BridgeMethodMap[M]['params']
  ) => ipcRenderer.invoke(IPC.canvasBridgeCall, canvasId, method, params),
  canvasInstanceList: () => ipcRenderer.invoke(IPC.canvasInstanceList),
  canvasInstanceCreate: (typeId, title, description, opts) =>
    ipcRenderer.invoke(IPC.canvasInstanceCreate, typeId, title, description, opts),
  canvasProjectCreateBlank: (excludeCanvasId) => ipcRenderer.invoke(IPC.canvasProjectCreateBlank, excludeCanvasId),
  canvasInstanceRename: (id, title) => ipcRenderer.invoke(IPC.canvasInstanceRename, id, title),
  canvasInstanceDelete: (id) => ipcRenderer.invoke(IPC.canvasInstanceDelete, id),
  canvasInstanceDuplicate: (id) => ipcRenderer.invoke(IPC.canvasInstanceDuplicate, id),
  canvasTypeInstallFromFolder: () => ipcRenderer.invoke(IPC.canvasTypeInstallFromFolder),
  canvasCaptureThumbnail: (canvasId, rect) => ipcRenderer.invoke(IPC.canvasCaptureThumbnail, canvasId, rect),
  canvasEnhancePrompt: (title, description, apiUrl, images) =>
    ipcRenderer.invoke(IPC.canvasEnhancePrompt, title, description, apiUrl, images),
  canvasEstimateDesignFromPrompt: (title, description, apiUrl, modelOverride, repoTempId) =>
    ipcRenderer.invoke(IPC.canvasEstimateDesignFromPrompt, title, description, apiUrl, modelOverride, repoTempId),
  canvasPrepareRepo: (url) => ipcRenderer.invoke(IPC.canvasPrepareRepo, url),
  canvasRecheckRepo: (tempId) => ipcRenderer.invoke(IPC.canvasRecheckRepo, tempId),
  canvasDiscardRepo: (tempId) => ipcRenderer.invoke(IPC.canvasDiscardRepo, tempId),
  canvasDesignFromPrompt: (title, description, apiUrl, images, opts) =>
    ipcRenderer.invoke(IPC.canvasDesignFromPrompt, title, description, apiUrl, images, opts),
  canvasCancelDesign: () => ipcRenderer.invoke(IPC.canvasCancelDesign),
  canvasEstimateReviseFromPrompt: (canvasId, instruction, modelOverride) =>
    ipcRenderer.invoke(IPC.canvasEstimateReviseFromPrompt, canvasId, instruction, modelOverride),
  canvasBuildRouteOptions: (canvasId, instruction, suggestedTier) =>
    ipcRenderer.invoke(IPC.canvasBuildRouteOptions, canvasId, instruction, suggestedTier),
  canvasArtefactPreview: (canvasId, path) => ipcRenderer.invoke(IPC.canvasArtefactPreview, canvasId, path),
  canvasArtefactOpen: (canvasId, path, how) => ipcRenderer.invoke(IPC.canvasArtefactOpen, canvasId, path, how),
  canvasReviseFromPrompt: (canvasId, instruction, opts) =>
    ipcRenderer.invoke(IPC.canvasReviseFromPrompt, canvasId, instruction, opts),
  canvasCopilotChatGet: (canvasId) => ipcRenderer.invoke(IPC.canvasCopilotChatGet, canvasId),
  canvasCopilotRefine: (canvasId, message, picks, images, files) => ipcRenderer.invoke(IPC.canvasCopilotRefine, canvasId, message, picks, images, files),
  canvasCopilotAsk: (canvasId, message, opts) => ipcRenderer.invoke(IPC.canvasCopilotAsk, canvasId, message, opts),
  canvasCopilotCancel: (canvasId) => ipcRenderer.invoke(IPC.canvasCopilotCancel, canvasId),
  canvasCopilotEstimateDataAnswer: (canvasId, turnId, modelOverride) =>
    ipcRenderer.invoke(IPC.canvasCopilotEstimateDataAnswer, canvasId, turnId, modelOverride),
  canvasCopilotAnswerFromData: (canvasId, turnId, modelOverride) =>
    ipcRenderer.invoke(IPC.canvasCopilotAnswerFromData, canvasId, turnId, modelOverride),
  canvasCopilotApplyDataChange: (canvasId, turnId) => ipcRenderer.invoke(IPC.canvasCopilotApplyDataChange, canvasId, turnId),
  canvasDataHistoryGet: (canvasId) => ipcRenderer.invoke(IPC.canvasDataHistoryGet, canvasId),
  canvasDataHistoryRestore: (canvasId, n) => ipcRenderer.invoke(IPC.canvasDataHistoryRestore, canvasId, n),
  canvasCopilotDismissProposal: (canvasId, turnId) =>
    ipcRenderer.invoke(IPC.canvasCopilotDismissProposal, canvasId, turnId),
  canvasBackendStatus: (canvasId) => ipcRenderer.invoke(IPC.canvasBackendStatus, canvasId),
  canvasBackendStart: (canvasId) => ipcRenderer.invoke(IPC.canvasBackendStart, canvasId),
  canvasBackendStop: (canvasId) => ipcRenderer.invoke(IPC.canvasBackendStop, canvasId),
  projectSettingsGet: (canvasId) => ipcRenderer.invoke(IPC.projectSettingsGet, canvasId),
  projectSettingsSet: (canvasId, patch) => ipcRenderer.invoke(IPC.projectSettingsSet, canvasId, patch),
  canvasDatabaseGet: (canvasId) => ipcRenderer.invoke(IPC.canvasDatabaseGet, canvasId),
  canvasCurrentPage: (canvasId) => ipcRenderer.invoke(IPC.canvasCurrentPage, canvasId),
  canvasDatabaseDeleteUser: (canvasId, userId) => ipcRenderer.invoke(IPC.canvasDatabaseDeleteUser, canvasId, userId),
  canvasDatabaseSignOut: (canvasId) => ipcRenderer.invoke(IPC.canvasDatabaseSignOut, canvasId),
  canvasDatabaseDeleteSpace: (canvasId, spaceId) => ipcRenderer.invoke(IPC.canvasDatabaseDeleteSpace, canvasId, spaceId),
  aiKeyStatus: () => ipcRenderer.invoke(IPC.aiKeyStatus),
  aiKeySet: (key) => ipcRenderer.invoke(IPC.aiKeySet, key),
  aiDetectLocalAgents: () => ipcRenderer.invoke(IPC.aiDetectLocalAgents),
  aiModelCatalog: () => ipcRenderer.invoke(IPC.aiModelCatalog),
  aiModelAccessSet: (access) => ipcRenderer.invoke(IPC.aiModelAccessSet, access),
  aiModelAccessGet: () => ipcRenderer.invoke(IPC.aiModelAccessGet),
  aiOpenRouterSearch: (query) => ipcRenderer.invoke(IPC.aiOpenRouterSearch, query),
  ossCheck: (id) => ipcRenderer.invoke(IPC.ossCheck, id),
  ossSetup: (id) => ipcRenderer.invoke(IPC.ossSetup, id),
  ossCancel: (id) => ipcRenderer.invoke(IPC.ossCancel, id),
  ossDelete: (id) => ipcRenderer.invoke(IPC.ossDelete, id),
  ossStates: () => ipcRenderer.invoke(IPC.ossStates),
  googleStatus: () => ipcRenderer.invoke(IPC.googleStatus),
  googleConnect: (plugin) => ipcRenderer.invoke(IPC.googleConnect, plugin),
  googleDisconnect: () => ipcRenderer.invoke(IPC.googleDisconnect),
  googleSetClient: (id, secret) => ipcRenderer.invoke(IPC.googleSetClient, id, secret),
  onOssStates: (cb) => {
    const listener = (_e: unknown, states: Parameters<typeof cb>[0]): void => cb(states)
    ipcRenderer.on(IPC.onOssStates, listener)
    return () => ipcRenderer.removeListener(IPC.onOssStates, listener)
  },
  aiLocalToolUsage: () => ipcRenderer.invoke(IPC.aiLocalToolUsage),
  canvasContextGet: (canvasId) => ipcRenderer.invoke(IPC.canvasContextGet, canvasId),
  canvasContextSave: (canvasId, text, baseHash) => ipcRenderer.invoke(IPC.canvasContextSave, canvasId, text, baseHash),
  canvasContextStatus: (canvasId) => ipcRenderer.invoke(IPC.canvasContextStatus, canvasId),
  canvasCopilotFinalizeProposal: (canvasId, turnId, outcome, detail) =>
    ipcRenderer.invoke(IPC.canvasCopilotFinalizeProposal, canvasId, turnId, outcome, detail),
  canvasVersionsGet: (canvasId) => ipcRenderer.invoke(IPC.canvasVersionsGet, canvasId),
  canvasVersionSetCurrent: (canvasId, n) => ipcRenderer.invoke(IPC.canvasVersionSetCurrent, canvasId, n),
  canvasVersionDeleteFrom: (canvasId, n) => ipcRenderer.invoke(IPC.canvasVersionDeleteFrom, canvasId, n),
  canvasCandidateResolve: (canvasId, accept) => ipcRenderer.invoke(IPC.canvasCandidateResolve, canvasId, accept),




  gitBackupNow: () => ipcRenderer.invoke(IPC.gitBackupNow),
  gitBackupList: () => ipcRenderer.invoke(IPC.gitBackupList),
  gitBackupRestore: (sha, mode) => ipcRenderer.invoke(IPC.gitBackupRestore, sha, mode),
  gitBackupTest: () => ipcRenderer.invoke(IPC.gitBackupTest),




  windowOpenNew: () => ipcRenderer.invoke(IPC.windowOpenNew),

  appGetPrefs: () => ipcRenderer.invoke(IPC.appGetPrefs),
  appSetPrefs: (patch) => ipcRenderer.invoke(IPC.appSetPrefs, patch),
  pluginsChromeConnect: (endpoint) => ipcRenderer.invoke(IPC.pluginsChromeConnect, endpoint),
  pluginsChromeContext: () => ipcRenderer.invoke(IPC.pluginsChromeContext),
  importPrepare: (kind, source) => ipcRenderer.invoke(IPC.importPrepare, kind, source),
  importCommit: (canvasId, token, ids) => ipcRenderer.invoke(IPC.importCommit, canvasId, token, ids),
  importList: (canvasId) => ipcRenderer.invoke(IPC.importList, canvasId),
  importRead: (canvasId, id) => ipcRenderer.invoke(IPC.importRead, canvasId, id),
  skillsList: () => ipcRenderer.invoke(IPC.skillsList),
  skillsSave: (id, content) => ipcRenderer.invoke(IPC.skillsSave, id, content),
  skillsDelete: (id) => ipcRenderer.invoke(IPC.skillsDelete, id),
  appGetVersion: () => ipcRenderer.invoke(IPC.appGetVersion),
  appCheckForUpdates: () => ipcRenderer.invoke(IPC.appCheckForUpdates),
  appInstallUpdate: () => ipcRenderer.invoke(IPC.appInstallUpdate),
  appGetTokenUsage: () => ipcRenderer.invoke(IPC.appGetTokenUsage),
  appGetCliStatus: () => ipcRenderer.invoke(IPC.appGetCliStatus),
  cliDraftsList: () => ipcRenderer.invoke(IPC.cliDraftsList),
  cliDraftRemove: (id) => ipcRenderer.invoke(IPC.cliDraftRemove, id),
  cliDraftBrief: (id) => ipcRenderer.invoke(IPC.cliDraftBrief, id),
  cliTasksList: () => ipcRenderer.invoke(IPC.cliTasksList),
  cliTaskAction: (id, action) => ipcRenderer.invoke(IPC.cliTaskAction, id, action),
  cliTaskLog: (taskId, runId) => ipcRenderer.invoke(IPC.cliTaskLog, taskId, runId),
  cliTaskAdd: (input) => ipcRenderer.invoke(IPC.cliTaskAdd, input),
  cliDraftPromoted: (draftId, canvasId) => ipcRenderer.invoke(IPC.cliDraftPromoted, draftId, canvasId),
  canvasCopilotApplyTask: (canvasId, turnId) => ipcRenderer.invoke(IPC.canvasCopilotApplyTask, canvasId, turnId),
  canvasCopilotMakeVideo: (canvasId, turnId, model) => ipcRenderer.invoke(IPC.canvasCopilotMakeVideo, canvasId, turnId, model),

  onVaultChanged: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.onVaultChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onVaultChanged, listener)
  },
  onUpdateStatus: (cb) => {
    const listener = (_e: unknown, status: UpdateStatus): void => cb(status)
    ipcRenderer.on(IPC.onUpdateStatus, listener)
    return () => ipcRenderer.removeListener(IPC.onUpdateStatus, listener)
  },
  onCliDraftsChanged: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.onCliDraftsChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onCliDraftsChanged, listener)
  },
  onCliTasksChanged: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.onCliTasksChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onCliTasksChanged, listener)
  },
  onCanvasDesignProgress: (cb) => {
    const listener = (_e: unknown, progress: Parameters<typeof cb>[0]): void => cb(progress)
    ipcRenderer.on(IPC.onCanvasDesignProgress, listener)
    return () => ipcRenderer.removeListener(IPC.onCanvasDesignProgress, listener)
  },
  onCanvasBackendStatus: (cb) => {
    const listener = (_e: unknown, status: Parameters<typeof cb>[0]): void => cb(status)
    ipcRenderer.on(IPC.onCanvasBackendStatus, listener)
    return () => ipcRenderer.removeListener(IPC.onCanvasBackendStatus, listener)
  },
  onCanvasAuthChanged: (cb) => {
    const listener = (_e: unknown, payload: Parameters<typeof cb>[0]): void => cb(payload)
    ipcRenderer.on(IPC.onCanvasAuthChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onCanvasAuthChanged, listener)
  },
  onCanvasContextBusy: (cb) => {
    const listener = (_e: unknown, payload: Parameters<typeof cb>[0]): void => cb(payload)
    ipcRenderer.on(IPC.onCanvasContextBusy, listener)
    return () => ipcRenderer.removeListener(IPC.onCanvasContextBusy, listener)
  },
  onTokenUsageChanged: (cb) => {
    const listener = (_e: unknown, usage: Parameters<typeof cb>[0]): void => cb(usage)
    ipcRenderer.on(IPC.onTokenUsageChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onTokenUsageChanged, listener)
  },
  onAiToolsChanged: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.onAiToolsChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onAiToolsChanged, listener)
  },
  takeProjectNotices: () => ipcRenderer.invoke(IPC.takeProjectNotices),
  onProjectNotice: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.onProjectNotice, listener)
    return () => ipcRenderer.removeListener(IPC.onProjectNotice, listener)
  },
  onCopilotChatChanged: (cb) => {
    const listener = (_e: unknown, payload: Parameters<typeof cb>[0]): void => cb(payload)
    ipcRenderer.on(IPC.onCopilotChatChanged, listener)
    return () => ipcRenderer.removeListener(IPC.onCopilotChatChanged, listener)
  }
}

contextBridge.exposeInMainWorld('caspian', api)
