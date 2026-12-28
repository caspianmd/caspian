import { promises as fs } from 'fs'
import path from 'path'
import type { RepoFit, RepoFitReason, RepoRequirement } from '../../../shared/ipc'
import { isCompiledKind } from './repoBuild'

/**
 * "How likely is this repository to work?" — a rule-of-thumb rating shown on the review screen before anything is
 * built. It reads the repo's files and README (never runs anything) for the things that decide whether a thin
 * adapter plus a UI can drive it: does it have something to call (a CLI, server or API), or does it need a desktop
 * window, a database, a GPU, credentials? It is a heuristic and says so — a rating, not a guarantee.
 */

async function readText(file: string, max = 30_000): Promise<string> {
  try {
    return (await fs.readFile(file, 'utf-8')).slice(0, max)
  } catch {
    return ''
  }
}

const SERVICES = /\b(postgres(?:ql)?|mysql|mariadb|redis|mongo(?:db)?|rabbitmq|kafka|elasticsearch|clickhouse|cassandra)\b/i
const GUI_DEPS = /\b(electron|tkinter|pyqt\d?|pyside\d?|wxpython|kivy|pygame|gtk|tauri|javafx|swing)\b/i
const SERVER_HINTS =
  /\b(flask|fastapi|django|uvicorn|gunicorn|streamlit|gradio|starlette|aiohttp|express|fastify|koa|hono|nestjs|next|gin-gonic|labstack\/echo|gofiber|actix-web|axum|rocket|spring-boot|http\.ListenAndServe)\b/i

export async function assessRepoFit(
  dir: string,
  kind: string,
  requirements: RepoRequirement[],
  stats: { fileCount: number; sizeBytes: number }
): Promise<RepoFit> {
  let names: string[] = []
  try {
    names = await fs.readdir(dir)
  } catch {
    /* fall through with no files */
  }
  const has = (n: string): boolean => names.includes(n)
  const readmeName = names.find((n) => /^readme(\.(md|markdown|rst|txt))?$/i.test(n))
  const readme = readmeName ? await readText(path.join(dir, readmeName)) : ''
  const manifests = (
    await Promise.all(
      ['package.json', 'requirements.txt', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml', '.env.example']
        .filter(has)
        .map((n) => readText(path.join(dir, n), 12_000))
    )
  ).join('\n')
  const hay = `${readme}\n${manifests}`

  const reasons: RepoFitReason[] = []
  const good = (text: string): number => reasons.push({ text, tone: 'good' })
  const caution = (text: string): number => reasons.push({ text, tone: 'caution' })
  const risk = (text: string): number => reasons.push({ text, tone: 'risk' })

  // ---- what there is to drive
  const hasCmdDir = names.includes('cmd')
  const hasCliHint = /\b(usage|command[- ]line|\bcli\b|--help|argparse|click|typer|cobra|clap|commander|yargs)\b/i.test(hay)
  const hasServer = SERVER_HINTS.test(manifests) || /\b(rest api|http api|listens on|localhost:\d{2,5}|--port|web (?:ui|interface|server))\b/i.test(readme)
  if (hasServer) good('It runs as a server or has an API — a UI can talk to it directly.')
  if (hasCliHint || hasCmdDir) good('It has a command-line interface — Caspian can run its commands and show the results.')
  if (!hasServer && !hasCliHint && !hasCmdDir) {
    caution("No command-line tool, server or API was found — it looks like a library, so the UI will call its functions and may need to guess how to use them.")
  }
  if (readme.length > 1500) good('It has a detailed README to build from.')
  else if (readme.length < 300) caution('The README is short or missing, so there is little to go on for what it does and how it runs.')

  // ---- things that make a thin adapter hard
  if (GUI_DEPS.test(manifests)) {
    risk('It looks like a desktop app with its own window. A UI in Caspian can\'t show that window — only whatever it exposes as a command or server.')
  }
  const compose = await readText(path.join(dir, has('compose.yml') ? 'compose.yml' : has('docker-compose.yml') ? 'docker-compose.yml' : 'docker-compose.yaml'))
  if (SERVICES.test(compose) || /\brequires?\b[^.\n]{0,60}\b(postgres(?:ql)?|mysql|redis|mongo(?:db)?|rabbitmq|kafka|elasticsearch)\b/i.test(readme)) {
    risk('It needs a database or other service running alongside it (Docker or a local install). Caspian won\'t start those for you.')
  }
  const env = await readText(path.join(dir, '.env.example'), 6000)
  if (/(API_?KEY|TOKEN|SECRET|PASSWORD)\s*=/i.test(env) || /\b(api key|access token)\b[^.\n]{0,40}\brequired\b/i.test(readme)) {
    caution('It needs keys or credentials (see its .env.example). You will have to supply them, and the project has no place to store them yet.')
  }

  // ---- language / build
  if (isCompiledKind(kind)) {
    caution(`It is a ${kind === 'go' ? 'Go' : kind === 'rust' ? 'Rust' : 'Java'} program: Caspian compiles it first, which can take several minutes and depends on its build working unchanged here.`)
  } else if (kind === 'python' || kind === 'node') {
    good(`${kind === 'python' ? 'Python' : 'Node.js'} repositories are what Caspian handles best.`)
  }
  if (stats.sizeBytes > 60 * 1024 * 1024 || stats.fileCount > 8000) caution('It is large, so cloning, analysing and building will be slow.')

  // ---- this computer
  const blocking = requirements.filter((r) => !r.met && r.blocking)
  const warns = requirements.filter((r) => !r.met && !r.blocking)
  if (blocking.length > 0) risk(`This computer is missing ${blocking.map((b) => b.name).join(', ')}, which it needs before anything can run.`)
  for (const w of warns) caution(`${w.name}: ${w.why}`)

  const level: RepoFit['level'] = reasons.some((r) => r.tone === 'risk') ? 'risky' : reasons.some((r) => r.tone === 'caution') ? 'fair' : 'good'
  // Positives first would bury the warnings; show the worst news first.
  const order = { risk: 0, caution: 1, good: 2 } as const
  reasons.sort((a, b) => order[a.tone] - order[b.tone])
  return { level, reasons }
}
