/** A change-log line's date, shared by the app's and the CLI's readers of `context.md`.
 *  People and AI tools write the time zone in different ways: "Z", "+05:30", "UTC", "(PKT)". */
const OFFSET = '[+-](?:\\d{1,2}:\\d{2}|\\d{2}(?:\\d{2})?)'
const ZONE_NAME = `(?:(?:UTC|GMT)(?:[+-]\\d{1,2}(?::?\\d{2})?)?|BST|WET|WEST|CET|CEST|EET|EEST|MSK|GST|PKT|IST|ICT|HKT|SGT|JST|KST|AEST|AEDT|NZST|NZDT|EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT|HST)`
const ZONE = `(?: ?${OFFSET}| (?:${ZONE_NAME}|\\((?:${ZONE_NAME}|${OFFSET})\\)))`

/** "2026-09-19", optionally with a time, and either way an optional time zone. */
export const LOG_DATE = `\\d{4}-\\d{2}-\\d{2}(?: \\d{2}:\\d{2}(?: ?Z|${ZONE})?|${ZONE})?`
/** The same, but the time is required. */
export const LOG_DATE_TIME = `\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}(?: ?Z|${ZONE})?`

/** The lines under `## Change log` as its comment lines and its entries. An entry is a bullet
 *  plus any lines under it; every one is kept, with a status or without ("noted"). Entries come
 *  back oldest day first; a day's entries, and undated lines, stay where they were written. */
export function readLog(body: string[]): { comments: string[]; entries: string[] } {
  const comments: string[] = []
  const entries: { day: string; text: string }[] = []
  let inComment = false
  for (const raw of body) {
    const line = raw.replace(/\r$/, '')
    if (inComment || line.trim().startsWith('<!--')) {
      comments.push(line)
      inComment = !line.includes('-->')
      continue
    }
    if (!line.trim() || line.trim() === '_None yet._') continue
    const previous = entries[entries.length - 1]
    if (previous && !/^[-*] /.test(line)) previous.text += `\n${line}`
    else entries.push({ day: /^[-*] (\d{4}-\d{2}-\d{2})/.exec(line)?.[1] ?? previous?.day ?? '', text: line })
  }
  entries.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  return { comments, entries: entries.map((e) => e.text) }
}
