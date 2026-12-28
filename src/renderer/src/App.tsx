import { useEffect, useState } from 'react'
import { LoadingScreen } from './components/WaterWave'
import { LogoWordmark } from './components/Logo'
import { OnboardingWizard } from './components/OnboardingWizard'
import { PromptDialog } from './components/PromptDialog'
import { UpdateAvailableModal } from './components/UpdateAvailableModal'
import { api } from './lib/api'
import { AppShell } from './pages/AppShell'
import type { VaultInfo } from '@shared/types'
import type { UpdateStatus } from '@shared/ipc'

type Phase = 'loading' | 'no-vault' | 'app'


export default function App(): JSX.Element {
  const [vault, setVault] = useState<VaultInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [showCreateVault, setShowCreateVault] = useState(false)
  const [createVaultError, setCreateVaultError] = useState<string>()
  const [creatingVault, setCreatingVault] = useState(false)
  /** Shown once, right after the very first "Create a new folder" — never on
   *  opening an existing one, and never again once finished/skipped. */
  const [showOnboarding, setShowOnboarding] = useState(false)

  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' })
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const [installingUpdate, setInstallingUpdate] = useState(false)
  useEffect(() => {
    return api.onUpdateStatus((status) => {
      setUpdateStatus(status)
      // A fresh 'available' means a new check (startup or manual) found something —
      // re-show the prompt even if an earlier one for a different check was dismissed.
      if (status.state === 'available') {
        setUpdateDismissed(false)
        setInstallingUpdate(false)
      }
    })
  }, [])

  useEffect(() => {
    // A window opened via "Open in new window" already has a vault open in the main
    // process — pick that up directly instead of re-resolving lastVaultPath.
    void api.vaultGetCurrent().then((current) => {
      if (current) return void openVault(current)
      void api.vaultOpenLast().then((v) => {
        if (v) void openVault(v)
        else setPhase('no-vault')
      })
    })
  }, [])

  function openVault(v: VaultInfo): void {
    setVault(v)
    setPhase('app')
  }

  async function pickVault(): Promise<void> {
    const v = await api.vaultPickAndOpen()
    if (v) openVault(v)
  }

  async function createVault(name: string): Promise<void> {
    setCreatingVault(true)
    setCreateVaultError(undefined)
    try {
      const v = await api.vaultCreateNew(name)
      if (v) {
        setShowCreateVault(false)
        openVault(v)
        const prefs = await api.appGetPrefs()
        if (!prefs.onboardingCompleted) setShowOnboarding(true)
      }
    } catch (err) {
      setCreateVaultError(err instanceof Error ? err.message : 'Could not create the folder.')
    } finally {
      setCreatingVault(false)
    }
  }

  async function switchVault(vaultPath: string): Promise<void> {
    const v = await api.vaultOpenPath(vaultPath)
    if (v) openVault(v)
  }

  async function closeVault(): Promise<void> {
    await api.vaultClose()
    setVault(null)
    setPhase('no-vault')
  }

  const updateModal =
    updateStatus.state === 'available' && !updateDismissed ? (
      <UpdateAvailableModal
        info={updateStatus.info}
        status={updateStatus}
        installing={installingUpdate}
        onInstall={() => setInstallingUpdate(true)}
        onIgnore={() => setUpdateDismissed(true)}
      />
    ) : null

  const onboardingModal =
    showOnboarding && vault ? <OnboardingWizard workbenchPath={vault.path} onFinish={() => setShowOnboarding(false)} /> : null

  if (phase === 'loading') {
    return <LoadingScreen />
  }

  if (phase === 'no-vault') {
    return (
      <>
        <div className="welcome-screen drag-region">
          <div className="welcome-card">
            <LogoWordmark size={30} stacked />
            <h1>A place for your next idea.</h1>
            <p>Make something useful, explore a possibility, or pick up where you left off. Your work has a home here.</p>
            <div className="welcome-actions">
              <button className="btn btn-primary" onClick={() => void pickVault()}>
                Open a folder
              </button>
              <button
                className="btn"
                onClick={() => {
                  setCreateVaultError(undefined)
                  setShowCreateVault(true)
                }}
              >
                Start a new folder
              </button>
            </div>
          </div>

          {showCreateVault && (
            <PromptDialog
              title="Create a new folder"
              body="Pick a name, then choose where the folder should be created."
              initialValue="New Folder"
              confirmLabel="Create"
              busy={creatingVault}
              error={createVaultError}
              onConfirm={(name) => void createVault(name)}
              onCancel={() => setShowCreateVault(false)}
            />
          )}
        </div>
        {updateModal}
      </>
    )
  }

  if (vault) {
    return (
      <>
        <AppShell
          vault={vault}
          onCloseVault={() => void closeVault()}
          onSwitchVault={(path) => void switchVault(path)}
          onPickVault={() => void pickVault()}
        />
        {updateModal}
        {onboardingModal}
      </>
    )
  }

  return <div style={{ height: '100%' }} />
}
