// Every test:* script in package.json, then the CLI's tests. Stops at the first failure.
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))
for (const name of Object.keys(scripts).filter((s) => s.startsWith('test:'))) {
  console.log(`\n=== ${name}`)
  execSync(`npm run -s ${name}`, { stdio: 'inherit' })
}
console.log('\n=== cli')
execSync('npm test --prefix cli', { stdio: 'inherit' })
