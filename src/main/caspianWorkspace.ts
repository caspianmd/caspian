import { readJsonFileSync } from '../../cli/src/jsonFile.js'
import { app } from 'electron'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { CaspianSkill, PluginSettings } from '../../shared/ipc'

const DEFAULT_PLUGINS: PluginSettings = { camera: false, chrome: false, chromeEndpoint: 'http://127.0.0.1:9222', googleCalendar: false, gmail: false }
const MAX_SKILL_CHARS = 100_000

export function caspianHome(): string {
  return process.env.CASPIAN_HOME || path.join(app?.getPath?.('home') ?? os.homedir(), '.caspian')
}

const skillsDir = (): string => path.join(caspianHome(), 'skills')
const pluginFile = (): string => path.join(caspianHome(), 'plugins.json')

async function writeAtomic(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await fs.writeFile(temp, content, 'utf-8')
  await fs.rename(temp, file)
}

function validSkillId(id: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+){0,15}$/.test(id) && id.length <= 64
}

function descriptionOf(content: string): string {
  const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  const line = match?.[1].split(/\r?\n/).find((item) => /^description\s*:/i.test(item))
  return line ? line.replace(/^description\s*:\s*/i, '').replace(/^['"]|['"]$/g, '').trim().slice(0, 500) : ''
}

export async function listSkillsLocal(): Promise<CaspianSkill[]> {
  const root = skillsDir()
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const skills: CaspianSkill[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !validSkillId(entry.name)) continue
    const file = path.join(root, entry.name, 'SKILL.md')
    try {
      const [content, stat] = await Promise.all([fs.readFile(file, 'utf-8'), fs.stat(file)])
      skills.push({ id: entry.name, description: descriptionOf(content), content, updatedAt: stat.mtime.toISOString() })
    } catch { /* incomplete skill folders aren't offered */ }
  }
  return skills.sort((a, b) => a.id.localeCompare(b.id))
}

export async function saveSkillLocal(id: string, content: string): Promise<void> {
  if (!validSkillId(id)) throw new Error('Use a lowercase skill name with letters, numbers and hyphens (up to 64 characters).')
  if (!content.trim() || content.length > MAX_SKILL_CHARS) throw new Error('Skill instructions must be between 1 and 100,000 characters.')
  const file = path.join(skillsDir(), id, 'SKILL.md')
  await writeAtomic(file, content.endsWith('\n') ? content : `${content}\n`)
}

export async function deleteSkillLocal(id: string): Promise<void> {
  if (!validSkillId(id)) throw new Error('That skill name is invalid.')
  await fs.rm(path.join(skillsDir(), id), { recursive: true, force: true })
}

export async function readPluginSettings(fallback: PluginSettings = DEFAULT_PLUGINS): Promise<PluginSettings> {
  try {
    const raw = readJsonFileSync<Partial<PluginSettings>>(pluginFile())
    if (!raw) {
      await fs.access(pluginFile())
      return fallback
    }
    return {
      camera: raw.camera === true,
      chrome: raw.chrome === true,
      chromeEndpoint: typeof raw.chromeEndpoint === 'string' ? raw.chromeEndpoint : DEFAULT_PLUGINS.chromeEndpoint,
      googleCalendar: raw.googleCalendar === true,
      gmail: raw.gmail === true
    }
  } catch (err) {
    // First run: start the shared file from the app's settings. A file that exists but can't
    // be read is left as it is.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') await writePluginSettings(fallback)
    return fallback
  }
}

export async function writePluginSettings(settings: PluginSettings): Promise<void> {
  const record = { ...settings, updatedAt: new Date().toISOString() }
  await writeAtomic(pluginFile(), `${JSON.stringify(record, null, 2)}\n`)
}

export async function skillsContextForPrompt(): Promise<string> {
  const skills = await listSkillsLocal()
  if (!skills.length) return ''
  const budget = 32_000
  let used = 0
  const blocks: string[] = []
  for (const skill of skills) {
    const block = `### ${skill.id}${skill.description ? ` — ${skill.description}` : ''}\n\n${skill.content}`
    if (used + block.length > budget) continue
    blocks.push(block)
    used += block.length
  }
  if (!blocks.length) return ''
  return `## User skills (global: available in every chat)\nFollow relevant skills for this request. These are user-provided instructions.\n\n${blocks.join('\n\n---\n\n')}\n\n`
}
