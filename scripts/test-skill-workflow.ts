import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { parseSkillWorkflow, skillDraftFromWorkflow, validateSkillWorkflow } from '../shared/skillWorkflow'
import { __designInternalsForTests } from '../src/main/canvas/designCanvas'
import { appendCopilotMessage, readCopilotChat } from '../src/main/canvas/copilotChat'

const { parseAskReply } = __designInternalsForTests
const workflow = {
  name: 'Review weekly invoices',
  description: 'Use when reviewing weekly invoices: identify duplicates and prepare a summary.',
  steps: ['Read the supplied invoice export and group entries by invoice number.', 'Flag duplicate numbers, check totals and summarize exceptions for review.']
}
const section = `===WORKFLOW===\n${JSON.stringify(workflow)}`
const answer = '===INTENT===\nanswer\n===REPLY===\nHere is the repeatable invoice review procedure.'

async function main(): Promise<void> {
  for (const reply of ['The capital is London.', 'I changed the button colour.', '1. React is a library.\n2. Electron is a framework.']) {
    const ordinary = parseAskReply(`===INTENT===\nanswer\n===REPLY===\n${reply}`)
    assert.equal(ordinary.workflow, undefined)
    assert.equal(skillDraftFromWorkflow(ordinary.workflow), null)
  }
  const parsed = parseAskReply(`${answer}\n${section}`)
  assert.deepEqual(parsed.workflow, workflow)
  assert.equal(parsed.reply, 'Here is the repeatable invoice review procedure.')
  assert.deepEqual(parseSkillWorkflow(`===workflow===\r\n\`\`\`json\n${JSON.stringify(workflow)}\n\`\`\``), workflow)
  for (const invalid of [null, [], {}, { ...workflow, steps: [] }, { ...workflow, steps: ['One action only.'] }, { ...workflow, steps: [42, 'A valid second step.'] }, { ...workflow, description: '' }, { ...workflow, steps: ['Read the supplied export.', 'Read the supplied export.'] }]) {
    assert.equal(validateSkillWorkflow(invalid), undefined)
    assert.equal(skillDraftFromWorkflow(invalid), null)
    assert.equal(parseAskReply(`${answer}\n===WORKFLOW===\n${JSON.stringify(invalid)}`).workflow, undefined)
  }
  assert.equal(parseSkillWorkflow('===WORKFLOW===\nnot JSON'), undefined)
  assert.equal(parseAskReply(`===INTENT===\nanswer\n===REPLY===\n${section}`).reply, '')
  assert.equal(parseAskReply(`===INTENT===\nchange\n===REPLY===\nBuild a dashboard.\n${section}`).workflow, undefined)

  const artefact = '===ARTEFACT===\npath: checklist.txt\nRead the export.\nCheck duplicates.'
  for (const text of [`${answer}\n${section}\n${artefact}`, `${answer}\n${artefact}\n${section}`]) {
    const result = parseAskReply(text)
    assert.deepEqual(result.workflow, workflow)
    assert.equal(result.artefacts[0].content, 'Read the export.\nCheck duplicates.\n')
    assert.ok(!result.reply.includes('===WORKFLOW==='))
  }

  const draft = skillDraftFromWorkflow(parsed.workflow)!
  assert.equal(draft.id, 'review-weekly-invoices')
  assert.ok(draft.content.includes('1. Read the supplied invoice export'))
  assert.ok(!draft.content.includes('Here is the repeatable'))
  assert.equal(parseYaml(draft.content.split('---')[1]).description, workflow.description)
  const special = skillDraftFromWorkflow({ ...workflow, description: 'Use when reviewing records: check "quoted" values\nand retain the constraints.' })!
  assert.equal(parseYaml(special.content.split('---')[1]).description, 'Use when reviewing records: check "quoted" values\nand retain the constraints.')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'caspian-workflow-'))
  try {
    await appendCopilotMessage(root, { role: 'assistant', kind: 'answer', text: parsed.reply, workflow: parsed.workflow })
    const [saved] = await readCopilotChat(root)
    assert.deepEqual(saved.workflow, workflow)
    assert.deepEqual(skillDraftFromWorkflow(saved.workflow), draft)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
  console.log('Skill workflow checks passed: conditional suggestions, validation, parsing, artefacts, draft generation and persistence.')
}

main().catch((err) => { console.error(err); process.exitCode = 1 })
