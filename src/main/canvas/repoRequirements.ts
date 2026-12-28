import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { RepoRequirement } from '../../../shared/ipc'

/**
 * What a cloned repository needs from the user's computer that Caspian can't provide: programs (a Go or Rust
 * toolchain, a C++ compiler, a JDK...) and hardware (an NVIDIA GPU, a lot of RAM, one operating system). Checked
 * BEFORE any model work starts, so nobody spends a build on something that can't run here. Nothing in the repo is
 * executed — only files are read and a few `--version` probes are run.
 *
 * Programs are BLOCKING (the project can't work without them). Hardware and OS findings are read out of the README
 * by pattern, so they're only ever warnings — the user decides.
 */

type OsName = 'windows' | 'macos' | 'linux'
const OS_NAME: OsName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'

interface ToolDef {
  name: string
  probe: [string, string[]]
  url: string
  commands: Record<OsName, string[]>
}

const TOOLS: Record<string, ToolDef> = {
  go: {
    name: 'Go',
    probe: ['go', ['version']],
    url: 'https://go.dev/dl/',
    commands: {
      windows: ['winget install --id GoLang.Go -e', 'choco install golang'],
      macos: ['brew install go'],
      linux: ['sudo apt install golang-go', 'sudo dnf install golang']
    }
  },
  rust: {
    name: 'Rust (cargo)',
    probe: ['cargo', ['--version']],
    url: 'https://rustup.rs/',
    commands: {
      windows: ['winget install --id Rustlang.Rustup -e'],
      macos: ["curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh", 'brew install rustup'],
      linux: ["curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"]
    }
  },
  java: {
    name: 'Java (JDK)',
    probe: ['java', ['-version']],
    url: 'https://adoptium.net/',
    commands: {
      windows: ['winget install --id EclipseAdoptium.Temurin.21.JDK -e'],
      macos: ['brew install openjdk'],
      linux: ['sudo apt install default-jdk', 'sudo dnf install java-latest-openjdk-devel']
    }
  },
  ruby: {
    name: 'Ruby',
    probe: ['ruby', ['--version']],
    url: 'https://www.ruby-lang.org/en/downloads/',
    commands: {
      windows: ['winget install --id RubyInstallerTeam.RubyWithDevKit.3.3 -e'],
      macos: ['brew install ruby'],
      linux: ['sudo apt install ruby-full', 'sudo dnf install ruby']
    }
  },
  php: {
    name: 'PHP',
    probe: ['php', ['--version']],
    url: 'https://www.php.net/downloads',
    commands: {
      windows: ['winget install --id PHP.PHP.8.3 -e'],
      macos: ['brew install php'],
      linux: ['sudo apt install php-cli', 'sudo dnf install php-cli']
    }
  },
  dotnet: {
    name: '.NET SDK',
    probe: ['dotnet', ['--version']],
    url: 'https://dotnet.microsoft.com/download',
    commands: {
      windows: ['winget install --id Microsoft.DotNet.SDK.8 -e'],
      macos: ['brew install --cask dotnet-sdk'],
      linux: ['sudo apt install dotnet-sdk-8.0', 'sudo dnf install dotnet-sdk-8.0']
    }
  },
  cmake: {
    name: 'CMake',
    probe: ['cmake', ['--version']],
    url: 'https://cmake.org/download/',
    commands: {
      windows: ['winget install --id Kitware.CMake -e'],
      macos: ['brew install cmake'],
      linux: ['sudo apt install cmake', 'sudo dnf install cmake']
    }
  },
  cpp: {
    name: 'C/C++ build tools',
    // Windows has no compiler on PATH by design; vswhere (below) is what finds Visual Studio's.
    probe: process.platform === 'win32' ? ['vswhere', []] : ['cc', ['--version']],
    url:
      OS_NAME === 'windows'
        ? 'https://visualstudio.microsoft.com/visual-cpp-build-tools/'
        : OS_NAME === 'macos'
          ? 'https://developer.apple.com/xcode/resources/'
          : 'https://gcc.gnu.org/install/',
    commands: {
      windows: [
        'winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"'
      ],
      macos: ['xcode-select --install'],
      linux: ['sudo apt install build-essential', 'sudo dnf groupinstall "Development Tools"']
    }
  }
}

function run(cmd: string, args: string[], timeout = 6000): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err) => resolve(!err))
  })
}

/** Windows: is a Visual Studio install with the C++ toolset present? (vswhere ships with the VS installer.) */
async function hasWindowsCppTools(): Promise<boolean> {
  const pf = process.env['ProgramFiles(x86)'] ?? process.env.ProgramFiles
  if (!pf) return false
  const vswhere = path.join(pf, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  try {
    await fs.access(vswhere)
  } catch {
    return false
  }
  return new Promise((resolve) => {
    execFile(
      vswhere,
      ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => resolve(!err && stdout.trim().length > 0)
    )
  })
}

async function toolPresent(id: string): Promise<boolean> {
  if (id === 'cpp') {
    if (process.platform === 'win32') return hasWindowsCppTools()
    return (await run('cc', ['--version'])) || (await run('gcc', ['--version'])) || (await run('clang', ['--version']))
  }
  const [cmd, args] = TOOLS[id].probe
  return run(cmd, args)
}

function toolRequirement(id: string, why: string, met: boolean): RepoRequirement {
  const t = TOOLS[id]
  return { id, kind: 'tool', name: t.name, why, met, blocking: true, installUrl: t.url, installCommands: t.commands[OS_NAME] }
}

async function readText(file: string, max = 40_000): Promise<string> {
  try {
    return (await fs.readFile(file, 'utf-8')).slice(0, max)
  } catch {
    return ''
  }
}

/** Reads what the repo says it needs and probes this machine for it. */
export async function checkRepoRequirements(dir: string): Promise<RepoRequirement[]> {
  let names: string[] = []
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  const has = (n: string): boolean => names.includes(n)
  const hasExt = (ext: string): boolean => names.some((n) => n.toLowerCase().endsWith(ext))

  const readmeName = names.find((n) => /^readme(\.(md|markdown|rst|txt))?$/i.test(n))
  const readme = readmeName ? await readText(path.join(dir, readmeName)) : ''
  const requirementsTxt = await readText(path.join(dir, 'requirements.txt'), 20_000)
  const pyproject = await readText(path.join(dir, 'pyproject.toml'), 20_000)

  // ---- programs the repository's own code needs
  const wanted: { id: string; why: string }[] = []
  if (has('go.mod')) wanted.push({ id: 'go', why: 'This repository is written in Go — its program has to be built with Go before it can run.' })
  if (has('Cargo.toml')) wanted.push({ id: 'rust', why: 'This repository is written in Rust — its program has to be built with cargo before it can run.' })
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) {
    wanted.push({ id: 'java', why: 'This repository is a Java project and needs a JDK to build and run.' })
  }
  if (has('Gemfile')) wanted.push({ id: 'ruby', why: 'This repository is a Ruby project and needs Ruby to run.' })
  if (has('composer.json')) wanted.push({ id: 'php', why: 'This repository is a PHP project and needs PHP to run.' })
  if (hasExt('.csproj') || hasExt('.sln')) wanted.push({ id: 'dotnet', why: 'This repository is a .NET project and needs the .NET SDK to build and run.' })
  if (has('CMakeLists.txt')) {
    wanted.push({ id: 'cmake', why: 'This repository builds with CMake.' })
    wanted.push({ id: 'cpp', why: 'This repository contains C/C++ code that has to be compiled.' })
  } else if (has('binding.gyp')) {
    wanted.push({ id: 'cpp', why: 'This repository contains a native Node.js addon (binding.gyp) that has to be compiled.' })
  }

  const out: RepoRequirement[] = []
  const seen = new Set<string>()
  for (const w of wanted) {
    if (seen.has(w.id)) continue
    seen.add(w.id)
    out.push(toolRequirement(w.id, w.why, await toolPresent(w.id)))
  }

  // ---- hardware / operating system, read from the README (never blocking: it's the README's word, not proof)
  const hay = `${readme}\n${requirementsTxt}\n${pyproject}`

  const osOnly = readme.match(/\b(windows|macos|mac os|linux)[- ]only\b|\bonly (?:works|runs|supported) on (windows|macos|mac os|linux)\b/i)
  if (osOnly) {
    const said = (osOnly[1] ?? osOnly[2]).toLowerCase()
    const need: OsName = said.startsWith('mac') ? 'macos' : (said as OsName)
    if (need !== OS_NAME) {
      out.push({
        id: 'os',
        kind: 'hardware',
        name: `${need === 'macos' ? 'macOS' : need[0].toUpperCase() + need.slice(1)} only`,
        why: `The README says this only runs on ${need === 'macos' ? 'macOS' : need[0].toUpperCase() + need.slice(1)}; this computer runs ${OS_NAME === 'macos' ? 'macOS' : OS_NAME[0].toUpperCase() + OS_NAME.slice(1)}.`,
        met: false,
        blocking: false
      })
    }
  }

  if (/\bcuda\b|nvidia\s+gpu|requires?\s+(?:an?\s+)?(?:nvidia\s+)?gpu|\bcu1\d\d\b/i.test(hay)) {
    const gpu = await run('nvidia-smi', [], 8000)
    if (!gpu) {
      out.push({
        id: 'gpu',
        kind: 'hardware',
        name: 'NVIDIA GPU',
        why: 'The README mentions CUDA / an NVIDIA GPU, and none was found on this computer (nvidia-smi is missing or failed). It may run very slowly or not at all.',
        met: false,
        blocking: false
      })
    }
  }

  const ram = readme.match(/(?:require[sd]?|minimum|at least|need[s]?|recommend(?:ed)?)[^.\n]{0,40}?(\d{1,3})\s*GB\s*(?:of\s*)?(?:RAM|memory)/i)
  if (ram) {
    const needGb = parseInt(ram[1], 10)
    const haveGb = os.totalmem() / 1024 ** 3
    if (needGb > haveGb * 1.05) {
      out.push({
        id: 'ram',
        kind: 'hardware',
        name: `${needGb} GB of RAM`,
        why: `The README asks for about ${needGb} GB of RAM; this computer has ${haveGb.toFixed(0)} GB.`,
        met: false,
        blocking: false
      })
    }
  }

  return out
}

/** The requirements that make a build pointless: a missing program the repository can't run without. */
export function blockingUnmet(reqs: RepoRequirement[]): RepoRequirement[] {
  return reqs.filter((r) => !r.met && r.blocking)
}
