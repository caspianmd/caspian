// Builds every canvas under app/canvases/<id>/ into app/canvases/<id>/dist/.
// Each canvas is a small standalone bundle (no Node, no Electron) that the host
// loads into a sandboxed iframe over the canvas:// protocol. This is deliberately
// a plain esbuild script, not a second Vite project per canvas — canvases are
// meant to be simple enough that a third-party dev can read this in five minutes.
import { build } from 'esbuild'
import { readdirSync, existsSync, mkdirSync, copyFileSync, writeFileSync, statSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const canvasesRoot = join(__dirname, '..', 'canvases')

const SHELL_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; background: transparent; overflow: hidden; height: 100%; }
      #root { height: 100%; }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script src="./renderer.js"></script>
  </body>
</html>
`

function copyDirRecursive(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = join(src, entry.name)
    const d = join(dest, entry.name)
    if (entry.isDirectory()) copyDirRecursive(s, d)
    else copyFileSync(s, d)
  }
}

async function buildCanvas(id) {
  const dir = join(canvasesRoot, id)
  const manifestPath = join(dir, 'canvas.json')
  if (!existsSync(manifestPath)) return

  const srcDir = join(dir, 'src')
  const entryCandidates = ['renderer.tsx', 'renderer.ts'].map((f) => join(srcDir, f))
  const entry = entryCandidates.find((p) => existsSync(p))
  if (!entry) {
    console.warn(`[build-canvases] skipping "${id}": no src/renderer.ts(x) found`)
    return
  }

  const distDir = join(dir, 'dist')
  mkdirSync(distDir, { recursive: true })

  await build({
    entryPoints: [entry],
    bundle: true,
    outfile: join(distDir, 'renderer.js'),
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    jsx: 'automatic',
    logLevel: 'info',
    loader: { '.glb': 'binary', '.css': 'text', '.png': 'dataurl' }
  })

  writeFileSync(join(distDir, 'renderer.html'), SHELL_HTML, 'utf-8')
  copyFileSync(manifestPath, join(distDir, 'canvas.json'))

  const assetsDir = join(dir, 'assets')
  if (existsSync(assetsDir) && statSync(assetsDir).isDirectory()) {
    copyDirRecursive(assetsDir, join(distDir, 'assets'))
  }

  console.log(`[build-canvases] built "${id}"`)
}

async function main() {
  if (!existsSync(canvasesRoot)) return
  const ids = readdirSync(canvasesRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_'))
    .map((e) => e.name)

  for (const id of ids) {
    await buildCanvas(id)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
