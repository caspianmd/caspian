# Bringing work from another AI tool

In the desktop app, choose **Import chats & skills** in the Backups drawer, or **Skills → Import**. Choose an export ZIP, files or a folder, then review what was found. Send each conversation to a new project or an existing one, where it also appears in that project's chat. Skills can be imported without opening a project.

In the CLI:

```text
caspian import "path/to/export.zip"
caspian import "path/to/skill-folder"
caspian import list
caspian import show <id>
caspian import library
```

The same commands work inside a chat with `/import`. Interactive imports offer all items, history only, context only, skills only, or a single item. Noninteractive imports show a preview; add `--yes` to save them.

## Supported input

- ChatGPT conversation JSON, including the selected branch of a conversation tree.
- Claude conversation JSON and Claude Code JSONL transcripts.
- Codex rollout JSONL transcripts.
- Gemini CLI JSON and JSONL sessions, including message patches and rewind records.
- Grok exports with message/response arrays.
- Other tools' JSON exports with user/assistant messages, including OpenAI, Anthropic and Gemini-style text blocks.
- Markdown, text and visible HTML exports from any tool, saved as reference documents.
- `SKILL.md` files or skill folders, including their support files.
- ZIP archives containing these formats.

ChatGPT, Claude, Gemini and Grok exports vary by app version. The preview shows exactly which visible messages were recognized. An unfamiliar JSON file is reported rather than copied as arbitrary JSON; use a Markdown or text export when its format is not recognized. Attachments, tool execution records and hidden reasoning are not imported. Scripts in skill folders are copied as resources and are never run by the importer.

Exports can be obtained through each product's own controls: [ChatGPT data export](https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data), [Claude data export](https://support.claude.com/en/articles/9450526-export-your-claude-data), and [Gemini data download](https://support.google.com/gemini/answer/16920332). This feature reads selected local files; it does not sign in to other services or fetch private cloud conversations.

## Re-imports and sharing

Both apps call the same parser, import store and duplicate checks. Records live locally under `~/.caspian/imports` (or `CASPIAN_HOME/imports`). The **Shared import library** / `import library` lets either app attach previously imported material to another project without storing another copy.

Conversation identities and normalized message fingerprints prevent duplicate imports even when a file moves. Re-importing a growing transcript adds only new messages, while preserving intentionally repeated messages in the original chat. Updated context files replace their previous imported content. ChatGPT's redundant `chat.html` copy is skipped when the export already contains structured history.

History and context are retained as browsable references and supplied to the destination project's AI within a prompt budget. They do not become executable pending proposals. Native CLI sessions and desktop project transcripts retain their existing formats.

Skills join the existing global skills directory. Identical skills are skipped; different skills with the same name receive a distinct suffix, preserving the existing version. Skills, their support files, history and context imports all stay on this computer.


Imports are bounded to 400 MB per file, 1 GB total and 2,000 files per selection. Symbolic links and unsafe ZIP paths are skipped. A retry after a partial import is safe.
