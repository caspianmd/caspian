import type { CaspianApi } from '@shared/ipc'

declare global {
  interface Window {
    caspian: CaspianApi
  }
}

export const api: CaspianApi = window.caspian
