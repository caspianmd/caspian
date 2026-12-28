// Copies what installers ship from canvases/ into dist/canvases/ (package.json's extraResources):
// the files git tracks, plus each tracked canvas's built dist/. Anything else lying in a
// canvas folder on the build machine (chat history, saved versions, local data) stays out.
import { execFileSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'fs'
import { dirname, join, posix } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'dist', 'canvases')

function walk(rel) {
  if (!existsSync(join(root, rel))) return []
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const child = posix.join(rel, e.name)
    return e.isDirectory() ? walk(child) : [child]
  })
}

function sourceFiles() {
  if (existsSync(join(root, '.git'))) {
    return execFileSync('git', ['ls-files', '-z', '--', 'canvases'], { cwd: root, encoding: 'utf-8' })
      .split('\0')
      .filter(Boolean)
  }
  console.warn('[stage-canvases] not a git checkout: staging every file in canvases/ except versions/ and dot files')
  return walk('canvases').filter((f) => !/\/(dist|\.[^/]*)(\/|$)/.test(f))
}

const tracked = sourceFiles().filter((f) => !f.split('/').includes('versions') && existsSync(join(root, f)))

const files = new Set(tracked)
for (const manifest of tracked.filter((f) => /^canvases\/[^/_][^/]*\/canvas\.json$/.test(f))) {
  const dir = posix.dirname(manifest)
  for (const name of ['canvas.json', 'renderer.html', 'renderer.js']) {
    const built = `${dir}/dist/${name}`
    if (existsSync(join(root, built))) files.add(built)
  }
  for (const asset of tracked.filter((f) => f.startsWith(`${dir}/assets/`))) {
    const built = `${dir}/dist/${asset.slice(dir.length + 1)}`
    if (existsSync(join(root, built))) files.add(built)
  }
}

rmSync(out, { recursive: true, force: true })
for (const file of files) {
  const target = join(out, file.slice('canvases/'.length))
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join(root, file), target)
}
console.log(`[stage-canvases] staged ${files.size} files`)
