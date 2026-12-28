# Caspian

A local AI workbench. You describe what you want, and Caspian builds it as a project on your
computer: small apps, dashboards, documents and tools you keep, change and back up yourself. It
comes as a desktop app (Windows, macOS, Linux) and as a command-line tool, `caspian`.

Caspian has no server and no accounts.

<!-- demo: replace with a short recording or screenshot -->
*Demo coming soon.*

## Install

**Command line** (Node 20.18 or newer):

```
npm install -g @caspianmd/caspian
caspian
```

**Desktop app:** download the installer for your system from
[Releases](https://github.com/caspianmd/caspian/releases). The app includes the `caspian` command.

- Windows: `Caspian-Setup-<version>.exe`
- macOS: `Caspian-<version>.zip`
- Linux: `Caspian-<version>.tar.gz` (does not update itself)

Unsigned builds are blocked or warned about by Windows and macOS; see [docs/SIGNING.md](docs/SIGNING.md).

## Quick start

1. Install and sign into at least one AI coding CLI, such as Claude Code, Codex or Gemini CLI, or
   set up one of the two options below that need none.
2. Open Caspian and choose a folder. This is your **workbench**; each project is a folder in it.
3. Say what you want to make.

In a terminal, run `caspian` inside any folder. See [cli/README.md](cli/README.md).

## How it works

Caspian runs the official command-line tools **you have installed and signed into** (Claude Code,
Codex, Gemini CLI, Cursor, Devin, Grok). It chooses a model for each request, shows you what a
change is likely to take before it runs, and keeps the project's context between tools.

Those tools are proprietary and come with their own terms, plans and prices. Caspian's code is
open; it does not include them or give you access to them.

### Fully local, with Ollama

Install [Ollama](https://ollama.com/download), then pick an open-source model under **AI models**
(or `caspian models`). Requests then run on your computer. Model weights have their own licences.

### Hosted models, with your own OpenRouter key

Make a key at [openrouter.ai/keys](https://openrouter.ai/keys) and add it under **AI models**, with
`caspian settings`, or in `OPENROUTER_API_KEY`. This gives you hosted chat models, images and
video, billed to your OpenRouter account. The key is kept in `~/.caspian/openrouter.key`, and is
never passed to the other vendors' tools.

### Backups to your own Git repository

In the **Backups** drawer, give a repository URL and an access token. Caspian commits and pushes
your workbench there, daily if you like, and can restore any earlier backup. Files that Git
ignores are not backed up. Restoring over a folder moves anything it would replace into
`.caspian/trash`.

### Google Calendar and Gmail

The plugins use **your own** Google OAuth client. Setup: [docs/google-oauth.md](docs/google-oauth.md).

## What leaves your machine

Caspian sends no telemetry. These are the network calls it makes:

| When | Where | What is sent |
|---|---|---|
| App and CLI estimate a change | `raw.githubusercontent.com/caspianmd/caspian` | Nothing; downloads the model price table. `CASPIAN_MODEL_TABLE_URL` overrides the address |
| App start (installed builds; can be turned off in settings) and "Check for updates" | `github.com` releases; a DNS lookup of `one.one.one.one` to see whether you're online | Nothing about you or your work |
| CLI, in the background | `registry.npmjs.org` | Nothing; asks for the latest version. `CASPIAN_NO_UPDATE_CHECK=1` turns it off |
| You run a request on a coding CLI | That vendor, by their tool | Your request and whatever the tool reads, under their terms |
| You use OpenRouter | `openrouter.ai` | Your request, project context and files the model reads, with your key |
| You browse models to add | `openrouter.ai` public model lists | Nothing |
| You download a local model | Ollama's registry, by Ollama | The model's name |
| A map is shown, or you search for a place | `tile.openstreetmap.org`, `nominatim.openstreetmap.org` | The area viewed and your search text |
| You connect Google | `accounts.google.com`, `googleapis.com`, `gmail.googleapis.com` | Sign-in with your client; calendar and mail requests |
| You back up or restore | Your Git repository | Your workbench files |
| You build from a public repository or a web page | The address you give | A normal clone or download |
| A project has a backend that needs packages | npm or PyPI | Package names |
| A project talks to a service (for example the stocks canvas and Alpaca) | That service | Whatever the project sends, with keys you gave it |
| `/feedback` or a help link | Opens your browser at GitHub | Nothing until you submit the form |

Projects you build are programs: check what one connects to before giving it keys or data.

## Build from source

You need Node 22 (see `.nvmrc`), npm and Git.

```
npm ci
npm ci --prefix cli
npm run dev                  # the desktop app, with reload
npm run typecheck
npm run build                # canvases, CLI and app into out/, dist/ and cli/dist/
npm run dist:win             # or dist:mac, dist:linux
npm test --prefix cli
```

Installers are written to `../executables/`, **next to** the repository folder. Releasing: [docs/RELEASING.md](docs/RELEASING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as described in
[SECURITY.md](SECURITY.md).

## Licence

[Apache License 2.0](LICENSE). Third-party code and data: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
The Caspian name and logo: [TRADEMARKS.md](TRADEMARKS.md).
