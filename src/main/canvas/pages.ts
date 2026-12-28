import type { UserFieldDef } from '../../../shared/database'
import { BRIDGE_CHANNEL, type CanvasManifest, type CanvasPage, type PageSummary } from '../../../shared/types'

/**
 * A canvas's pages (canvas.json `pages`) and the sign-in rules the `canvas://` protocol
 * handler enforces for them. Every page is its own HTML file in dist/; a page with
 * `requiresAuth` is only ever served to a signed-in user of a project with User registration on —
 * checked here, on the host, so neither a link nor the page's own script can skip it.
 */

/** Host-provided pages live under this reserved prefix, never read from dist/. */
export const HOST_PAGE_PREFIX = '/__caspian/'
export const BUILT_IN_SIGN_IN = `${HOST_PAGE_PREFIX}sign-in.html`
export const PAGE_UNAVAILABLE = `${HOST_PAGE_PREFIX}page-unavailable.html`

/** Every page of a canvas, in manifest order. A canvas without `pages` has one. */
export function pagesOf(manifest: CanvasManifest): CanvasPage[] {
  if (manifest.pages?.length) return manifest.pages
  return [{ id: 'home', title: manifest.name, file: manifest.renderer }]
}

export function entryPage(manifest: CanvasManifest): CanvasPage {
  const pages = pagesOf(manifest)
  return pages.find((p) => p.file === manifest.renderer) ?? pages[0]
}

/** The page served for a dist-relative path like "/account.html", if it is one. */
export function pageForPath(manifest: CanvasManifest, relPath: string): CanvasPage | undefined {
  const file = relPath.replace(/^\/+/, '')
  return pagesOf(manifest).find((p) => p.file === file)
}

export function signInPage(manifest: CanvasManifest): CanvasPage | undefined {
  return pagesOf(manifest).find((p) => p.signIn)
}

export function pageSummaries(manifest: CanvasManifest): PageSummary[] {
  return pagesOf(manifest).map((p) => ({ id: p.id, title: p.title, requiresAuth: !!p.requiresAuth, signIn: !!p.signIn }))
}

/** Which page each open project last loaded — answers `page.list`'s `current`. */
const currentPages = new Map<string, string>()
export function setCurrentPage(canvasId: string, pageId: string): void {
  currentPages.set(canvasId, pageId)
}
export function currentPage(canvasId: string): string | null {
  return currentPages.get(canvasId) ?? null
}

/** Validates `canvas.json`'s `pages`: good entries are kept, bad ones dropped, and the
 *  renderer page is always present (first, if the author left it out). Returns undefined
 *  when the result would just be the implicit single page, so simple canvases stay simple. */
export function sanitizePages(raw: unknown, renderer: string, name: string): CanvasPage[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const ids = new Set<string>()
  const files = new Set<string>()
  const out: CanvasPage[] = []
  let signInSeen = false
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) : ''
    const file = typeof r.file === 'string' ? r.file.trim() : ''
    if (!id || ids.has(id) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.html$/.test(file) || files.has(file)) continue
    const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 80) : id
    // At most one sign-in page, and it can never itself require sign-in.
    const signIn = r.signIn === true && !signInSeen
    const requiresAuth = r.requiresAuth === true && !signIn
    if (signIn) signInSeen = true
    ids.add(id)
    files.add(file)
    out.push({ id, title, file, ...(requiresAuth ? { requiresAuth: true } : {}), ...(signIn ? { signIn: true } : {}) })
    if (out.length >= 30) break
  }
  if (!out.some((p) => p.file === renderer)) {
    const id = ids.has('home') ? 'main' : 'home'
    out.unshift({ id, title: name, file: renderer })
  }
  if (out.length === 1 && !out[0].requiresAuth && !out[0].signIn) return undefined
  return out
}

// ---------------------------------------------------------------------------
// Host-rendered pages
// ---------------------------------------------------------------------------

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
const jsonForScript = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

const PAGE_STYLE = `
html,body{margin:0;min-height:100%;background:#0A0E12;color:#E6EDF3;font:14px/1.5 'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
.wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.card{width:100%;max-width:380px;background:#121A21;border:1px solid #223240;border-radius:12px;padding:24px}
h1{font-size:18px;margin:0 0 4px}p.sub{margin:0 0 18px;color:#8B9AA7;font-size:13px}
.tabs{display:flex;gap:4px;margin-bottom:16px}.tabs button{flex:1;background:none;border:1px solid #223240;color:#8B9AA7;border-radius:6px;padding:7px;cursor:pointer;font:inherit}
.tabs button.on{background:#1A2530;color:#E6EDF3}
label{display:block;font-size:12px;color:#8B9AA7;margin:0 0 10px}
input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;border-radius:6px;border:1px solid #223240;background:#0A0E12;color:#E6EDF3;font:inherit}
input[type=checkbox]{display:inline;width:auto;margin:0 6px 0 0}
input:focus{outline:none;border-color:#22D3EE}
button.go{width:100%;margin-top:6px;padding:9px;border:0;border-radius:6px;background:#0E7490;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.go:disabled{opacity:.6;cursor:default}
.err{color:#F87171;font-size:12.5px;min-height:18px;margin:6px 0 0}
.note{margin-top:16px;font-size:11.5px;color:#5B6B78}`

const BRIDGE_CLIENT = `
var CH=${JSON.stringify(BRIDGE_CHANNEL)},n=0,pending={};
window.addEventListener('message',function(e){var d=e.data;if(!d||d.channel!==CH||d.type!=='response')return;var w=pending[d.id];if(!w)return;delete pending[d.id];d.ok?w[0](d.result):w[1](new Error(d.error||'Something went wrong.'))});
function callBridge(m,p){var id=Date.now()+'-'+(++n);return new Promise(function(res,rej){pending[id]=[res,rej];parent.postMessage({channel:CH,type:'request',id:id,method:m,params:p||{}},'*')})}`

/** Caspian's own sign-in / create-account page, for a canvas that requires sign-in on
 *  some page but ships no `signIn` page of its own. Runs as a page of that canvas (same
 *  bridge, same sandbox) and continues to `next` once signed in. */
export function builtInSignInHtml(opts: { projectName: string; next: string; fields: UserFieldDef[] }): string {
  const fieldInputs = opts.fields
    .map((f) => {
      const type = f.type === 'number' ? 'number' : f.type === 'email' ? 'email' : f.type === 'date' ? 'date' : f.type === 'url' ? 'url' : f.type === 'phone' ? 'tel' : 'text'
      return f.type === 'boolean'
        ? `<label><input type="checkbox" data-field="${esc(f.id)}"> ${esc(f.label)}</label>`
        : `<label>${esc(f.label)}${f.required ? '' : ' (optional)'}<input type="${type}" data-field="${esc(f.id)}"${f.required ? ' required' : ''}></label>`
    })
    .join('')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title><style>${PAGE_STYLE}</style></head>
<body><div class="wrap"><div class="card" id="f">
<h1 id="h">Sign in</h1><p class="sub">to continue to ${esc(opts.projectName)}</p>
<div class="tabs"><button type="button" id="t-in" class="on">Sign in</button><button type="button" id="t-up">Create account</button></div>
<div id="up-only" hidden><label>Name<input id="name" autocomplete="name"></label>${fieldInputs}</div>
<label>Email<input id="email" type="email" autocomplete="email" required></label>
<label>Password<input id="password" type="password" autocomplete="current-password" required minlength="8"></label>
<button class="go" id="go" type="button">Sign in</button><p class="err" id="err" role="alert"></p>
<p class="note">Accounts for this project are kept in its own database.</p>
</div></div>
<script>${BRIDGE_CLIENT}
var NEXT=${jsonForScript(opts.next)},mode='in',f=document.getElementById('f'),err=document.getElementById('err'),go=document.getElementById('go');
function setMode(m){mode=m;document.getElementById('t-in').className=m==='in'?'on':'';document.getElementById('t-up').className=m==='up'?'on':'';
document.getElementById('up-only').hidden=m!=='up';document.getElementById('h').textContent=m==='in'?'Sign in':'Create account';go.textContent=m==='in'?'Sign in':'Create account';
document.getElementById('password').autocomplete=m==='in'?'current-password':'new-password';err.textContent=''}
document.getElementById('t-in').onclick=function(){setMode('in')};document.getElementById('t-up').onclick=function(){setMode('up')};
// No <form>: the sandbox (no allow-forms) blocks submission, so a click or Enter does it.
f.addEventListener('keydown',function(e){if(e.key==='Enter'&&e.target.tagName==='INPUT'&&e.target.type!=='checkbox'){e.preventDefault();submit()}});
go.onclick=submit;
function submit(){if(go.disabled)return;err.textContent='';go.disabled=true;
var email=document.getElementById('email').value,password=document.getElementById('password').value,req;
if(mode==='in'){req=callBridge('auth.signIn',{email:email,password:password})}else{var fields={};
document.querySelectorAll('[data-field]').forEach(function(i){fields[i.getAttribute('data-field')]=i.type==='checkbox'?i.checked:i.value});
req=callBridge('auth.register',{email:email,password:password,name:document.getElementById('name').value,fields:fields})}
req.then(function(){return callBridge('page.open',{id:NEXT})}).catch(function(x){err.textContent=x.message;go.disabled=false})}
</script></body></html>`
}

/** Shown instead of a sign-in-required page when the project can't have users at all. */
export function pageUnavailableHtml(reason: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Page unavailable</title><style>${PAGE_STYLE}</style></head>
<body><div class="wrap"><div class="card"><h1>This page needs sign-in</h1><p class="sub">${esc(reason)}</p></div></div></body></html>`
}
