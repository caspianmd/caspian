import { dialog, shell } from 'electron'
import { readSidecar, writeSidecar } from './sidecar'
import { importAsset, resolveAssetUrl } from './assets'
import { callBackend } from './backendProcess'
import { buildCanvasUrl } from './canvasUrl'
import { currentPage, pageSummaries, pagesOf } from './pages'
import { usersAccess } from './registrationAccess'
import { SpaceError, spaceCall } from './spaces'
import { AuthError, endSession, registerUser, sessionUser, signInUser, startSession } from './userDatabase'
import type { AppState } from '../state'
import { readAppPrefs } from '../appSettings'
import { chromePageContext } from '../plugins'
import {
  METHOD_CAPABILITY,
  NOTES_REMOVED_MESSAGE,
  RETIRED_BRIDGE_METHODS,
  type AuthRegisterParams,
  type AuthSignInParams,
  type BridgeMethod
} from '../../../shared/types'

export class BridgeError extends Error {}

/**
 * The single chokepoint every canvas request passes through: approval check,
 * capability check, then the method itself.
 */
export async function dispatchBridgeCall(
  state: AppState,
  canvasId: string,
  method: BridgeMethod,
  params: unknown
): Promise<unknown> {
  const { vault, canvasManager } = state
  if (!vault) throw new BridgeError('No folder is open.')
  // Projects built before notes were removed still call the old note methods.
  if (RETIRED_BRIDGE_METHODS.includes(method)) throw new BridgeError(NOTES_REMOVED_MESSAGE)

  const manifest = canvasManager.getManifest(canvasId)
  if (!manifest) throw new BridgeError(`Unknown canvas "${canvasId}".`)
  if (!canvasManager.isApproved(canvasId)) throw new BridgeError(`Canvas "${canvasId}" is not approved.`)

  const requiredCap = METHOD_CAPABILITY[method]
  if (requiredCap && !canvasManager.hasCapability(canvasId, requiredCap)) {
    throw new BridgeError(`Canvas "${canvasId}" lacks capability "${requiredCap}" for "${method}".`)
  }

  switch (method) {
    case 'sidecar.read': {
      const data = await readSidecar(vault, canvasId)
      return { data }
    }

    case 'sidecar.write': {
      const { data } = params as { data: unknown }
      await writeSidecar(vault, canvasId, data)
      return { ok: true }
    }

    case 'asset.import': {
      if (!state.mainWindow) return null
      const { kind } = params as { kind?: 'image' | 'model' }
      return importAsset(state.mainWindow, vault, canvasId, kind ?? 'image')
    }

    case 'asset.url': {
      const { assetId } = params as { assetId: string }
      const url = await resolveAssetUrl(vault, canvasId, assetId)
      return { url }
    }

    case 'backend.call': {
      const { fn, args } = params as { fn: string; args?: unknown }
      const result = await callBackend(state, canvasId, fn, args)
      return { result }
    }

    // ---- Pages ----

    case 'page.list':
      return { pages: pageSummaries(manifest), current: currentPage(canvasId) }

    case 'page.open': {
      const { id } = (params ?? {}) as { id?: string }
      const page = pagesOf(manifest).find((p) => p.id === id)
      if (!page) throw new BridgeError(`This project has no page "${String(id)}".`)
      // The host UI navigates the iframe to `url`; the canvas:// handler applies the
      // sign-in rule when it serves it (see protocol.ts).
      return { ok: true, url: buildCanvasUrl(canvasId, page.file) }
    }

    case 'plugin.status': {
      const plugins = (await readAppPrefs()).plugins
      return { camera: plugins.camera && canvasManager.hasCapability(canvasId, 'camera'), chrome: plugins.chrome }
    }

    case 'plugin.chromeContext': {
      const plugins = (await readAppPrefs()).plugins
      if (!plugins.chrome) throw new BridgeError('Enable the Chrome plugin in Caspian to use it here.')
      try { return await chromePageContext(plugins.chromeEndpoint) }
      catch (err) { throw new BridgeError(err instanceof Error ? err.message : 'Could not connect to Chrome.') }
    }

    case 'plugin.chromeOpen': {
      const plugins = (await readAppPrefs()).plugins
      if (!plugins.chrome) throw new BridgeError('Enable the Chrome plugin in Caspian to use it here.')
      const { url } = params as { url: string }
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new BridgeError('Enter a valid web address.') }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new BridgeError('Only web addresses can be opened in Chrome.')
      const options = {
        type: 'question' as const,
        buttons: ['Open link', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        message: 'This project wants to open a link in your browser.',
        detail: parsed.href
      }
      const win = state.mainWindow
      const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
      if (response !== 0) throw new BridgeError('Opening the link was canceled.')
      await shell.openExternal(parsed.href)
      return { opened: true }
    }

    // ---- Users (User registration) ----

    case 'auth.currentUser':
    case 'auth.register':
    case 'auth.signIn':
    case 'auth.signOut':
    case 'auth.verifyEmail':
    case 'auth.resendVerification': {
      const access = await usersAccess(state, canvasId)
      if (!access.ok) throw new BridgeError(access.reason)
      try {
        if (method === 'auth.currentUser') return { user: await sessionUser(canvasId, access.dir) }
        // Inside Caspian there's no email step: every local account is already confirmed.
        if (method === 'auth.resendVerification') return { ok: true }
        if (method === 'auth.verifyEmail') {
          const user = await sessionUser(canvasId, access.dir)
          if (!user) throw new BridgeError('Sign in first.')
          return { user }
        }
        if (method === 'auth.signOut') {
          endSession(canvasId, 'page')
          return { ok: true }
        }
        const user =
          method === 'auth.register'
            ? await registerUser(access.dir, params as AuthRegisterParams)
            : await signInUser(access.dir, params as AuthSignInParams)
        startSession(canvasId, user)
        return { user }
      } catch (err) {
        if (err instanceof AuthError) throw new BridgeError(err.message)
        throw err
      }
    }

    default: {
      // ---- Spaces (User registration + "spaces"): see spaces.ts ----
      if (String(method).startsWith('space.')) {
        const access = await usersAccess(state, canvasId)
        if (!access.ok) throw new BridgeError(access.reason)
        try {
          const action = String(method).slice(6)
          const result = await spaceCall(access.dir, await sessionUser(canvasId, access.dir), action, params)
          return result
        } catch (err) {
          if (err instanceof SpaceError) throw new BridgeError(err.message)
          throw err
        }
      }
      throw new BridgeError(`Unknown bridge method "${String(method)}".`)
    }
  }
}
