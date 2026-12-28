# caspian (CLI)

Caspian's copilot in the terminal. It sits in front of the AI coding CLIs you already have —
Claude, Codex, Gemini, Cursor, Devin and Grok — and for every request:

1. **Autopilot** (on by default) triages each request on the tool's cheap model (e.g. Haiku
   through `claude --model`): question vs change, FAST / BALANCED / CAPABLE, and a guess at the
   size of a change. When it can't tell, the request goes BALANCED. Your wording is left as typed.
2. It **routes by tier** to each tool's cheap / mid / top model (Claude Code: Haiku 4.5 /
   Sonnet 5.5 / Opus 5.5). With several tools installed and logged in, it picks the tool too:
   subscriptions first, API-key billing last; FAST goes to the cheapest model on offer, CAPABLE
   to the one with the highest output price (standing in for strength), BALANCED stays on
   the current tool. `/use <tool>` pins one (`/use claude`,
   `/use codex`, `/use gemini`, `/use cursor`, `/use devin`, `/use grok`), `/use auto` undoes
   it. Autopilot off (`/autopilot off`, `--no-autopilot`): no triage, the default tool's own
   default model, every time.

   **`/<tool> <request>`** sends just that request to a tool (`/claude fix the test`,
   `/grok explain this`); autopilot still picks the model on it and pre-flight still asks.
   **`/<model> <request>`** sends it to one model (`/claude-fable-5-1 …`, `/gpt-6-astra …`,
   or any model set in config.json) on the tool that runs it, with pre-flight still on. Neither
   changes the tool or model for the requests after it.

   **`/refine <request>`** (or `--refine`) rewords a request on the cheap model first, so it's
   clear and self-contained, then lets you send the refined version, the original, or an edit
   of it. It then runs like any other request.
3. **Pre-flight** before every change, for you to approve: estimated turns, tokens and time
   (plus cost when it's actually billed), on the routed model and the fast one. The estimates
   learn: after each change caspian keeps what it estimated next to what the tool reported, and
   from 3 changes on a tool, scales its next estimates by the median miss
   (`~/.caspian/calibration.json`; the "Estimate" row says how many runs it's based on). Questions are
   read-only and go straight through. **Esc** (or Ctrl+C) stops whatever is running, at any
   step, and puts your request back in the input box; `clear` empties the screen.
4. **Runs the tool in the background** in your repo — you never see its UI. caspian streams
   its answer and the tools it used, then shows what changed and the cost. Questions run
   read-only; changes may edit files; shell commands only with `--shell` (or `/shell on`).
   Only Claude Code's headless mode has been tested so far.
5. **Shared context** in `<repo>/.caspian/context.md` — Decisions, Current state, Change log,
   Notes, like the desktop app's context file. Every request gets it, whichever tool or model
   runs, so switching tools never means re-explaining. After a change the cheap model updates
   it once. It persists across sessions; `.caspian/` is git-ignored by default. `/context`
   shows it; edit it freely (Notes are yours and always respected).

The CLI and the Caspian desktop app are one project: this folder is the CLI, the app around it
imports its code and bundles it, and they are released together at the same version. They share
the same OpenRouter key, import store and live `model-table.json` (at the root of [the repository](https://github.com/caspianmd/caspian)).

## Install

```
npm install -g @caspianmd/caspian     # Node 20.18+
caspian
```

Update with `npm update -g @caspianmd/caspian`. caspian tells you when there's a newer release:
every new session asks npm in the background (and one-shot runs at most once a day), and the
header shows `↑ caspian 0.3.3 available — …`. The copy bundled in the desktop app says to update
the app instead. `CASPIAN_NO_UPDATE_CHECK=1` turns the check off.

You also need at least one of the AI tools above, installed and logged in — `caspian agents`
shows what it found.

## Develop

```
npm install
npm run build
npm test
node dist/src/cli.js --help
npm link            # puts `caspian` on PATH
```

Node 20.18+ (the Caspian desktop app bundles this CLI and runs it on its own runtime, so app users need no Node at all). One runtime dependency, [jszip](https://stuk.github.io/jszip/), for reading exported ZIP archives.

## Use

```
caspian                         # interactive session in the current folder
caspian "fix the flaky login test"
caspian --dry-run "…"           # triage + pre-flight only, don't start the tool
caspian --refine "…"            # reword it first, then run it
caspian agents | use codex
```

### The session screen

An interactive session runs full screen. The header (settings and each tool's usage bar)
stays at the top while the conversation scrolls under it. Scroll with the mouse wheel,
PgUp/PgDn or Shift+↑/↓; typing jumps back to the end. Resizing the window re-wraps
everything. Click-drag selects text and copies it when you let go ("✓ Copied" flashes at
the top right); Ctrl+C with a selection copies too, and right-click pastes. Shift+drag still
gives the terminal's own selection.
Long input wraps inside the input box, and pasted line breaks stay on separate lines.
The box grows as needed, then scrolls vertically to keep the cursor visible. Enter submits;
Up/Down move between input rows, then through history at the edges.

Quitting puts the terminal back as it was. `caspian -c` brings the conversation back.

### Compact command output

When a tool runs shell commands (`--shell`), their output is cut down before the model sees it.
The command runs exactly as written, and only the text that comes back changes:

- **Noise removed:** colour codes, progress lines (`Enumerating objects…`, `Writing objects: 100%`),
  npm deprecation and funding chatter, and git's `(use "git add …")` hints.
- **Grouped:** grep hits sit under their file (8 per file at most); lines that differ only in
  numbers, like `fetched chunk 3 of 200`, become two examples plus a count.
- **Truncated:** past 120 lines, only the first 50 and last 50 are kept. Very long lines are cut.
- **Collapsed:** identical repeated lines become `line  (×N)`.
- **Per command:** a git push that worked becomes `ok main`. A passing test run shows just its
  totals; a failing one shows the failures and the totals. `ls -l` lists names only.

If the command failed, or anything more than noise was left out, the full raw output stays in
`<repo>/.caspian/raw/` (the last 100 are kept). The compacted text ends with
`[exit 1 · full output, 212 lines: <path>]`, so the model can read the rest without running
the command again.

Only known noisy programs are wrapped (git, ls, find, grep/rg, npm/pnpm/yarn/bun, test
runners, tsc, eslint, cargo, go, make, pip…). A command is left alone when it already pipes into
`head`/`grep` or writes to a file, runs in the background, calls `exit`, or is long-running
(`dev`, `start`, `--watch`). This works with Claude Code only, through a PreToolUse hook that
caspian passes in with `--settings`; your own Claude Code settings aren't touched. Claude Code's
built-in Read/Grep/Glob tools don't go through the shell, so their output isn't compacted.
To turn it off, set `"compactOutput": false` in `~/.caspian/config.json`.

### OpenRouter and open-source models

With your own [OpenRouter](https://openrouter.ai/keys) key, `caspian --agent openrouter` (or
`/use openrouter`, or `caspian use openrouter` to make it the default) runs requests on
OpenRouter's models, and `caspian image "…"` / `caspian video "…"` make pictures and videos. Set
the key with `/settings` → OpenRouter key inside a session (saved in `~/.caspian/openrouter.key`,
readable by you only; the desktop app uses the same file), or with `OPENROUTER_API_KEY`. It is
never passed to the AI coding tools caspian runs. Open-source models run on your own computer
through [Ollama](https://ollama.com): `caspian models check <model>` says whether this computer can
run one, `caspian models setup <model>` downloads and sets it up (Ctrl+C pauses; run it again to
resume), and `caspian --agent open-source` uses it. Models set up in the app work here and the
other way round.

Neither comes with a coding tool of its own, so caspian runs them with its built-in agent: it
lists, reads, searches and edits files in the repository (and runs commands with `--shell`),
then says what it did. Routing is off while one is in use; `/use auto` goes back to your tools.
An open-source change always asks first, with its estimated time, since it runs on this computer
and is usually slower and weaker than a hosted model.

An OpenRouter run's pre-flight is an estimate worked out from the prompt about to be sent and the
model's list prices, shown as a range because an agent can take more or fewer steps. With
pre-flight on, every change waits for your OK; one that will most likely cost under 1¢ asks on a
single line. Only a read-only question that cheap runs without asking. (Plain requests to the
built-in agent can edit files, so they ask. `-y`, or running without a terminal, counts as the
OK.) After the run caspian prints what OpenRouter says it charged, next to the estimate. For a
stopped or failed run it prints the charge reported up to then, or says that OpenRouter may still
bill for what ran; see your [activity page](https://openrouter.ai/activity).

### Turning tools and models off

The desktop app's **AI models** drawer (right sidebar) lists every tool and model, with a
checkbox on each. What's unchecked there is saved in `~/.caspian/models.json` and caspian
leaves it alone too: a turned-off tool counts as not installed (`caspian agents` says "turned
off"), and a turned-off model is never picked for a tier — the nearest tier's model runs
instead. `/use` or `--agent` with a turned-off tool, and `/model` or `--model` with a turned-off
model, say so instead of running it.

### Savings

After each request caspian shows what it saved against running everything on one model, the
"baseline": by default your default tool's capable model (Opus 5.5 for Claude); change it in
`/settings` or with `"baseline"` in config.json. `/cost` shows this session and all time
(`~/.caspian/savings.json`), and the session's total prints on exit:

```
✓ 7s · 25K in / 227 out · ~$0.11 less than Opus 5.5 (80%) · no files changed
```

Every call counts, triage and context updates included, at API list prices, with the same token
counts priced on both models — on a subscription it's plan usage, not money. A request sent
again right after earns no saving, and calls with no token counts or no price are left out.

### Session report

When an interactive session ends (after at least one request), caspian shows a session report:
how many requests, how they ended, which tier, tool and model ran them, tokens, and what that
saved. It is built from in-memory counters and stays on your computer.

### Desktop drafts

With the Caspian desktop app installed (found by its install folder, or its settings folder once
it has run), a session that finished at least one request is left there as a temporary project:
its handoff (what was asked, decided, changed and still open) goes to
`~/.caspian/desktop-inbox/<session>.json`. The app lists it in the sidebar as a draft; opening it
shows that summary and asks whether to make it a project. Yes writes a brief from it (editable),
then it goes through the usual pre-flight estimate and build; the draft goes once the build
succeeds. The file stays on this machine. Off: `"desktopDrafts": false` in config.json (or
`/settings` → Desktop drafts) or `CASPIAN_DESKTOP_DRAFTS=0`.

### Feedback

`/feedback <what you want to tell us>` turns your notes into a short GitHub issue on the cheapest
model on offer and prints it. Pick "Open as a GitHub issue" and it opens in your browser filled in,
at https://github.com/caspianmd/caspian/issues; nothing is sent until you submit it there. Issues
are public.

### Sessions

Everything is kept per project — the git root, else the folder caspian was started in, so a
subfolder of a repo shares its sessions — in `~/.caspian/projects/<project>/`:

```
sessions.jsonl          one line per session: when, title, tools and models, requests per model
<session-id>.jsonl      the transcript, append-only
memory/MEMORY.md        index of the memories, kept in step with the files beside it
memory/<name>.md        one memory each, with frontmatter: type, and who wrote it (you, or which model)
handoffs/<id>-<n>.md    session summaries: goals, decisions, files touched, open tasks
```

Each transcript event records the tool, provider, exact model and tool version: requests,
replies, tool calls and results (results cut to 4 KB; Claude Code and Codex report them, the
other tools only their reply), caspian's own calls (triage, refine…), and a `model_switch`
whenever the tool or model changes mid-session — from, to, and whether you chose it (`/use`,
`/model`, `/grok …`, a pre-flight pick) or routing did.

After a change, the cheap model keeps the `decisions` and `current-state` memories up to date;
`notes` and anything you add to the folder are yours. A handoff is written when a session ends,
and before a switch once a couple of requests have built up. Every run gets `MEMORY.md`, your
notes and the latest handoff (then the other memories) within `contextBudgetTokens` (default
4000) in config.json — `/context` shows exactly what's sent.

```
caspian sessions                # this project's sessions (/sessions inside one)
caspian resume [id]             # pick one up (no id: choose from a list; same as -r)
caspian -c                      # continue the last one; -c "now the tests" runs one more request
caspian memory [list | show <name> | delete <name>]
caspian handoff [id]            # the latest handoff, or one session's
caspian usage [--session <id> | --all]   # which models ran, how often and when
```

The reports print to stdout, so they can be piped. Inside a session: `/memory`, `/handoff`,
`/usage`. The first run in a project brings over the old `.caspian/context.md` (as memories)
and `~/.caspian/sessions/*.json` (as transcripts), once; the old files are left as they were.

### Background tasks

Requests caspian runs with nobody at the keyboard: on a schedule, once at a set time, or from a
backlog when you say. Each runs in the folder it was added from, as a session of its own in that
project (so `caspian sessions` lists it and `caspian resume` reopens it).

```
caspian tasks add "summarize yesterday's commits" --daily 09:00
caspian tasks add "update outdated deps and run the tests" --weekly "mon 07:00" --edits --shell
caspian tasks add "check the staging deploy" --at "in 2h"
caspian tasks add "write the migration notes"     # no schedule: backlog, runs when you say
caspian tasks                                      # list (--all: done ones too)
caspian tasks show <id> | log <id> [run] | run <id> [--detach]
caspian tasks pause | resume | done | reopen | rm <id>
caspian tasks status | install | uninstall
```

Schedules: `--every 30m|2h|1d|1w` (at least 5m), `--daily`, `--weekdays`, `--weekly "mon 09:00"`,
`--cron "0 9 * * 1-5"`, `--at "tomorrow 9am"`, all local time. A machine that was off runs a
missed task once when it's back, not once per missed slot.

Nobody approves a pre-flight card in the background, so a task is **read-only** unless it was
added with `--edits` (and `--shell` to let it run commands too). Each run stops after `--timeout`
(default 30m), and ends with a desktop notification unless `--no-notify`.

The first scheduled task installs the background runner: one OS entry that runs
`caspian tasks tick` every minute — a Task Scheduler task "Caspian\Background tasks" on Windows
(started hidden through a `.vbs`, battery included), a LaunchAgent `md.caspian.tasks` on macOS, a
`# caspian-tasks` crontab line elsewhere. It runs `~/.caspian/tasks/tick.cmd|sh`, which carries
this caspian's paths and the PATH it was installed from (so the AI tools are found); any
`caspian tasks` command rewrites it if those change. Each due task starts as its own detached
`caspian tasks run <id> --background`, one run per task at a time.

Everything lives in `~/.caspian/tasks/`: `tasks.json`, `runs/<task>.jsonl` (the last 200 runs
each), `running/<task>.json` (the lock while a run goes), `logs/<run>.log` (kept 30 days),
`heartbeat` and `tick.log`. The desktop app shows the same tasks in its **Tasks** drawer, with run
now, stop, pause, resume, done and delete — done through this CLI, so it stays the one writer.

```
caspian tasks edit <id> --when "weekdays 10:00" --title "…" --request "…"   # only what's given
caspian tasks stop <id>                   # ends the run going on now ("stopped" in its history)
caspian tasks add "…" --when "every 2h"  # --when takes any schedule in words, or "backlog"
caspian tasks add "…" --scratch          # no project: a folder of its own, read-only
caspian tasks link <id> draft:<id>        # or "canvas:<id>|<folder>"; unlink <id>
```

A task can belong to something in the desktop app. **A project's** tasks (`canvas:<id>|<folder>`)
run in that project's folder inside the Caspian folder and are always read-only — changes to a
project go through its Copilot, so they land in its History. **A draft's** (`draft:<session id>`)
run in the draft's folder and may have `--edits`. When the app builds a draft into a project, its
tasks move over (`caspian tasks relink --from draft:… --to canvas:…`) and become read-only. A task
with no link just runs in its folder. In the app, the Tasks drawer filters by this project, drafts,
unlinked or all, and adds tasks for any of them; the project's **Copilot** sees its tasks and
their latest runs, answers questions about them, and suggests adding, changing, running,
stopping, pausing, resuming, finishing or deleting one — each waits for "Do it".

## What a tool is allowed to do

Questions are read-only. A change may edit files. Shell commands run only with `--shell`
(`/shell on`, or `"allowShell": true`). What that means differs by tool:

- **Gemini**: with shell commands allowed, Gemini runs in **yolo mode** (`--approval-mode yolo`):
  every tool it has runs without asking, not only the shell. Without it, `auto_edit`.
- **Cursor**: its edit mode (`--force`) also runs shell commands, so caspian only lets Cursor
  make changes when shell commands are allowed. With them off, autopilot picks another tool,
  and a request pinned to Cursor stops with a message.
- **MCP servers**: a repo's `.mcp.json` is **not** loaded by default, because its servers are
  programs the repo chooses and they run on your machine. For a repo you trust, use
  `--project-mcp` (or `"projectMcp": true`); Claude Code only. caspian prints a warning when
  it loads them.
- **Repo settings and hooks**: a hook is a program a repo chooses, so caspian does **not** let a
  tool load a repo's own settings by default. Claude Code is run without the project's
  `.claude/settings*.json`, skills and agents (its `CLAUDE.md` is still read). Gemini and Cursor
  have no switch for this, so they aren't used in a repo whose `.gemini/settings.json` names
  hooks or commands, or that has `.cursor/hooks.json` or `.cursor/mcp.json`. Codex, Grok and
  Devin apply their own folder trust. For a repo you trust, use `--project-settings` (or
  `"projectSettings": true`).

## Settings — `~/.caspian/config.json`

```json
{
  "agent": "claude",
  "models": { "claude": { "fast": "claude-haiku-4-5-20251001", "balanced": "claude-sonnet-5-5", "capable": "claude-opus-5-5" } },
  "autopilot": "on",
  "preflight": true,
  "allowShell": false,
  "projectMcp": false,
  "projectSettings": false,
  "route": { "capable": "codex" },
  "plans": { "codex": "none" }
}
```

In a session, `/settings` changes these (and your OpenRouter key) without editing the file. `route` sends a tier to one tool; a model left unset uses the tool's own default.
Tools go by the names you'd type — `claude`, `codex`, `gemini`, `cursor`, `devin`, `grok` —
here and in `--agent`, `/use` and `caspian use` (the older `claude-code` still works).

caspian only offers a tool you can actually run. It reads Claude Code's plan from
`claude auth status`, and Codex's ChatGPT plan from its local login (`~/.codex/auth.json`;
nothing is sent anywhere). Grok counts as signed in with a saved login (`~/.grok/auth.json`),
and as billed per token with `XAI_API_KEY` set. A free plan, no plan, or an expired subscription means the tool
isn't offered, and the header says why. A run that fails on its plan or usage limit takes that
tool out for the rest of the session. Claude Code and Codex also report how much of their plan
windows (5-hour, weekly) is used, so autopilot skips one that's 95% through a window, or whose
remaining share won't fit the change's estimated tokens (learned from how far the window moves
per token caspian sends), and pre-flight shows each option's Plan limit. A tool that's low
anyway — pinned, picked by hand, or every tool is — still runs, with a warning. `plans` overrides the detection per tool: `"none"`
(don't offer it), `"api"` (billed per token), or a plan name (`"pro"`, `"plus"`…).
Env: `CASPIAN_HOME`, `OPENROUTER_API_KEY`, `CASPIAN_MODEL_TABLE_URL`, `CASPIAN_DESKTOP_DRAFTS=0`,
`NO_COLOR`.
