import { useEffect, useState } from 'react'
import type { OpenRouterKeyStatus } from '@shared/ipc'
import { api } from './api'

/** Sent after the key is saved or cleared, so everything that depends on it re-reads. */
export const KEY_CHANGED_EVENT = 'caspian-openrouter-key-changed'

/** Whether an OpenRouter key is set, and where from; null while loading. The key itself never
 *  reaches the renderer. */
export function useOpenRouterKey(): OpenRouterKeyStatus | null {
  const [status, setStatus] = useState<OpenRouterKeyStatus | null>(null)
  useEffect(() => {
    const load = (): void => void api.aiKeyStatus().then(setStatus).catch(() => undefined)
    load()
    window.addEventListener('focus', load)
    window.addEventListener(KEY_CHANGED_EVENT, load)
    return () => {
      window.removeEventListener('focus', load)
      window.removeEventListener(KEY_CHANGED_EVENT, load)
    }
  }, [])
  return status
}
