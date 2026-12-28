/**
 * The "hello world" canvas from the in-app docs, kept here as a real, buildable
 * reference. It is prefixed with `_` (like `_sdk/`) so the manifest loader skips
 * it as an installable canvas — copy this folder out from under the underscore
 * to turn it into a real one.
 */
import { callBridge, onBridgeEvent } from '../../_sdk/bridge'

async function main(): Promise<void> {
  const { notes } = await callBridge('note.list', {})

  const root = document.getElementById('root')!
  root.style.background = '#0A0E12'

  for (const note of notes) {
    const btn = document.createElement('button')
    btn.textContent = note.title
    btn.style.cssText =
      'margin:20px;padding:10px 16px;border-radius:8px;' +
      'background:#1A2530;color:#E6EDF3;border:1px solid #22D3EE;'
    btn.onclick = () => void callBridge('anchor.click', { id: note.id })
    root.appendChild(btn)
  }

  onBridgeEvent('note.changed', () => location.reload())
}

void main()
