import { useState } from 'react'

/** An error message that can never push the buttons around it out of reach: it wraps, keeps its line breaks and
 *  scrolls inside a bounded box once it's long (an npm or compiler log runs to hundreds of lines). Long messages
 *  also get a Copy button, since a log is what you paste when asking for help. */
export function ErrorText({
  message,
  maxHeight = 200,
  fontSize = 12,
  margin
}: {
  message: string
  maxHeight?: number | string
  fontSize?: number
  margin?: string
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const long = message.length > 240 || message.includes('\n')
  return (
    <div style={{ margin, minWidth: 0 }}>
      <div
        role="alert"
        className="scroll-region"
        style={{
          maxHeight,
          overflow: 'auto',
          color: 'var(--danger)',
          fontSize,
          lineHeight: 1.5,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          userSelect: 'text',
          ...(long
            ? {
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border-soft)',
                background: 'var(--bg-deep)',
                fontFamily: 'var(--font-mono)',
                fontSize: fontSize - 0.5
              }
            : null)
        }}
      >
        {message}
      </div>
      {long && (
        <button
          type="button"
          className="btn btn-ghost focus-ring"
          style={{ marginTop: 6, padding: '3px 10px', fontSize: 11.5 }}
          onClick={() => {
            void navigator.clipboard
              .writeText(message)
              .then(() => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1500)
              })
              .catch(() => undefined)
          }}
        >
          {copied ? 'Copied' : 'Copy error'}
        </button>
      )}
    </div>
  )
}
