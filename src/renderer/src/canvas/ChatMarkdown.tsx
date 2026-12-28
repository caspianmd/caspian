import { Fragment } from 'react'

/** A small, dependency-free Markdown renderer for Copilot's chat replies — just the subset
 *  models actually write in a short answer: paragraphs, `#` headings, `-`/`*`/`1.` lists,
 *  ``` fenced code, `> ` quotes, `---` rules, and inline **bold**, *italic*, `code` and
 *  [links](…) (shown as their text — the chat never navigates anywhere). Builds React
 *  elements directly, never HTML strings, so nothing in a reply can inject markup. */
export function ChatMarkdown({ text }: { text: string }): JSX.Element {
  return <div style={{ whiteSpace: 'normal', display: 'flex', flexDirection: 'column', gap: 6 }}>{renderBlocks(text)}</div>
}

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'hr' }

const UL_RE = /^\s*[-*+]\s+(.*)$/
const OL_RE = /^\s*\d+[.)]\s+(.*)$/
const H_RE = /^(#{1,6})\s+(.*)$/
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    if (line.trimStart().startsWith('```')) {
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) body.push(lines[i++])
      i++ // closing fence (or end of text)
      blocks.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    const h = H_RE.exec(line)
    if (h) {
      blocks.push({ kind: 'h', level: h[1].length, text: h[2] })
      i++
      continue
    }
    if (HR_RE.test(line)) {
      blocks.push({ kind: 'hr' })
      i++
      continue
    }
    if (UL_RE.test(line) || OL_RE.test(line)) {
      const kind = UL_RE.test(line) ? 'ul' : 'ol'
      const re = kind === 'ul' ? UL_RE : OL_RE
      const items: string[] = []
      while (i < lines.length && lines[i].trim()) {
        const m = re.exec(lines[i])
        if (m) items.push(m[1])
        else if (items.length && /^\s+/.test(lines[i])) items[items.length - 1] += ' ' + lines[i].trim()
        else break
        i++
      }
      blocks.push({ kind, items })
      continue
    }
    if (line.trimStart().startsWith('>')) {
      const body: string[] = []
      while (i < lines.length && lines[i].trimStart().startsWith('>')) body.push(lines[i++].trimStart().replace(/^>\s?/, ''))
      blocks.push({ kind: 'quote', lines: body })
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith('```') &&
      !H_RE.test(lines[i]) &&
      !UL_RE.test(lines[i]) &&
      !OL_RE.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>')
    ) {
      para.push(lines[i++])
    }
    blocks.push({ kind: 'p', lines: para })
  }
  return blocks
}

function withBreaks(lines: string[]): React.ReactNode {
  return lines.map((l, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {renderInline(l)}
    </Fragment>
  ))
}

function renderBlocks(src: string): React.ReactNode {
  return parseBlocks(src).map((b, i) => {
    switch (b.kind) {
      case 'p':
        return <div key={i}>{withBreaks(b.lines)}</div>
      case 'h':
        return (
          <div key={i} style={{ fontWeight: 600, fontSize: b.level <= 2 ? 13.5 : 12.5 }}>
            {renderInline(b.text)}
          </div>
        )
      case 'ul':
      case 'ol': {
        const Tag = b.kind
        return (
          <Tag key={i} style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it)}</li>
            ))}
          </Tag>
        )
      }
      case 'code':
        return (
          <pre
            key={i}
            style={{
              margin: 0,
              padding: '6px 8px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-soft)',
              borderRadius: 6,
              fontSize: 11.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'var(--font-mono, ui-monospace, monospace)'
            }}
          >
            {b.text}
          </pre>
        )
      case 'quote':
        return (
          <div key={i} style={{ borderLeft: '2px solid var(--border)', paddingLeft: 8, color: 'var(--text-muted)' }}>
            {withBreaks(b.lines)}
          </div>
        )
      case 'hr':
        return <hr key={i} style={{ border: 0, borderTop: '1px solid var(--border-soft)', margin: '2px 0', width: '100%' }} />
    }
  })
}

// Order matters: code first (its contents are literal), then bold before italic.
const INLINE_RE = /(`[^`]+`)|(\*\*[^*]+\*\*|(?<!\w)__[^_]+__(?!\w))|(\*[^*\s][^*]*\*|(?<!\w)_[^_\s][^_]*_(?!\w))|(\[[^\]]+\]\([^)]+\))/

function renderInline(src: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let rest = src
  let key = 0
  while (rest) {
    const m = INLINE_RE.exec(rest)
    if (!m) {
      out.push(rest)
      break
    }
    if (m.index > 0) out.push(rest.slice(0, m.index))
    const tok = m[0]
    if (m[1]) {
      out.push(
        <code
          key={key++}
          style={{
            fontFamily: 'var(--font-mono, ui-monospace, monospace)',
            fontSize: '0.92em',
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-soft)',
            borderRadius: 4,
            padding: '0 3px'
          }}
        >
          {tok.slice(1, -1)}
        </code>
      )
    } else if (m[2]) {
      out.push(<strong key={key++}>{renderInline(tok.slice(2, -2))}</strong>)
    } else if (m[3]) {
      out.push(<em key={key++}>{renderInline(tok.slice(1, -1))}</em>)
    } else {
      const label = tok.slice(1, tok.indexOf(']('))
      out.push(
        <span key={key++} style={{ textDecoration: 'underline' }}>
          {renderInline(label)}
        </span>
      )
    }
    rest = rest.slice(m.index + tok.length)
  }
  return out
}
