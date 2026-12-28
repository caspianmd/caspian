import assert from 'node:assert/strict'
import { workspaceModeForProject } from '../shared/workspaceMode'
import type { InstalledCanvas } from '../shared/types'
import type { CanvasVersionsInfo } from '../shared/ipc'

const project = (id: string): InstalledCanvas => ({
  manifest: { id, name: 'Project', version: '1', author: '', apiVersion: '1', renderer: 'renderer.html', schema: {}, capabilities: [] },
  entryUrl: '', approvedCapabilities: []
})

async function main(): Promise<void> {
  const initial = { count: 1, current: 1, candidate: null } as CanvasVersionsInfo
  const untouched = async (): Promise<CanvasVersionsInfo> => initial
  assert.equal(await workspaceModeForProject(project('blank-project__New Project 1'), untouched), 'chat')
  assert.equal(await workspaceModeForProject(project('blank-project__Renamed'), async () => ({ ...initial, count: 2, current: 2 })), 'canvas')
  assert.equal(await workspaceModeForProject(project('blank-project__Renamed'), async () => ({ ...initial, count: 3, current: 1 })), 'chat')
  assert.equal(await workspaceModeForProject(project('blank-project__Review'), async () => ({
    ...initial, candidate: { from: 1, createdAt: '', instruction: 'Build a dashboard' }
  })), 'canvas')
  assert.equal(await workspaceModeForProject(project('blank-project-copy-abc123__Copy'), untouched), 'chat')
  assert.equal(await workspaceModeForProject(project('blank-project-copy-abc123__Copy'), async () => ({ ...initial, count: 2, current: 2 })), 'canvas')
  for (const id of ['map__Global View', 'image-anchor__Photo', 'custom-dashboard__Dashboard']) {
    assert.equal(await workspaceModeForProject(project(id), async () => { throw new Error('Not needed for existing canvas types') }), 'canvas')
  }
  assert.equal(await workspaceModeForProject({ ...project('missing__Project'), missingType: true }, untouched), 'chat')
  const missingRenderer = project('custom__Project')
  missingRenderer.manifest.renderer = ''
  assert.equal(await workspaceModeForProject(missingRenderer, untouched), 'chat')
  console.log('Workspace mode checks passed: empty, built, reverted, candidate, copied, bundled and missing canvases.')
}

main().catch((err) => { console.error(err); process.exitCode = 1 })
