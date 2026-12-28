import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'
import { parseJsonExport, parseJsonLines, parseTextExport } from '../src/imports/parse.js'
import { commitImport, copyImportLinks, importLibrary, importedContext, importedItems, prepareImport } from '../src/imports/store.js'

async function sandbox(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'caspian-import-test-'))
  try { await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

test('ChatGPT follows the active branch, omits system/reasoning/tools, and retains visible text', () => {
  const [item] = parseJsonExport({ id: 'chat-1', title: 'My chat', current_node: 'chosen', mapping: {
    root: { parent: null, message: { author: { role: 'system' }, content: { parts: ['system secret'] } } },
    user: { parent: 'root', message: { author: { role: 'user' }, content: { parts: ['Question'] } } },
    rejected: { parent: 'user', message: { author: { role: 'assistant' }, content: { parts: ['Old branch'] } } },
    chosen: { parent: 'user', message: { author: { role: 'assistant' }, content: { parts: ['Chosen answer', { type: 'image', text: 'image bytes' }] } } }
  } }, 'conversations.json')
  assert.equal(item.provider, 'ChatGPT')
  assert.deepEqual(item.messages?.map((m) => m.text), ['Question', 'Chosen answer'])
})

test('Claude, Grok, Gemini/API and generic multi-chat exports are understood', () => {
  const [claude] = parseJsonExport([{ uuid: 'c1', name: 'Claude chat', chat_messages: [
    { sender: 'human', text: 'Hello' }, { sender: 'assistant', content: [{ type: 'text', text: 'Hi' }, { type: 'thinking', text: 'private' }] }
  ] }], 'conversations.json')
  assert.deepEqual(claude.messages?.map((m) => m.text), ['Hello', 'Hi'])
  const [grok] = parseJsonExport({ conversations: [{ conversation: { id: 'g1', title: 'Grok chat' }, responses: [
    { response: { isHuman: true, message: 'Question' } }, { response: { isHuman: false, message: 'Answer' } }
  ] }] }, 'grok.json')
  assert.deepEqual(grok.messages?.map((m) => m.role), ['user', 'assistant'])
  const items = parseJsonExport({ chats: [{ title: 'Gemini export', messages: [
    { role: 'user', parts: [{ text: 'Hello' }] }, { role: 'model', parts: [{ text: 'Hi' }, { thought: true, text: 'reasoning' }] }
  ] }, { title: 'Other tool', messages: [{ role: 'user', content: 'Another' }] }] }, 'export.json')
  assert.equal(items.length, 2)
  assert.equal(items[0].messages?.[1].text, 'Hi')
  assert.deepEqual(parseJsonExport({ token: 'must not be imported', other: 5 }, 'auth.json'), [])
})

test('Codex avoids event/response duplicates; Claude Code excludes sidechains and tool results', () => {
  const codex = parseJsonLines([
    { type: 'session_meta', payload: { id: 'codex-1' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Hello' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] } }
  ].map((x) => JSON.stringify(x)).join('\n'), 'rollout.jsonl')
  assert.equal(codex.items[0].provider, 'Codex')
  assert.equal(codex.items[0].messages?.length, 2)
  const claude = parseJsonLines([
    { type: 'user', sessionId: 'cc', message: { role: 'user', content: 'Hello' } },
    { type: 'assistant', sessionId: 'cc', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] } },
    { type: 'user', sessionId: 'cc', isSidechain: true, message: { role: 'user', content: 'sidechain' } },
    { type: 'user', sessionId: 'cc', message: { role: 'user', content: [{ type: 'tool_result', content: 'Do not import this' }] } }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n{broken', 'claude.jsonl')
  assert.equal(claude.items[0].messages?.length, 2)
  assert.equal(claude.warnings.length, 1)
})

test('Gemini CLI replay applies patches, removals, and rewind records', () => {
  const rows = [
    { sessionId: 'gemini-1', projectHash: 'p' },
    { id: 'u', type: 'user', content: [{ text: 'Hello' }] },
    { id: 'a', type: 'gemini', content: 'Old' },
    { $patch: { id: 'a', content: 'Updated' } },
    { id: 'extra', type: 'gemini', content: 'Removed' },
    { $rewindTo: 'a' }
  ]
  const result = parseJsonLines(rows.map((x) => JSON.stringify(x)).join('\n'), 'session.jsonl')
  assert.deepEqual(result.items[0].messages?.map((m) => m.text), ['Hello', 'Updated'])
})

test('re-import, moved files, growing transcripts, and concurrent imports do not duplicate history', async () => sandbox(async (home) => {
  const target = path.join(home, 'project')
  const exportOf = (content: string[]) => ({ sessionId: 'same', projectHash: 'p', messages: content.map((text, i) => ({ type: i % 2 ? 'gemini' : 'user', content: text })) })
  const first = parseJsonExport(exportOf(['Hello', 'Hi', 'Hello']), 'one.json')
  const a = await commitImport(first, target, home)
  assert.equal(a.added, 1)
  const moved = parseJsonExport(exportOf(['Hello', 'Hi', 'Hello']), 'another-location.json')
  const repeat = await commitImport(moved, target, home)
  assert.equal(repeat.skipped, 1)
  assert.equal((await importedItems(target, home))[0].messages?.length, 3, 'intentional repeated messages remain')
  const grown = parseJsonExport(exportOf(['Hello', 'Hi', 'Hello', 'New reply']), 'one.json')
  await Promise.all([commitImport(grown, target, home), commitImport(grown, target, home)])
  assert.equal((await importedItems(target, home))[0].messages?.length, 4)
  assert.equal((await importLibrary(home)).length, 1)
  const secondTarget = path.join(home, 'desktop-project')
  await commitImport(await importLibrary(home), secondTarget, home)
  assert.equal((await importedItems(secondTarget, home)).length, 1)
  assert.match(await importedContext(secondTarget, 1000, home), /New reply/)
  await copyImportLinks(secondTarget, path.join(home, 'renamed-project'), home)
  assert.equal((await importedItems(path.join(home, 'renamed-project'), home)).length, 1)
}))

test('skills retain resources, preserve conflicting names, skip identical contents and are global', async () => sandbox(async (home) => {
  const one = parseTextExport('---\nname: my-skill\n---\nUse resources/template.txt', 'old/my-skill/SKILL.md')[0]
  one.resources = [{ name: 'resources/template.txt', data: Buffer.from('template').toString('base64') }]
  const result = await commitImport([one], 'project', home)
  assert.equal(result.skills, 1)
  assert.equal(await readFile(path.join(home, 'skills/my-skill/resources/template.txt'), 'utf8'), 'template')
  assert.equal((await commitImport([one], 'project', home)).skipped, 1)
  const conflict = parseTextExport('---\nname: my-skill\n---\nDifferent instructions', 'new/my-skill/SKILL.md')[0]
  assert.equal((await commitImport([conflict], 'project', home)).skills, 1)
  assert.match(await readFile(path.join(home, 'skills/my-skill/SKILL.md'), 'utf8'), /Use resources/)
  one.resources = [{ name: '../escape.txt', data: '' }]
  await assert.rejects(commitImport([one], 'project', home), /Unsafe/)
}))

test('ZIP/folder import previews preserve skills, reject unfamiliar JSON, and never execute HTML', async () => sandbox(async (home) => {
  const zip = new JSZip()
  zip.file('conversations.json', JSON.stringify([{ messages: [{ role: 'user', content: 'Imported chat' }] }]))
  zip.file('skill/SKILL.md', '---\nname: zip-skill\n---\nUse template.txt')
  zip.file('skill/template.txt', 'Template')
  zip.file('unknown.json', '{"unrecognized":true}')
  zip.file('notes.html', '<html><body><script>evil()</script><p>Visible chat</p></body></html>')
  zip.file('chat.html', '<html><body>Duplicate copy of the chat</body></html>')
  const file = path.join(home, 'export.zip')
  await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const prepared = await prepareImport([file])
  assert.equal(prepared.items.length, 3)
  assert.equal(prepared.items.find((i) => i.kind === 'skill')?.resources?.length, 1)
  assert.ok(prepared.warnings.some((w) => w.includes('unknown.json')))
  assert.ok(prepared.warnings.some((w) => w.includes('HTML copy')))
  assert.equal(prepared.items.find((i) => i.source.endsWith('.html'))?.content, 'Visible chat')
  const skillFolder = path.join(home, 'folder-skill')
  await mkdir(path.join(skillFolder, 'resources'), { recursive: true })
  await writeFile(path.join(skillFolder, 'SKILL.md'), 'Use resources/file.txt')
  await writeFile(path.join(skillFolder, 'resources/file.txt'), 'Resource')
  assert.equal((await prepareImport([path.join(skillFolder, 'SKILL.md')])).items[0].resources?.length, 1)
}))

test('context deduplicates across paths and prompt injection stays bounded', async () => sandbox(async (home) => {
  const first = parseTextExport('Keep this fact\r\n', 'old/context.md')
  const second = parseTextExport('Keep this fact\n', 'new/context.md')
  await commitImport(first, 'project', home)
  assert.equal((await commitImport(second, 'project', home)).skipped, 1)
  const revised = parseTextExport('Keep this updated fact', 'old/context.md')
  assert.equal((await commitImport(revised, 'project', home)).updated, 1)
  assert.equal((await importedItems('project', home)).length, 1)
  assert.equal((await importedItems('project', home))[0].content, 'Keep this updated fact')
  await commitImport(parseTextExport('x'.repeat(20000), 'large.md'), 'project', home)
  assert.ok((await importedContext('project', 2000, home)).length <= 2002)
}))
