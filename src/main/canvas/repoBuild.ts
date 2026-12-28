import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

/**
 * Go, Rust and Java repositories have to be compiled before anything can run. Caspian does that itself, once, when
 * the project's backend is installed — never the model, and never inside a 30-second backend call. Every built
 * program ends up in the project's `backend/bin/` folder, next to the Node adapter that starts it:
 *
 *   Go    → bin/<name>[.exe]           (one per `package main`: the repo root and each cmd/<x>)
 *   Rust  → bin/<name>[.exe]           (release build; its cargo `target/` folder is kept OUT of the project)
 *   Java  → bin/<file>.jar             (from Maven's target/ or Gradle's build/libs/)
 *
 * `planRepoBuild` describes that (for the build prompt) without running anything; `runRepoBuild` does it.
 */

export type CompiledKind = 'go' | 'rust' | 'java'
export const COMPILED_KINDS: CompiledKind[] = ['go', 'rust', 'java']
export const isCompiledKind = (k: string): k is CompiledKind => (COMPILED_KINDS as string[]).includes(k)

export const BIN_DIRNAME = 'bin'
const EXE = process.platform === 'win32' ? '.exe' : ''
const BUILD_TIMEOUT_MS = 15 * 60_000

interface BuildStep {
  label: string
  cmd: string
  args: string[]
  env?: NodeJS.ProcessEnv
}

export interface BuildPlan {
  kind: CompiledKind
  steps: BuildStep[]
  /** Files the adapter can start, relative to backend/ — `*` for a Java jar whose name isn't known yet. */
  outputs: string[]
  /** The paragraph added to the build prompt. */
  describe: string
}

const safeName = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '') || 'app'

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false)
}

async function isGoMain(file: string): Promise<boolean> {
  try {
    const text = await fs.readFile(file, 'utf-8')
    return /^\s*package\s+main\b/m.test(text.slice(0, 4000))
  } catch {
    return false
  }
}

/** Directories (relative to the repo) holding a Go `package main`: "." for the root, "cmd/<x>" for each command. */
async function goMainDirs(repoDir: string): Promise<string[]> {
  const found: string[] = []
  const hasMain = async (rel: string): Promise<boolean> => {
    let entries: string[] = []
    try {
      entries = await fs.readdir(path.join(repoDir, rel))
    } catch {
      return false
    }
    for (const f of entries) {
      if (f.endsWith('.go') && !f.endsWith('_test.go') && (await isGoMain(path.join(repoDir, rel, f)))) return true
    }
    return false
  }
  if (await hasMain('.')) found.push('.')
  try {
    for (const d of await fs.readdir(path.join(repoDir, 'cmd'), { withFileTypes: true })) {
      if (d.isDirectory() && (await hasMain(`cmd/${d.name}`))) found.push(`cmd/${d.name}`)
    }
  } catch {
    /* no cmd/ folder */
  }
  return found
}

function cargoBinNames(toml: string, fallback: string): string[] {
  const names = [...toml.matchAll(/^\s*\[\[bin\]\][^[]*?name\s*=\s*"([^"]+)"/gms)].map((m) => m[1])
  if (names.length > 0) return names
  const pkg = toml.match(/^\s*\[package\][^[]*?name\s*=\s*"([^"]+)"/ms)
  return [pkg ? pkg[1] : fallback]
}

/** What building this repository involves, or null when it isn't a compiled kind / nothing buildable was found. */
export async function planRepoBuild(repoDir: string, kind: string, displayName: string): Promise<BuildPlan | null> {
  const name = safeName(displayName)
  if (kind === 'go') {
    const mains = await goMainDirs(repoDir)
    if (mains.length === 0) return null
    const steps: BuildStep[] = []
    const outputs: string[] = []
    for (const dir of mains) {
      const base = dir === '.' ? name : path.basename(dir)
      outputs.push(`${BIN_DIRNAME}/${base}${EXE}`)
      steps.push({ label: `go build ${dir}`, cmd: 'go', args: ['build', '-o', `${BIN_DIRNAME}/${base}${EXE}`, dir === '.' ? '.' : `./${dir}`] })
    }
    return {
      kind: 'go',
      steps,
      outputs,
      describe:
        `Caspian compiles this Go program for you before the adapter first runs (go build). Built programs: ` +
        `${outputs.map((o) => `./${o}`).join(', ')} (relative to the backend folder — resolve them from the adapter's own folder, ` +
        `not the working directory). Start one with caspian.spawn(); do NOT try to build anything yourself.`
    }
  }
  if (kind === 'rust') {
    const toml = await fs.readFile(path.join(repoDir, 'Cargo.toml'), 'utf-8').catch(() => '')
    const bins = cargoBinNames(toml, name)
    return {
      kind: 'rust',
      steps: [{ label: 'cargo build --release', cmd: 'cargo', args: ['build', '--release'] }],
      outputs: bins.map((b) => `${BIN_DIRNAME}/${b}${EXE}`),
      describe:
        `Caspian compiles this Rust program for you before the adapter first runs (cargo build --release). Built programs: ` +
        `${bins.map((b) => `./${BIN_DIRNAME}/${b}${EXE}`).join(', ')} (relative to the backend folder — resolve them from the ` +
        `adapter's own folder). Start one with caspian.spawn(); do NOT try to build anything yourself.`
    }
  }
  if (kind === 'java') {
    const win = process.platform === 'win32'
    if (await exists(path.join(repoDir, 'pom.xml'))) {
      const wrapper = win ? 'mvnw.cmd' : 'mvnw'
      const cmd = (await exists(path.join(repoDir, wrapper))) ? path.join(repoDir, wrapper) : 'mvn'
      return {
        kind: 'java',
        steps: [{ label: 'mvn package', cmd, args: ['-q', '-DskipTests', 'package'] }],
        outputs: [`${BIN_DIRNAME}/*.jar`],
        describe: javaDescribe('Maven')
      }
    }
    const wrapper = win ? 'gradlew.bat' : 'gradlew'
    const cmd = (await exists(path.join(repoDir, wrapper))) ? path.join(repoDir, wrapper) : 'gradle'
    return {
      kind: 'java',
      steps: [{ label: 'gradle build', cmd, args: ['build', '-x', 'test', '--console=plain'] }],
      outputs: [`${BIN_DIRNAME}/*.jar`],
      describe: javaDescribe('Gradle')
    }
  }
  return null
}

const javaDescribe = (tool: string): string =>
  `Caspian builds this Java program for you before the adapter first runs (${tool}). The runnable jar(s) are copied to ` +
  `./${BIN_DIRNAME}/ in the backend folder — the file name isn't known yet, so the adapter picks the right .jar with ` +
  `fs.readdirSync at start-up (prefer one that is not "-sources"/"-javadoc"/"-plain"). Start it with ` +
  `caspian.spawn('java', ['-jar', jarPath]); do NOT try to build anything yourself.`

/** True when the project's built program(s) are missing and have to be (re)built. */
export async function repoBuildNeeded(backendDir: string): Promise<boolean> {
  const info = await readRepoInfo(backendDir)
  if (!info || !isCompiledKind(info.kind)) return false
  try {
    const files = await fs.readdir(path.join(backendDir, BIN_DIRNAME))
    return files.length === 0
  } catch {
    return true
  }
}

async function readRepoInfo(backendDir: string): Promise<{ kind: string; name: string } | null> {
  try {
    const j = JSON.parse(await fs.readFile(path.join(backendDir, 'repo.json'), 'utf-8')) as { kind?: string; name?: string; url?: string }
    if (!j.kind) return null
    return { kind: j.kind, name: j.name ?? (j.url ? j.url.split('/').pop() ?? 'app' : 'app') }
  } catch {
    return null
  }
}

async function runStep(step: BuildStep, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  try {
    const viaShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(step.cmd)
    await execFileAsync(viaShell ? `"${step.cmd}"` : step.cmd, step.args, {
      cwd,
      env: { ...process.env, ...env, ...step.env },
      timeout: BUILD_TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // .cmd / .bat wrappers (mvnw.cmd, gradlew.bat) need a shell on Windows.
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(step.cmd)
    })
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string; code?: string }
    if (e.code === 'ENOENT') {
      throw new Error(`Building needs "${step.cmd}" installed and on your PATH. Install it, restart Caspian, and try again.`)
    }
    const tail = `${e.stderr ?? ''}\n${e.stdout ?? ''}`.trim().split('\n').slice(-40).join('\n')
    throw new Error(`Building the repository failed (${step.label}):\n${tail || e.message}`)
  }
}

/** Builds the repository under `backend/repo/` and copies the result into `backend/bin/`. */
export async function runRepoBuild(backendDir: string, onProgress?: (stage: string, message?: string) => void): Promise<void> {
  const info = await readRepoInfo(backendDir)
  if (!info || !isCompiledKind(info.kind)) return
  const repoDir = path.join(backendDir, 'repo')
  const plan = await planRepoBuild(repoDir, info.kind, info.name)
  if (!plan) throw new Error("Couldn't find anything to build in this repository (no Go main package, Cargo.toml or Maven/Gradle project).")
  const binDir = path.join(backendDir, BIN_DIRNAME)
  await fs.mkdir(binDir, { recursive: true })

  // Rust's target/ can be gigabytes: keep it outside the project (a cache folder keyed by project).
  const cacheDir = path.join(os.tmpdir(), 'caspian-build', createHash('sha1').update(backendDir).digest('hex').slice(0, 12))
  const env: NodeJS.ProcessEnv = { CARGO_TARGET_DIR: path.join(cacheDir, 'cargo'), GOFLAGS: '-buildvcs=false' }

  for (const step of plan.steps) {
    onProgress?.('installing', `Building: ${step.label}…`)
    // Go writes straight into ../bin (relative to the repo folder); the other kinds are collected below.
    const s = plan.kind === 'go' ? { ...step, args: step.args.map((a) => (a.startsWith(`${BIN_DIRNAME}/`) ? path.join(binDir, path.basename(a)) : a)) } : step
    await runStep(s, repoDir, env)
  }

  if (plan.kind === 'rust') {
    const release = path.join(cacheDir, 'cargo', 'release')
    for (const out of plan.outputs) {
      const name = path.basename(out)
      await fs.copyFile(path.join(release, name), path.join(binDir, name)).catch(() => {
        throw new Error(`The build finished but ${name} wasn't produced (looked in ${release}).`)
      })
    }
  } else if (plan.kind === 'java') {
    const candidates = [path.join(repoDir, 'target'), path.join(repoDir, 'build', 'libs')]
    let copied = 0
    for (const dir of candidates) {
      for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
        if (f.endsWith('.jar') && !/-(sources|javadoc)\.jar$/.test(f) && !f.startsWith('original-')) {
          await fs.copyFile(path.join(dir, f), path.join(binDir, f))
          copied++
        }
      }
    }
    if (copied === 0) throw new Error("The build finished but produced no .jar file (looked in target/ and build/libs/).")
  } else {
    const made = await fs.readdir(binDir)
    if (made.length === 0) throw new Error('The build finished but produced no program.')
  }
}
