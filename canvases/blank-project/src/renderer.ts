import logoUrl from '../../../src/renderer/src/assets/logo.png'

const root = document.getElementById('root')!
root.style.cssText = 'height:100%;display:grid;place-items:center;background:#0A0E12;color:#98A9B8;font:14px system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box'
root.innerHTML = `<div><img src="${logoUrl}" alt="Caspian" style="height:40px;width:auto;display:block;margin:0 auto 20px"><div style="font-size:24px;color:#D8E4EC;margin-bottom:8px">Interactive Canvas for your project</div><div>Describe what you want in Chat to begin building it.</div></div>`
