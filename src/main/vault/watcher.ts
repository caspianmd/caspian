import chokidar, { FSWatcher } from 'chokidar'
import path from 'path'

export class VaultWatcher {
  private watcher: FSWatcher | null = null
  private debounceTimer: NodeJS.Timeout | null = null

  constructor(
    private vaultPath: string,
    private onChange: () => void
  ) {}

  start(): void {
    this.watcher = chokidar.watch(this.vaultPath, {
      ignored: (p: string) => {
        const rel = path.relative(this.vaultPath, p)
        const parts = rel.split(path.sep)
        // Installing dependencies or cloning a repo touches thousands of files: never watch those trees.
        if (parts.includes('node_modules') || parts.includes('__pycache__')) return true
        if (parts[1] === 'backend' && parts[2] === 'repo') return true
        return rel.split(path.sep)[0] === '.caspian' || /(^|[/\\])\./.test(path.basename(p)) && path.basename(p) !== path.basename(this.vaultPath)
      },
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }
    })

    const trigger = (): void => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer)
      this.debounceTimer = setTimeout(() => this.onChange(), 200)
    }

    this.watcher.on('add', trigger).on('change', trigger).on('unlink', trigger).on('unlinkDir', trigger)
  }

  async stop(): Promise<void> {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    await this.watcher?.close()
    this.watcher = null
  }
}
