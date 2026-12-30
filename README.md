<!-- Release links point to /releases while 0.6.0 exists only as pre-releases. When the full 0.6.0
     ships, switch every /releases link below back to /releases/latest. -->

<div align="center">

<img src="docs/images/logo.png" alt="" width="88">

# Caspian

**Every AI model, one workbench**

[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/caspianmd/caspian?include_prereleases&label=release)](https://github.com/caspianmd/caspian/releases)
[![npm](https://img.shields.io/npm/v/%40caspianmd%2Fcaspian?label=npm)](https://www.npmjs.com/package/@caspianmd/caspian)
[![CI](https://github.com/caspianmd/caspian/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/caspianmd/caspian/actions/workflows/ci.yml)

[Website](https://caspian.md) · [Download](https://github.com/caspianmd/caspian/releases) · [Docs](https://caspian.md/docs/) · [X](https://x.com/caspianmdtool)

</div>

![The Caspian desktop app: projects on the left, a Support Queue dashboard in the middle, and the AI models drawer with the tools installed on this device, open-source models that run on this computer, and OpenRouter with your own key.](docs/images/app-window.webp)

<p align="center"><sub>The desktop app, with sample data.</sub></p>

Your AI subscriptions, open-source models on your computer, and OpenRouter, in one desktop app and
a command-line tool, `caspian`. Pick the right model for each task from all three. Open source,
nothing to sign up for: Caspian has no server and no accounts.

## Three ways to bring models

| | Your subscriptions | On your computer | OpenRouter |
|---|---|---|---|
| **What it is** | Claude Code, Codex, Gemini CLI, Grok, Cursor and Devin, through their official command-line tools | Open-source models such as Qwen2.5 Coder, Llama and gpt-oss, run through Ollama | Any model OpenRouter offers for text, images or video |
| **Cost** | Your existing plan (an API key you already use there works too, billed as usual) | Free | Your OpenRouter credit |
| **Setup** | Install the tool and sign in; Caspian finds it | Install [Ollama](https://ollama.com/download), then pick a model in the **AI models** drawer | Paste your [key](https://openrouter.ai/keys) into the **AI models** drawer |

The coding tools are their vendors' own products, with their own terms and prices; Caspian does
not include them. Model weights have their own licences. Only Claude Code's headless mode has been
tested so far, so expect rougher edges with the other tools and please report them. An OpenRouter
key is kept in `~/.caspian/openrouter.key` (or `OPENROUTER_API_KEY`) and is never passed to the
coding tools.

## Build the tools you keep

Describe it, read the short plan and estimate, and press **Go ahead**. You get a working tool in
your own folder (your **workbench**; each project is a folder in it).

<p align="center"><img src="docs/images/app-canvas.webp" alt="A Support Queue dashboard built in Caspian: ticket counts, a chart of ticket age and a table. Sample data." width="640"></p>

- **Versions:** every change is kept, so you can roll a bad one back.
- **Backups to your own Git repository:** in the **Backups** drawer, give a repository URL and an
  access token. Caspian commits and pushes your workbench, daily if you like, and can restore an
  earlier backup. Files Git ignores are not backed up. Restoring over a folder moves anything it
  would replace into `.caspian/trash`.
- **Google Calendar and Gmail** plugins use your own Google OAuth client:
  [docs/google-oauth.md](docs/google-oauth.md).

## The right model per task, and every change waits for your OK

Caspian sizes each request and suggests Fast, Balanced or Capable across your coding tools, each
with its estimate. Choose a local or OpenRouter model instead and it gets an estimate of its own.

<p align="center"><img src="docs/images/approval-card.png" alt="Apply this change? Fast, Balanced and Capable options, each with cost, tokens, time, steps and plan limit, with Cancel and Go ahead." width="640"></p>
<p align="center"><sub>The desktop app's approval card (illustration).</sub></p>

With pre-flight on, which is the default, a change you ask for waits for your OK, and questions are
read-only. You can turn pre-flight off. Running the CLI with `-y` or without a terminal counts as
the OK, and a background task you add with `--edits` runs on its schedule without asking.

## One memory across every model and session

Project memory and handoffs go to whichever model you use next, subscription, local or
OpenRouter, so switching never means explaining again.

```
$ caspian -c            # continue the last session
❯ /use codex            # switch tool; it starts from a handoff
❯ /use open-source      # or a local model
$ caspian handoff       # goals, decisions, files touched, open tasks
$ caspian memory list   # what the project remembers
```

## Same engine in your terminal

```
npm install -g @caspianmd/caspian
caspian
```

<p align="center"><img src="docs/images/terminal.png" alt="A caspian session: usage bars for each tool's plan limits, Autopilot and Pre-flight on, and a pre-flight table comparing Fast, Balanced and Capable." width="760"></p>
<p align="center"><sub>A <code>caspian</code> session (illustration).</sub></p>

**Autopilot** (on by default) has a cheap model sort each request, then picks that tier's model,
preferring subscriptions over API-key billing. It routes among your coding tools only. More in
[cli/README.md](cli/README.md).

## What leaves your machine

Caspian has no server and sends no telemetry. These are the things that do go out:

- **A request you run on a coding CLI** goes to that vendor, sent by their tool: your request and
  whatever the tool reads, under their terms.
- **A request on OpenRouter** (optional): your request, project context and the files the model
  reads go to openrouter.ai, with your key.
- **A local model** (optional): the request runs on your computer. Downloading a model tells
  Ollama's registry its name.
- **Price estimates and updates:** downloads the model price table from GitHub, and asks GitHub and
  npm for new versions. Both update checks can be turned off.
- **Backups you switch on** (desktop): your workbench files go to your own Git repository.
- **Features that reach a service:** maps and place search (OpenStreetMap), Google Calendar and
  Gmail with your own OAuth client, and whatever your own projects connect to.

<details>
<summary>Every network call</summary>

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

</details>

Projects you build are programs: check what one connects to before giving it keys or data.

## Install

You need a signed-in AI coding CLI, [Ollama](https://ollama.com/download), or an OpenRouter key.

### Desktop app

It includes the `caspian` command. From the [latest release](https://github.com/caspianmd/caspian/releases):

| System | File |
|---|---|
| [Windows](https://github.com/caspianmd/caspian/releases) | `Caspian-Setup-<version>.exe` |
| [macOS](https://github.com/caspianmd/caspian/releases) | `Caspian-<version>.zip` |
| [Linux](https://github.com/caspianmd/caspian/releases) | `Caspian-<version>.tar.gz` (does not update itself) |

Unsigned builds are warned about or blocked. On Windows, if SmartScreen appears, choose
**More info → Run anyway**. Windows 11 Smart App Control blocks an unsigned installer with no such
option. macOS Gatekeeper refuses an unsigned app downloaded from the web. See
[docs/SIGNING.md](docs/SIGNING.md).

### Command line

Needs Node 20.18 or newer.

```
npm install -g @caspianmd/caspian
```

## Quick start

1. Sign in to a coding CLI such as Claude Code, Codex or Gemini CLI (or set up Ollama or an
   OpenRouter key).
2. `cd` into a project and run `caspian`.
3. Say what you want. Check the estimate, then approve it.
4. Come back later with `caspian -c`.

In the desktop app: open Caspian, choose a folder as your workbench, and say what you want to make.

## Build from source

<details>
<summary>Node 22, npm and Git</summary>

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

</details>

## Contributing

Apache-2.0, built in the open. See [CONTRIBUTING.md](CONTRIBUTING.md), and look for issues labelled
[good first issue](https://github.com/caspianmd/caspian/labels/good%20first%20issue). Report a bug in [Issues](https://github.com/caspianmd/caspian/issues), or type
`/feedback` in a CLI session to draft one. Report security problems as described in
[SECURITY.md](SECURITY.md).

## Licence

[Apache License 2.0](LICENSE). Third-party code and data: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
The Caspian name and logo: [TRADEMARKS.md](TRADEMARKS.md).
