import { useEffect, useRef, useState } from 'react'

interface InlineInputProps {
  initialValue: string
  indent: number
  icon?: JSX.Element
  onCommit: (value: string) => void
  onCancel: () => void
}

/** In-place editable row used for rename and new-file/new-folder creation, matching
 *  Obsidian's inline-rename behavior instead of a native prompt(). */
export function InlineInput({ initialValue, indent, icon, onCommit, onCancel }: InlineInputProps): JSX.Element {
  const [value, setValue] = useState(initialValue)
  const ref = useRef<HTMLInputElement>(null)
  const committed = useRef(false)

  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])

  function commit(): void {
    if (committed.current) return
    committed.current = true
    const trimmed = value.trim()
    if (trimmed && trimmed !== initialValue) onCommit(trimmed)
    else onCancel()
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', paddingLeft: 8 + indent * 14 }}>
      {icon}
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Escape') {
            committed.current = true
            onCancel()
          }
        }}
        style={{
          flex: 1,
          background: 'var(--bg-elevated)',
          border: '1px solid var(--cyan-deep)',
          borderRadius: 4,
          color: 'var(--text)',
          fontSize: 13,
          padding: '2px 6px',
          outline: 'none'
        }}
      />
    </div>
  )
}
