import { spawn } from 'child_process'
import os from 'os'
import { agentInfo, modelName } from './agents.js'
import { routeFor, type Session } from './copilot.js'
import { ISSUES_URL } from './links.js'
import { runTextCall } from './textCall.js'
import { bold, dim, green, info, interactive, select, withSpinner, yellow } from './ui.js'

/**
 * `/feedback <what you want to say>`: the cheapest model on offer turns it into a short GitHub
 * issue, caspian prints it, and — when you say so — opens a new issue in your browser with it
 * filled in, ready to submit. Nothing is sent until you submit it there.
 */

export const FEEDBACK_SUBJECT = 'Feedback'

export const FEEDBACK_SYSTEM_PROMPT = `You turn a user's rough notes into a short GitHub issue for the team that makes Caspian, a command-line copilot that runs AI coding tools (Claude, Codex, Gemini, Cursor, Devin, Grok).

Write only the issue's text: no title, no preamble, no notes about it. Plain text, no Markdown. It will be public: leave out passwords, keys and personal details.
- Open with "Hi Caspian team," on its own line.
- Say what the user said, clearly and politely, in the first person, as the user. Keep every concrete detail they gave (commands, errors, versions, steps) and add none they didn't — never invent facts, steps or opinions.
- Be brief: a few short paragraphs at most. Use a short list only when they gave several separate points.
- End with "Thanks," on its own line. No name, signature or placeholders like [Your Name].
- If the notes are in another language, write the issue in that language.`

/** A new GitHub issue with its title and text filled in. */
export function issueUrl(title: string, body: string): string {
  return `${ISSUES_URL}/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
}

/** Windows' hand-off cuts a link off at around 2,000 characters. */
const URL_SAFE_LENGTH = 2000

/** The model's draft, tidied: no code fences or a subject line it added anyway. */
export function cleanDraft(text: string): string {
  return text
    .trim()
    .replace(/^```[a-z]*\n([\s\S]*?)\n```$/i, '$1')
    .replace(/^subject:.*\n+/i, '')
    .trim()
}

/** The line under the body that says where it came from. */
export const feedbackFooter = (version: string): string => `—\nSent from caspian v${version} (${process.platform} ${os.release()})`

/** Opens `url` with the system's default handler. Resolves false when nothing could start. */
function openUrl(url: string): Promise<boolean> {
  // No shell in between: cmd.exe would read the body's & and % as its own syntax.
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args as string[], { stdio: 'ignore', detached: true, windowsHide: true })
      child.on('error', () => resolve(false))
      child.on('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

/** Drafts, shows and (on request) opens it as a new issue. False when cancelled. */
export async function sendFeedback(session: Session, notes: string, version: string, signal?: AbortSignal): Promise<boolean> {
  // The cheapest model on offer — the fast tier, wherever routing would send it — whatever
  // model is pinned for real requests.
  const route = await routeFor({ ...session, forcedModel: undefined, autopilot: 'on' }, 'fast')
  const reply = await withSpinner(`Drafting on ${modelName(route.model)} (${agentInfo(route.agent).label})`, () =>
    runTextCall(route.agent, {
      system: FEEDBACK_SYSTEM_PROMPT,
      prompt: `The user's notes:\n\n${notes}`,
      maxTokens: 1200,
      model: route.model,
      timeoutMs: 120_000,
      signal,
      purpose: 'feedback'
    })
  )
  const body = `${cleanDraft(reply.text)}\n\n${feedbackFooter(version)}`

  info(`\n${dim('Issue:')}  ${ISSUES_URL}`)
  info(`${dim('Title:')}  ${FEEDBACK_SUBJECT}\n`)
  info(`${body}\n`)

  if (!interactive()) return true
  const picked = await select('Send it?', [
    { value: 'open', label: 'Open as a GitHub issue', hint: 'public — filled in, you submit it' },
    { value: 'cancel', label: 'Cancel' }
  ])
  if (picked !== 'open') {
    info(dim('Not sent.'))
    return false
  }
  const url = issueUrl(FEEDBACK_SUBJECT, body)
  if (url.length > URL_SAFE_LENGTH) info(yellow('! Long text — the browser may get it cut short. Check it before submitting.'))
  if (await openUrl(url)) {
    info(`${green('✓')} Opened in your browser — submit it there.`)
  } else {
    info(yellow(`! Couldn't open a browser. Copy the text above into a new issue at ${bold(ISSUES_URL)}.`))
  }
  return true
}
