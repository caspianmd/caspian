// Release preflight.
//   node scripts/release-check.mjs versions [vX.Y.Z]   both packages (and the tag) agree
//   node scripts/release-check.mjs notes vX.Y.Z        prints that version's CHANGELOG section
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf-8')
const fail = (message) => {
  console.error(`release-check: ${message}`)
  process.exit(1)
}
const [command, tag] = process.argv.slice(2)
const app = JSON.parse(read('package.json')).version
const cli = JSON.parse(read('cli/package.json')).version

if (command === 'versions') {
  if (app !== cli) fail(`package.json is ${app} but cli/package.json is ${cli}`)
  if (tag && tag !== `v${app}`) fail(`tag ${tag} doesn't match version ${app}`)
  console.log(`version ${app} ok`)
} else if (command === 'notes' && tag) {
  // A pre-release (-rc.1) may use the notes of the version it leads to.
  const version = tag.replace(/^v/, '')
  const lines = read('CHANGELOG.md').split(/\r?\n/)
  const start = [version, version.replace(/-.*/, '')]
    .map((v) => lines.findIndex((l) => l === `## ${v}` || l.startsWith(`## ${v} `)))
    .find((i) => i >= 0)
  if (start === undefined) fail(`CHANGELOG.md has no "## ${version}" section`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  const notes = rest.slice(0, end < 0 ? undefined : end).join('\n').trim()
  if (!notes) fail(`the CHANGELOG section for ${version} is empty`)
  console.log(notes)
} else {
  fail('usage: release-check.mjs versions [tag] | notes <tag>')
}
