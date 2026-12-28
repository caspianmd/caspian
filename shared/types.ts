/**
 * Canonical types shared across the main process, the trusted renderer (host UI),
 * and canvas bundles. Canvas bundles import this file directly at build time —
 * keep it dependency-free (no Node/Electron/React imports) so it can be bundled
 * into a sandboxed iframe with no special privileges.
 */

// ---------------------------------------------------------------------------
// Capability model
// ---------------------------------------------------------------------------

export const ALL_CAPABILITIES = [
  'network',
  'bundled-assets',
  'canvas-sidecar',
  'backend',
  'users',
  'spaces',
  'camera'
] as const

export type Capability = (typeof ALL_CAPABILITIES)[number]

/** Capabilities of the removed notes feature. Older canvas.json files still list them;
 *  they are dropped on load rather than rejected. */
export const RETIRED_CAPABILITIES: readonly string[] = ['read-frontmatter', 'write-frontmatter', 'create-notes', 'delete-notes']

/** Bridge methods of the removed notes feature — a canvas built before the removal still
 *  calls them, and gets `NOTES_REMOVED_MESSAGE` back. */
export const RETIRED_BRIDGE_METHODS: readonly string[] = [
  'anchor.click',
  'anchor.create',
  'anchor.delete',
  'note.getMeta',
  'note.setMeta',
  'note.list'
]
export const NOTES_REMOVED_MESSAGE = 'Notes are no longer supported in Caspian.'

// ---------------------------------------------------------------------------
// Canvas manifest (canvas.json)
// ---------------------------------------------------------------------------

export type SchemaFieldType = 'string' | 'number' | 'boolean' | 'enum' | 'id' | 'id-list'

export interface SchemaField {
  type: SchemaFieldType
  values?: string[] // for enum
  default?: unknown
}

export type CanvasSchema = Record<string, SchemaField>

/** One optional, visitor-facing feature of a canvas — a control, panel, or mode
 *  that a publisher can switch off for the public copy (the "Pull bones apart"
 *  slider, an info sidebar, a "Reset" button…). Declared by the canvas itself in
 *  canvas.json, tagged when the canvas is authored or changed — never inferred at
 *  publish time. The publish dialog turns this list into checkboxes; unchecked
 *  ids are passed to the published renderer via `DISABLED_FEATURES_GLOBAL`, which
 *  the renderer honours by removing that feature's controls and holding it at its
 *  default state. */
export interface CanvasFeature {
  /** Stable kebab-case id — the publish on/off choice and the renderer's
   *  disabled-list check are both keyed by this. */
  id: string
  /** Short, control-style name, e.g. "Pull bones apart". */
  label: string
  /** One line: what a visitor does with it. */
  description?: string
}

/** Global the published renderer reads on startup: a `string[]` of
 *  `CanvasFeature` ids the publisher turned OFF. Absent/empty = everything on.
 *  Injected into the published dist/renderer.html at publish time. */
export const DISABLED_FEATURES_GLOBAL = '__CASPIAN_DISABLED_FEATURES__'

/** One page of a canvas. A canvas with no `pages` has exactly one: its `renderer`.
 *  Each page is its own HTML file in dist/, so the host can refuse to serve a page that
 *  needs a signed-in user — a sign-in check the page's own code can't skip. */
export interface CanvasPage {
  /** Stable kebab-case id, used by `page.open`. */
  id: string
  /** Shown to people (page lists, the sign-in page's "continue to ..."). */
  title: string
  /** HTML file inside dist/, e.g. "account.html". */
  file: string
  /** Only a signed-in user may open this page. Needs a project with User registration on and the
   *  "users" capability; otherwise the page is never served. */
  requiresAuth?: boolean
  /** This is the canvas's own sign-in / sign-up page: where a visitor who opens a
   *  requiresAuth page without a session is sent. At most one page; never requiresAuth.
   *  Without one, Caspian shows its own built-in sign-in page. */
  signIn?: boolean
}

export interface CanvasManifest {
  id: string
  name: string
  version: string
  author: string
  apiVersion: string
  renderer: string
  description?: string
  schema: CanvasSchema
  capabilities: Capability[]
  /** Publisher-toggleable features this canvas declares. Absent on canvases
   *  authored before the feature manifest existed. */
  features?: CanvasFeature[]
  /** The canvas's pages. Absent = one page, `renderer`. When present it always
   *  includes the `renderer` page (the one a project opens on). */
  pages?: CanvasPage[]
  /** How the sidecar is published. Absent = "whole": the published copy gets the sidecar
   *  as-is, readable by any visitor. "split": only the sidecar's `published` section is
   *  uploaded — `{ public, members, byEmail }` — and the live site serves `public` to
   *  everyone, `members` to signed-in visitors, and `byEmail[email]` only to the visitor
   *  signed in with that (confirmed) email. The rest of the sidecar never leaves the computer. */
  publishedSidecar?: 'whole' | 'split'
}

/** What `sidecar.read` returns on a published site whose canvas uses "split" publishing. */
export interface PublishedSidecarView {
  public: unknown
  /** Null when nobody is signed in. */
  members: unknown
  /** This visitor's own record (`byEmail[their email]`); null when signed out, unconfirmed or absent. */
  own: unknown
}

/** Bridge/manifest contract version this build of the host implements. */
export const HOST_API_VERSION = '1'

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** A text/code file in the folder, as the explorer lists it. */
export interface CodeFileRecord {
  path: string // relative to vault root, posix-style ('/'-separated)
  size: number
  mtime: number
}

export interface CodeFileContent {
  path: string
  content: string
  /** True when the file was longer than the viewer's cap and `content` is just its start. */
  truncated: boolean
  /** The editor shows it but can't save it (a cloned repo's files, or a truncated file). */
  readOnly: boolean
}

// ---------------------------------------------------------------------------
// Bridge API — the fixed verb set a canvas renderer may call
// ---------------------------------------------------------------------------

export interface SidecarReadParams {
  // no params — always the calling canvas's own sidecar
}

export interface SidecarWriteParams {
  data: unknown
}

/**
 * Asks the user for a single line of text, via a dialog the *trusted host* renders and
 * shows — never the canvas's own sandboxed iframe. Two reasons it has to work this way
 * rather than a canvas just building its own `<input>` overlay (which map/webpage/etc.
 * already do for things like a pin's title): the iframe is sandboxed with
 * `allow-scripts` only, so even the browser's native `window.prompt()` is unavailable
 * inside it; and a value like an API key deserves a dialog the user can trust wasn't
 * drawn by arbitrary third-party canvas code. The host always labels the dialog with the
 * requesting canvas's name so it's never mistaken for a message from Caspian itself.
 */
export interface HostPromptParams {
  title: string
  body?: string
  placeholder?: string
  /** Masks the input, for secrets like API keys. */
  secret?: boolean
  confirmLabel?: string
}

/** What a canvas reports back each time the user clicks something while `pick.mode` is
 *  active — call it once per click; the user may mark several things before sending
 *  their message, so the host accumulates every report rather than keeping only the
 *  last one. See `BridgeEventPayloadMap['pick.mode']` and the `'pick.report'` method. */
export interface PickReportParams {
  /** Short, human-readable label for whatever was clicked (a row's name, a pin's title,
   *  a 3D part, "the current view" for a canvas with nothing more specific) — shown to
   *  the user as a chip and given to the model as context, verbatim. */
  label: string
}

/** A registered user as a canvas (or the Database panel) sees them — never the password hash. */
export interface PublicUser {
  id: string
  email: string
  name: string
  createdAt: string
  /** Whether the email was confirmed with a code (published sites). Always true inside
   *  Caspian, which has no email step. Per-person published data needs it. */
  emailVerified: boolean
  /** Values for the custom user fields declared in database.json. */
  fields: Record<string, string | number | boolean | null>
}

export interface AuthRegisterParams {
  email: string
  password: string
  name?: string
  /** Values for database.json's custom user fields, keyed by field id. */
  fields?: Record<string, string | number | boolean | null>
}

export interface AuthSignInParams {
  email: string
  password: string
}

export interface PageSummary {
  id: string
  title: string
  requiresAuth: boolean
  signIn: boolean
}

/** A space: a group visitors create and run themselves (e.g. one road association on a
 *  Road Ledger site). See the space.* bridge methods. */
export type SpaceRole = 'admin' | 'member'

export interface SpaceSummary {
  id: string
  slug: string
  name: string
  /** admin: created it or was added by email. member: has a byEmail entry. */
  role: SpaceRole
  createdAt: string
}

export interface SpaceWriteParams {
  id: string
  name?: string
  /** Admins only. */
  data?: unknown
  /** Anyone, by slug (space.public). */
  public?: unknown
  /** Admins and members. */
  members?: unknown
  /** { email: record }: each person reads only their own. Keys are lower-cased. */
  byEmail?: Record<string, unknown>
}

export interface BackendCallParams {
  fn: string
  args?: unknown
}

export interface BackendCallResult {
  result: unknown
}

export interface ProjectChromeContext {
  title: string
  url: string
  text: string
}

export interface BridgeMethodMap {
  /** Inside Caspian: the whole sidecar. On a published "split" site: `{ data: PublishedSidecarView, published: true }`. */
  'sidecar.read': { params: SidecarReadParams; result: { data: unknown; published?: boolean } }
  'sidecar.write': { params: SidecarWriteParams; result: { ok: true } }
  'asset.import': {
    params: { kind?: 'image' | 'model' }
    result: { assetId: string; url: string } | null
  }
  'asset.url': { params: { assetId: string }; result: { url: string | null } }
  /** `value` is `null` if the user cancelled — never an empty string (the host dialog
   *  won't confirm an empty input). Handled entirely by the trusted host, before the
   *  request ever reaches the main process — see HostPromptParams' own comment. */
  'host.prompt': { params: HostPromptParams; result: { value: string | null } }
  'backend.call': { params: BackendCallParams; result: BackendCallResult }
  /** Called by the canvas once, right after the user clicks something while `pick.mode`
   *  is active (see that event) — reports what they pointed at so Copilot can be told
   *  "the user means this" without them having to describe it in words. Handled entirely
   *  by the trusted host, before the request ever reaches the main process (like
   *  `host.prompt`) — no vault access, no capability needed, works even before the
   *  canvas is approved. */
  'pick.report': { params: PickReportParams; result: { ok: true } }
  /** The canvas's pages and which one is showing. Needs no capability. */
  'page.list': { params: Record<string, never>; result: { pages: PageSummary[]; current: string | null } }
  /** Navigate to another page of this canvas. A page that needs a signed-in user sends a
   *  visitor without a session to the sign-in page instead (with this page as "next").
   *  Plain links between pages work too and get the same check. Needs no capability. */
  'page.open': { params: { id: string }; result: { ok: true } }
  /** Optional user-enabled integrations that are safe for a sandboxed project to query. */
  'plugin.status': { params: Record<string, never>; result: { camera: boolean; chrome: boolean } }
  'plugin.chromeContext': { params: Record<string, never>; result: ProjectChromeContext | null }
  'plugin.chromeOpen': { params: { url: string }; result: { opened: true } }
  /** The signed-in user, or null. Needs "users". */
  'auth.currentUser': { params: Record<string, never>; result: { user: PublicUser | null } }
  /** Creates a user in database.json and signs them in. Needs "users". */
  'auth.register': { params: AuthRegisterParams; result: { user: PublicUser } }
  /** Needs "users". A wrong email or password rejects with one generic message. */
  'auth.signIn': { params: AuthSignInParams; result: { user: PublicUser } }
  /** Needs "users". */
  'auth.signOut': { params: Record<string, never>; result: { ok: true } }
  /** Confirms the signed-in user's email with the code they were sent (published sites).
   *  Inside Caspian every user is already confirmed, so this just returns them. Needs "users". */
  'auth.verifyEmail': { params: { code: string }; result: { user: PublicUser } }
  /** Sends a new confirmation code (published sites; a no-op inside Caspian). Needs "users". */
  'auth.resendVerification': { params: Record<string, never>; result: { ok: true } }
  /** Spaces — all need "spaces" (and "users", with User registration on). Everything but
   *  space.public needs a signed-in user with a confirmed email. Inside Caspian they run
   *  against the project's own spaces.json; on a published site, on the server. */
  'space.public': { params: { slug: string }; result: { space: { id: string; slug: string; name: string }; public: unknown } }
  'space.create': { params: { name: string }; result: { space: SpaceSummary } }
  'space.list': { params: Record<string, never>; result: { spaces: SpaceSummary[] } }
  /** data is null unless you're an admin; own is your byEmail entry (or null). */
  'space.read': { params: { id: string }; result: { space: SpaceSummary; data: unknown; public: unknown; members: unknown; own: unknown } }
  /** Admins only. Parts left out stay as they are. */
  'space.write': { params: SpaceWriteParams; result: { ok: true } }
  'space.admins': { params: { id: string }; result: { admins: { email: string; joined: boolean; you: boolean }[] } }
  /** Admins only. On a published site the new admin is emailed an invitation. */
  'space.addAdmin': { params: { id: string; email: string }; result: { ok: true } }
  /** Admins only; a space always keeps at least one admin. */
  'space.removeAdmin': { params: { id: string; email: string }; result: { ok: true } }
  /** Admins only. */
  'space.delete': { params: { id: string }; result: { ok: true } }
}

export type BridgeMethod = keyof BridgeMethodMap

export const BRIDGE_CHANNEL = 'caspian-bridge'

export interface BridgeRequestMessage<M extends BridgeMethod = BridgeMethod> {
  channel: typeof BRIDGE_CHANNEL
  type: 'request'
  id: string
  method: M
  params: BridgeMethodMap[M]['params']
}

export interface BridgeResponseMessage<M extends BridgeMethod = BridgeMethod> {
  channel: typeof BRIDGE_CHANNEL
  type: 'response'
  id: string
  ok: boolean
  result?: BridgeMethodMap[M]['result']
  error?: string
}

export type BridgeEventName =
  | 'ready'
  | 'capabilities'
  | 'canvasBackendStatus'
  | 'pick.mode'
  | 'auth.changed'

/** Payload shape for each host-pushed event — mirrors `BridgeMethodMap`'s per-method
 *  typing, giving both the host and `_sdk/bridge.ts` real types instead of `unknown`. */
export interface BridgeEventPayloadMap {
  ready: Record<string, never>
  capabilities: { capabilities: Capability[] }
  canvasBackendStatus: { status: 'installing' | 'running' | 'crashed' | 'error'; message?: string }
  /** The user toggled Copilot's "mark something on the canvas" pencil. `active: true` —
   *  enter picking mode and STAY there: every click on something meaningfully clickable
   *  calls `pick.report` instead of its normal action — the user can mark several things
   *  in a row (one call each) before writing their message, so don't exit picking mode
   *  after just one report. `active: false` — the user turned picking off (pencil again,
   *  Escape, or sent their message) — exit picking mode and restore normal click
   *  behaviour. */
  'pick.mode': { active: boolean }
  /** The signed-in user changed (signed in, signed out, or removed in the Database panel). */
  'auth.changed': { user: PublicUser | null }
}

export interface BridgeEventMessage<E extends BridgeEventName = BridgeEventName> {
  channel: typeof BRIDGE_CHANNEL
  type: 'event'
  event: E
  payload: BridgeEventPayloadMap[E]
}

export type BridgeMessage = BridgeRequestMessage | BridgeResponseMessage | BridgeEventMessage

/** Maps each bridge method to the capability required to call it. `null` = always allowed. */
export const METHOD_CAPABILITY: Record<BridgeMethod, Capability | null> = {
  'sidecar.read': 'canvas-sidecar',
  'sidecar.write': 'canvas-sidecar',
  'asset.import': 'canvas-sidecar',
  'asset.url': 'canvas-sidecar',
  // Shows a dialog and returns text the user typed — no vault access, so it needs no capability and works even before the canvas is approved.
  'host.prompt': null,
  'backend.call': 'backend',
  'pick.report': null,
  'page.list': null,
  'page.open': null,
  'plugin.status': null,
  'plugin.chromeContext': null,
  'plugin.chromeOpen': null,
  'auth.currentUser': 'users',
  'auth.register': 'users',
  'auth.signIn': 'users',
  'auth.signOut': 'users',
  'auth.verifyEmail': 'users',
  'auth.resendVerification': 'users',
  'space.public': 'spaces',
  'space.create': 'spaces',
  'space.list': 'spaces',
  'space.read': 'spaces',
  'space.write': 'spaces',
  'space.admins': 'spaces',
  'space.addAdmin': 'spaces',
  'space.removeAdmin': 'spaces',
  'space.delete': 'spaces'
}

// ---------------------------------------------------------------------------
// Installed canvas info surfaced to the renderer host UI
// ---------------------------------------------------------------------------

export interface InstalledCanvas {
  manifest: CanvasManifest
  /** absolute path (main-process side) is never sent to the renderer; this is a protocol URL */
  entryUrl: string
  approvedCapabilities: Capability[]
  /** Card thumbnail for user-created canvas instances (a `canvas://.../__assets__/...`
   *  URL) — `null`/absent for bundled canvas types and instance kinds with no cheap
   *  preview (e.g. a .glb model). */
  thumbnailUrl?: string | null
  /** True when "Change this canvas" (the AI revise flow) can act on this canvas:
   *  it's an instance of a user-owned type (AI-generated or "From Your Own
   *  Canvas"), whose files live in the writable user canvases dir. Absent/false
   *  for bundled types (Image, 3D model, Map, Webpage, …), which are read-only. */
  revisable?: boolean
  /** True when this project's canvas *type* can no longer be found (its
   *  canvas.json/dist under userCanvasesRoot() is gone) — the project record
   *  still exists, but there's nothing to render. Surfaced instead of silently
   *  dropping the project from "select project", so a lost canvas type shows up
   *  as a visibly broken card the person can act on rather than vanishing. */
  missingType?: boolean
  /** The project's "User registration" setting (see projectSettings.ts): users, database.json
   *  and sign-in-required pages only work when it's on. */
  userRegistration?: boolean
}

export interface VaultInfo {
  path: string
  name: string
}
