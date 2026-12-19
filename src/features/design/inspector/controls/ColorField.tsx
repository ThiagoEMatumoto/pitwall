import { Popover } from '@/components/ui/primitives/Popover'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ColorSelect } from '@/components/ui/ColorSelect'

export interface TokenOption {
  name: string
  value: string
}

interface Props {
  value: string
  onCommit: (value: string) => void
  tokens?: readonly TokenOption[]
  placeholder?: string
  // Computed colour shown as swatch + placeholder while there is no inline value.
  computed?: string
}

const HEX_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const TOKEN_RE = /^var\(--color-([a-z0-9_-]+)\)$/i

// "var(--color-surface)" does not fit the field; at rest it reads as the
// token's name. The raw value comes back while editing.
export function displayColor(value: string): string {
  const m = TOKEN_RE.exec(value.trim())
  return m ? `token: ${m[1]}` : value
}

// Tooltip for the swatch and the field: the token's full name and the value
// it resolves to, since at rest the field only shows "token: <name>".
export function colorTitle(value: string, tokens: readonly TokenOption[]): string | undefined {
  const m = TOKEN_RE.exec(value.trim())
  if (!m) return value || undefined
  const resolved = tokens.find((t) => t.name === m[1])?.value
  return `Token --color-${m[1]}${resolved ? ` · ${resolved}` : ''}`
}

// Swatch background: a var(--token) resolves inside the app chrome, not in
// the artboard, so we show the token's declared value instead.
function swatchColor(value: string, tokens: readonly TokenOption[]): string {
  const m = TOKEN_RE.exec(value.trim())
  if (m) return tokens.find((t) => t.name === m[1])?.value ?? 'transparent'
  return value || 'transparent'
}

export function ColorField({ value, onCommit, tokens = [], placeholder, computed }: Props) {
  const [draft, setDraft] = useState(value)
  const [open, setOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => setDraft(value), [value])

  // Focusing swaps "token: text" for the raw var, which drops the caret at
  // the end; select it all so typing replaces instead of appending.
  useLayoutEffect(() => {
    if (focused) inputRef.current?.select()
  }, [focused])

  function commit(next: string): void {
    const trimmed = next.trim()
    setDraft(trimmed)
    if (trimmed !== value) onCommit(trimmed)
  }

  const tooltip = colorTitle(draft, tokens)
  const pickerValue = HEX_RE.test(value)
    ? value
    : HEX_RE.test(computed ?? '')
      ? computed!
      : '#000000' // design-lint-ignore: document content

  return (
    <div className="relative">
      <div className="flex h-g6 items-center gap-[6px] rounded-control border border-[var(--color-border)] bg-[var(--color-bg)] pl-g1 text-caption focus-within:border-[var(--color-accent)]">
        <button
          type="button"
          ref={anchorRef}
          aria-expanded={open}
          aria-label="Escolher cor"
          title={tooltip}
          onClick={() => setOpen((o) => !o)}
          className="focus-ring h-g4 w-g4 shrink-0 rounded-control border border-[var(--color-border)]"
          style={{ background: swatchColor(value || computed || '', tokens) }}
        />
        <input
          ref={inputRef}
          type="text"
          value={focused ? draft : displayColor(draft)}
          title={tooltip}
          placeholder={placeholder ?? computed ?? '—'}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            commit(draft)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              setDraft(value)
              e.currentTarget.blur()
            }
          }}
          className="h-full w-full min-w-0 bg-transparent pr-g1 font-mono text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-dim)]"
        />
      </div>
      <Popover
        anchorRef={anchorRef}
        open={open}
        onOpenChange={setOpen}
        aria-label="Escolher cor"
        className="w-[224px] p-g2"
      >
        <ColorSelect
          value={pickerValue}
          onChange={(hex) => {
            commit(hex)
          }}
        />
        {tokens.length > 0 && (
          <div className="mt-g2 border-t border-[var(--color-border)] pt-g2">
            <div className="mb-g1 text-caption text-[var(--color-text-dim)]">Tokens</div>
            <ul className="flex max-h-g40 flex-col overflow-y-auto">
              {tokens.map((t) => (
                <li key={t.name}>
                  <button
                    type="button"
                    title={`--color-${t.name} · ${t.value}`}
                    onClick={() => {
                      commit(`var(--color-${t.name})`)
                      setOpen(false)
                    }}
                    className="flex w-full items-center gap-g2 rounded-control px-g1 py-g0h text-left text-caption text-[var(--color-text-dim)] transition hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
                  >
                    <span
                      className="h-g3 w-g3 rounded-control border border-[var(--color-border)]"
                      style={{ background: t.value }}
                    />
                    <span className="truncate">{t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Popover>
    </div>
  )
}
