/**
 * The "Your Git Repo" access token: encrypted at rest with Electron `safeStorage`, and handed
 * to git through its environment so it is never written into the mirror clone's config.
 * Pure (safeStorage is passed in), so it can be tested outside Electron.
 */

export interface SafeStore {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(encrypted: Buffer): string
}

const SEALED = 'enc:v1:'

const usable = (store: SafeStore | undefined): store is SafeStore => {
  try {
    return !!store && store.isEncryptionAvailable()
  } catch {
    return false
  }
}

/** What goes into the settings file: the ciphertext, or the token as it is where this
 *  computer has no encryption to offer. */
export function sealToken(token: string, store: SafeStore | undefined): string {
  if (!token || token.startsWith(SEALED) || !usable(store)) return token
  return SEALED + store.encryptString(token).toString('base64')
}

/** The token from a saved value. Values saved before encryption are plain and read as they
 *  are; one that can't be decrypted here (settings copied from another computer) reads as none. */
export function openToken(saved: string, store: SafeStore | undefined): string {
  if (!saved.startsWith(SEALED)) return saved
  if (!usable(store)) return ''
  try {
    return store.decryptString(Buffer.from(saved.slice(SEALED.length), 'base64'))
  } catch {
    return ''
  }
}

/** The value to save when the form sends `token`. A blank token that only reads blank
 *  because it couldn't be decrypted keeps the saved ciphertext. */
export function tokenToSave(token: string, previous: string, store: SafeStore | undefined): string {
  if (!token && previous && !openToken(previous, store)) return previous
  return sealToken(token, store)
}

/** The repository URL without any username or password. */
export function redactedUrl(repoUrl: string): string {
  try {
    const url = new URL(repoUrl.trim())
    url.username = ''
    url.password = ''
    return url.toString()
  } catch {
    return repoUrl
  }
}

/** The URL with the token as the basic-auth password. A username already in the saved URL
 *  (Bitbucket app passwords need the real account name) is kept; otherwise a placeholder —
 *  GitHub, GitLab and Gitea accept any non-empty one with a valid token. */
export function authenticatedUrl(repoUrl: string, token: string): string {
  let url: URL
  try {
    url = new URL(repoUrl.trim())
  } catch {
    throw new Error('That repository URL is not valid.')
  }
  if (url.protocol !== 'https:') throw new Error('Only https:// repository URLs are supported.')
  url.username = url.username || 'x-access-token'
  url.password = token.trim()
  return url.toString()
}

/** Environment that makes git use the token for this one command: the remote stays saved
 *  without it, and it never appears in the command line. */
export function gitAuthEnv(repoUrl: string, token: string): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${authenticatedUrl(repoUrl, token)}.insteadOf`,
    GIT_CONFIG_VALUE_0: redactedUrl(repoUrl)
  }
}

/** Git error text can quote a URL with its credentials; take them out. */
export const scrubCredentials = (text: string): string => text.replace(/\/\/[^/@\s'"]+@/g, '//***@')
