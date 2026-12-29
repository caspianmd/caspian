/** A change-log line's date, shared by the app's and the CLI's readers of `context.md`.
 *  People and AI tools write the time zone in different ways: "Z", "+05:30", "UTC", "(PKT)". */
const OFFSET = '[+-](?:\\d{1,2}:\\d{2}|\\d{2}(?:\\d{2})?)'
const ZONE_NAME = `(?:(?:UTC|GMT)(?:[+-]\\d{1,2}(?::?\\d{2})?)?|BST|WET|WEST|CET|CEST|EET|EEST|MSK|GST|PKT|IST|ICT|HKT|SGT|JST|KST|AEST|AEDT|NZST|NZDT|EST|EDT|CST|CDT|MST|MDT|PST|PDT|AKST|AKDT|HST)`
const ZONE = `(?: ?${OFFSET}| (?:${ZONE_NAME}|\\((?:${ZONE_NAME}|${OFFSET})\\)))`

/** "2026-09-19", optionally with a time, and either way an optional time zone. */
export const LOG_DATE = `\\d{4}-\\d{2}-\\d{2}(?: \\d{2}:\\d{2}(?: ?Z|${ZONE})?|${ZONE})?`
/** The same, but the time is required. */
export const LOG_DATE_TIME = `\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}(?: ?Z|${ZONE})?`
