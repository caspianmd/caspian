import { promises as fs } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

/**
 * Output compaction for the shell commands a tool runs during a change: the command still runs
 * for real, but what reaches the model is cut down — noise removed, similar lines grouped,
 * redundancy truncated, repeats collapsed into counts. When that loses anything (or the
 * command failed) the raw output stays in `<repo>/.caspian/raw/`, and the compacted text ends
 * with its path, so the model can read every detail without re-running anything.
 *
 * Wiring (Claude Code only — the one tool with a hook to rewrite a command before it runs):
 * agentRun.ts hands Claude Code a PreToolUse hook (`caspian __hook`) that turns
 *   git push
 * into
 *   { git push
 *   } >'<raw dir>/<id>.log' 2>&1; <caspian> __compact '<raw dir>/<id>.log' $? <base64 of the command>
 * Braces, not a subshell, so a `cd` in the command still sticks. `__compact` prints the
 * compacted output and exits with the command's own exit code.
 */

/** Env var naming the raw-output folder; set on the tool's process by agentRun.ts. */
export const RAW_DIR_ENV = 'CASPIAN_RAW_DIR'

/** Above this many lines, the middle goes (head and tail stay). */
const MAX_LINES = 120
const HEAD_LINES = 50
const TAIL_LINES = 50
/** A run of this many lines that differ only in numbers is grouped. */
const GROUP_MIN = 5
const MAX_LINE_CHARS = 300
const GREP_PER_FILE = 8
/** Raw logs kept in the folder; older ones are pruned. */
const KEEP_RAW = 100

export interface Compacted {
  text: string
  /** Something beyond pure noise was left out — keep the raw output. */
  lossy: boolean
}

type Kind = 'git-push' | 'git-status' | 'git-sync' | 'git-read' | 'git' | 'test' | 'install' | 'ls' | 'grep' | 'other'

/** Programs whose output is worth compacting. Anything else runs untouched. */
const WRAPPED = new Set([
  'git', 'ls', 'find', 'tree', 'grep', 'rg', 'ag',
  'npm', 'npx', 'pnpm', 'yarn', 'bun',
  'jest', 'vitest', 'mocha', 'pytest', 'tsc', 'eslint', 'prettier',
  'cargo', 'go', 'make', 'pip', 'pip3', 'mvn', 'gradle', './gradlew', 'dotnet'
])

/** The first real program in a command: past `cd … &&` and leading `VAR=value`s. */
export function mainProgram(command: string): string | null {
  for (const segment of command.split(/&&|;/)) {
    const words = segment.trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
    if (!words.length || words[0] === 'cd') continue
    return words[0]
  }
  return null
}

/** Only known noisy programs, and never a command whose own control flow a wrapper could break
 *  (`exit`, a background `&`) or one that already decides where its output goes. */
export function shouldWrap(command: string): boolean {
  const program = mainProgram(command)
  if (!program || !WRAPPED.has(program.toLowerCase())) return false
  const unredirected = command.replace(/[0-9]?>&[0-9]/g, ' ')
  if (/\bexit\b/.test(command) || /&/.test(unredirected.replace(/&&/g, ' '))) return false
  // Its output is already being cut down or sent somewhere.
  if (/\|\s*(head|tail|wc|grep|less|more)\b|>/.test(unredirected)) return false
  // Long-running: wrapped, nothing would come back until it ended.
  if (/--watch\b|\b(dev|start|serve|preview)\b|\b(cargo|go)\s+run\b/.test(command)) return false
  return true
}

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** How bash starts caspian: the same runtime and script that are running now. Under the app's
 *  Electron, `ELECTRON_RUN_AS_NODE` makes that runtime act as plain Node. */
export function selfCommand(): string {
  const script = fileURLToPath(new URL('./cli.js', import.meta.url)).replace(/\\/g, '/')
  const exe = process.execPath.replace(/\\/g, '/')
  return `${process.versions.electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${shQuote(exe)} ${shQuote(script)}`
}

export function wrapCommand(command: string, rawFile: string): string {
  const file = shQuote(rawFile.replace(/\\/g, '/'))
  const b64 = Buffer.from(command, 'utf-8').toString('base64')
  return `{ ${command}\n} >${file} 2>&1; ${selfCommand()} __compact ${file} $? ${b64}`
}

/** True only for a command that is one test-runner invocation (a leading `cd` aside). Chains,
 *  pipes and anything that merely mentions "test" (`ls test`, `cat test/x.json`) are not: their
 *  output is real content, not test results. */
export function isTestRun(command: string): boolean {
  const segments = command
    .replace(/[0-9]?>&[0-9]/g, ' ')
    .split(/&&|\|\||[;|\n]/)
    .map((s) => s.trim())
    .filter((s) => s && !/^cd(\s|$)/.test(s))
  if (segments.length !== 1) return false
  const words = segments[0].split(/\s+/)
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift()
  const name = (w: string): string => w.replace(/^.*[\\/]/, '').replace(/\.(cmd|exe|bat)$/i, '')
  const program = name(words[0] ?? '')
  const args = words.slice(1)
  // The words that aren't options, or the value of an option naming where to run.
  const positional = args.filter((a, i) => !a.startsWith('-') && !/^(--prefix|--filter|--workspace|--cwd|-C|-w)$/.test(args[i - 1] ?? ''))
  const RUNNER = /^(jest|vitest|mocha|pytest|rspec|phpunit)$/
  if (RUNNER.test(program)) return true
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(program)) {
    let script = positional[0] ?? ''
    if (script === 'run' || script === 'run-script' || script === 'exec') script = positional[1] ?? ''
    return /^test(:[\w:.-]+)?$/.test(script) || (program === 'npm' && script === 't') || RUNNER.test(script)
  }
  if (program === 'npx' || program === 'bunx') return RUNNER.test(positional[0] ?? '')
  if (program === 'bundle') return args[0] === 'exec' && RUNNER.test(name(args[1] ?? ''))
  if (/^(python3?|py)$/.test(program)) return args[args.indexOf('-m') + 1] === 'pytest' && args.includes('-m')
  if (program === 'node') return args.includes('--test')
  if (['go', 'cargo', 'dotnet'].includes(program)) return positional[0] === 'test'
  if (['mvn', 'mvnw', 'gradle', 'gradlew'].includes(program)) return positional.some((a) => /(^|:)test$/.test(a))
  return false
}

function kindOf(command: string): Kind {
  const c = command.toLowerCase()
  const program = (mainProgram(command) ?? '').toLowerCase()
  if (program === 'git') {
    const sub = /\bgit\s+(?:-\S+\s+)*(\S+)/.exec(c)?.[1] ?? ''
    if (sub === 'push') return 'git-push'
    if (sub === 'status') return 'git-status'
    if (['pull', 'fetch', 'clone', 'checkout', 'switch', 'merge', 'rebase'].includes(sub)) return 'git-sync'
    if (['diff', 'log', 'show', 'blame'].includes(sub)) return 'git-read'
    return 'git'
  }
  if (isTestRun(command)) return 'test'
  if (/\b(npm|pnpm|bun)\s+(i|install|ci|add)\b|\byarn(\s+(install|add)\b|\s*$)|\bpip3?\s+install\b/.test(c)) return 'install'
  if (program === 'ls') return 'ls'
  if (['grep', 'rg', 'ag'].includes(program)) return 'grep'
  return 'other'
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][AB012]/g

/** Colour codes out; a progress line redrawn with `\r` keeps only its last state. */
export function cleanLines(raw: string): string[] {
  const lines = raw.replace(ANSI, '').split('\n').map((l) => {
    const t = l.replace(/\r+$/, '')
    return t.slice(t.lastIndexOf('\r') + 1).trimEnd()
  })
  while (lines.length && !lines[lines.length - 1]) lines.pop()
  while (lines.length && !lines[0]) lines.shift()
  return lines
}

const NOISE: RegExp[] = [
  /^(remote: )?(Enumerating|Counting|Compressing|Writing|Receiving|Resolving|Unpacking|Updating files|Checking out files|Filtering content)\b.*(\d+%|done\.?)/i,
  /^(remote: )?Total \d+ \(delta \d+\)/,
  /^remote:\s*$/,
  /^npm (WARN deprecated|notice)\b/,
  /^\d+ packages? (is|are) looking for funding/,
  /^\s*run `npm fund` for details/,
  /^(Downloading|Downloaded|Fetching|Compiling)\b.*\b\d+(\.\d+)?\s*(%|[kKMG]i?B)\b/,
  /^[\s|/\\\-#=█▓▒░>.]*\d{1,3}%[\s|/\\\-#=█▓▒░>.\d/A-Za-z:]*$/
]

const isNoise = (line: string): boolean => NOISE.some((r) => r.test(line))

/** `x (×N)` for identical neighbours; a single blank line between blocks. */
export function collapseRepeats(lines: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < lines.length; ) {
    let j = i + 1
    while (j < lines.length && lines[j] === lines[i]) j++
    const n = j - i
    if (!lines[i]) out.push('')
    else out.push(n > 1 ? `${lines[i]}  (×${n})` : lines[i])
    i = j
  }
  return out
}

/** Neighbouring lines that differ only in numbers or hashes become the first two plus a count. */
export function groupSimilar(lines: string[]): { lines: string[]; lossy: boolean } {
  const shape = (l: string): string => l.replace(/\b[0-9a-f]{7,40}\b/gi, '#').replace(/\d+(\.\d+)?/g, '#')
  const out: string[] = []
  let lossy = false
  for (let i = 0; i < lines.length; ) {
    let j = i + 1
    const s = shape(lines[i])
    while (j < lines.length && lines[i] && shape(lines[j]) === s) j++
    if (j - i >= GROUP_MIN) {
      out.push(lines[i], lines[i + 1], `  … +${j - i - 2} similar lines`)
      lossy = true
    } else out.push(...lines.slice(i, j))
    i = j
  }
  return { lines: out, lossy }
}

export function truncate(lines: string[]): { lines: string[]; lossy: boolean } {
  let lossy = false
  const clipped = lines.map((l) => {
    if (l.length <= MAX_LINE_CHARS) return l
    lossy = true
    return `${l.slice(0, MAX_LINE_CHARS)}… (+${l.length - MAX_LINE_CHARS} chars)`
  })
  if (clipped.length <= MAX_LINES) return { lines: clipped, lossy }
  const omitted = clipped.length - HEAD_LINES - TAIL_LINES
  return { lines: [...clipped.slice(0, HEAD_LINES), `… ${omitted} lines omitted …`, ...clipped.slice(-TAIL_LINES)], lossy: true }
}

/** `git push` that worked: one `ok <branch>` per ref. */
function gitPush(lines: string[]): string[] | null {
  if (lines.some((l) => /^Everything up-to-date/.test(l))) return ['ok (up to date)']
  const refs = lines
    .map((l) => /^\s*[+* -]?\s*(?:[0-9a-f]+\.\.\.?[0-9a-f]+|\[new (?:branch|tag)\])\s+\S+\s+->\s+(\S+)/.exec(l)?.[1])
    .filter((r): r is string => !!r)
  return refs.length ? refs.map((r) => `ok ${r}`) : null
}

const GIT_HINT = /^\s*\(use "git [^"]*"( or "git [^"]*")*( to [^)]*)?\)\s*$/

/** Lines that only say a test passed. */
const PASSING = /^\s*(✓|✔|√|PASS\b|ok \d+ |--- PASS|=== (RUN|PAUSE|CONT)\b|test \S+ \.\.\. ok$|.*\bPASSED\b|\.+$)/
/** Lines only a finished test run prints, with its counts: node:test (spec and TAP), jest,
 *  vitest, mocha, pytest, cargo, go, dotnet, maven, rspec, phpunit. */
const RESULTS: RegExp[] = [
  /^\s*(ℹ|#) (pass|fail) \d+$/,
  /^\s*(Tests:|Test Files|Tests)\s+.*\b\d+ (passed|failed)\b/,
  /^\s*\d+ (passing|failing)\b/,
  /^(=+ )?.*\b\d+ (passed|failed)\b.* in [\d.]+s\b.*$/,
  /^\s*test result: (ok|FAILED)\. \d+ passed/,
  /^(ok|FAIL)\s+\S+\s+([\d.]+s|\(cached\))/,
  /^(Passed|Failed)!\s+-\s+Failed:\s+\d+/,
  /\bTests run: \d+, Failures: \d+/,
  /^\d+ examples?, \d+ failures?\b/,
  /^(OK \(\d+ tests?, \d+ assertions?\)|Tests: \d+, Assertions: \d+)/
]
const isResult = (line: string): boolean => RESULTS.some((r) => r.test(line))

/** Other lines of a run's totals, kept beside the counts. */
const SUMMARY = /^\s*((ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo) \d+|Tests?:|Test Suites:|Test Files\b|Tests\s+\d+|test result:|=+ .*\b(passed|failed|errors?)\b.* =+$|\d+ (passing|failing|pending)\b|ok\s+\S+\s+[\d.]+s$|FAIL\b|PASS$|ok$)/

/** Cuts a test run down to what matters — or returns it untouched when no results can be read
 *  from it, so output is never replaced by a guess. */
function testOutput(lines: string[], ok: boolean): string[] {
  if (!lines.some(isResult)) return lines
  if (ok) return lines.filter((l) => (isResult(l) || SUMMARY.test(l)) && !/^\s*(ℹ|#) \w+ 0$/.test(l)).map((l) => l.trim())
  return lines.filter((l) => !PASSING.test(l) && !/^\s*ℹ (duration_ms|\w+ 0$)/.test(l))
}

/** `drwxr-xr-x 2 me staff 64 Oct 7 10:00 src` → `src/`. */
function lsOutput(lines: string[]): string[] {
  const LONG = /^([-dlcbps])[rwxsStT-]{9}[@+.]?\s+\d+\s+\S+\s+\S+\s+[\d,]+\s+\w{3}\s+\d{1,2}\s+[\d:]{4,5}\s+(.+)$/
  if (!lines.some((l) => LONG.test(l))) return lines
  return lines
    .filter((l) => !/^total \d+/.test(l))
    .map((l) => {
      const m = LONG.exec(l)
      if (!m) return l
      if (m[2] === '.' || m[2] === '..') return ''
      return m[1] === 'd' ? `${m[2]}/` : m[2]
    })
    .filter(Boolean)
}

/** `file:12:text` lines grouped under their file, a few matches per file. */
function grepOutput(lines: string[]): { lines: string[]; lossy: boolean } {
  const HIT = /^((?:[A-Za-z]:)?[^:]+):(\d+):(.*)$/
  if (!lines.length || lines.filter((l) => HIT.test(l)).length < lines.length / 2) return { lines, lossy: false }
  const out: string[] = []
  let lossy = false
  let current = ''
  let count = 0
  let hidden = 0
  const flush = (): void => {
    if (hidden) out.push(`  … +${hidden} more`)
    hidden = 0
  }
  for (const l of lines) {
    const m = HIT.exec(l)
    if (!m) {
      out.push(l)
      continue
    }
    if (m[1] !== current) {
      flush()
      current = m[1]
      count = 0
      out.push(current)
    }
    if (++count <= GREP_PER_FILE) out.push(`  ${m[2]}: ${m[3].trim()}`)
    else {
      hidden++
      lossy = true
    }
  }
  flush()
  return { lines: out, lossy }
}

export function compactOutput(command: string, raw: string, exitCode: number): Compacted {
  const kind = kindOf(command)
  const ok = exitCode === 0
  let lines = cleanLines(raw).filter((l) => !isNoise(l))
  let lossy = false

  if (kind === 'git-push' && ok) {
    const short = gitPush(lines)
    if (short) return { text: short.join('\n'), lossy: false }
  }
  if (kind.startsWith('git')) lines = lines.filter((l) => !GIT_HINT.test(l))
  if (kind === 'test') {
    const kept = testOutput(lines, ok)
    // Anything dropped, even from a passing run, keeps the raw log.
    lossy = kept.length < lines.length
    lines = kept
  }
  if (kind === 'install') {
    const satisfied = lines.filter((l) => /^Requirement already satisfied:/.test(l)).length
    if (satisfied > 1) lines = [...lines.filter((l) => !/^Requirement already satisfied:/.test(l)), `Requirement already satisfied: ${satisfied} packages`]
  }
  if (kind === 'ls') lines = lsOutput(lines)
  if (kind === 'grep') {
    const g = grepOutput(lines)
    lines = g.lines
    lossy ||= g.lossy
  }

  lines = collapseRepeats(lines)
  // Diffs, logs and listings mean every line; similar-looking ones aren't noise there.
  if (!['git-read', 'git-status', 'ls', 'grep'].includes(kind)) {
    const g = groupSimilar(lines)
    lines = g.lines
    lossy ||= g.lossy
  }
  const t = truncate(lines)
  lossy ||= t.lossy
  return { text: t.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), lossy }
}

// ── The two entry points bash calls (see cli.ts) ─────────────────────────────

/** `<repo>/.caspian/raw`, created with `.caspian/` git-ignored — raw logs never show up as
 *  changed files. */
export async function ensureRawDir(root: string): Promise<string> {
  const caspianDir = path.join(root, '.caspian')
  const dir = path.join(caspianDir, 'raw')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(caspianDir, '.gitignore'), '*\n', { flag: 'wx' }).catch(() => undefined)
  return dir
}

/** PreToolUse hook: reads Claude Code's JSON on stdin, prints the rewrite (or nothing). */
export async function runHook(stdin: string): Promise<string> {
  const dir = process.env[RAW_DIR_ENV]
  if (!dir) return ''
  let input: { tool_name?: string; tool_input?: { command?: unknown } }
  try {
    input = JSON.parse(stdin)
  } catch {
    return ''
  }
  const command = input.tool_input?.command
  if (input.tool_name !== 'Bash' || typeof command !== 'string' || !shouldWrap(command)) return ''
  await fs.mkdir(dir, { recursive: true })
  await pruneRaw(dir)
  const slug = (mainProgram(command) ?? 'cmd').replace(/[^A-Za-z0-9]+/g, '').slice(0, 20) || 'cmd'
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${slug}-${Math.random().toString(36).slice(2, 6)}.log`)
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: { ...input.tool_input, command: wrapCommand(command, file) }
    }
  })
}

async function pruneRaw(dir: string): Promise<void> {
  const logs = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith('.log')).sort()
  for (const n of logs.slice(0, Math.max(0, logs.length - KEEP_RAW))) await fs.rm(path.join(dir, n), { force: true }).catch(() => undefined)
}

/** After the command: the compacted output on stdout; the raw file kept only when it holds
 *  something the compacted text doesn't. Returns the command's exit code. */
export async function runCompact(file: string, rc: string, b64: string): Promise<{ text: string; code: number }> {
  const code = Number.parseInt(rc, 10) || 0
  const command = Buffer.from(b64 ?? '', 'base64').toString('utf-8')
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf-8')
  } catch {
    return { text: '', code }
  }
  const c = compactOutput(command, raw, code)
  const clean = cleanLines(raw)
  const rawLines = clean.length
  // A failure keeps its raw output whenever anything at all was left out; a success only when
  // more than noise was.
  const keep = code !== 0 ? c.text !== clean.join('\n').trim() : c.lossy
  if (!keep) {
    await fs.rm(file, { force: true }).catch(() => undefined)
    return { text: code !== 0 ? `${c.text ? `${c.text}\n` : ''}[exit ${code}]` : c.text, code }
  }
  const footer = `[${code !== 0 ? `exit ${code} · ` : ''}full output, ${rawLines} line${rawLines === 1 ? '' : 's'}: ${file.replace(/\\/g, '/')}]`
  return { text: c.text ? `${c.text}\n${footer}` : footer, code }
}
