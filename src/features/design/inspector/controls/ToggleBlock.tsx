import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'

interface Props {
  label: string
  // Shown dimmed after the label (the active preset).
  hint?: string
  enabled: boolean
  onToggle: (enabled: boolean) => void
  testId?: string
  children: ReactNode
}

// A collapsible sub-block with an on/off switch in its header. Turning it on
// also opens it: the fields appear where the eye already is.
export function ToggleBlock({ label, hint, enabled, onToggle, testId, children }: Props) {
  const [open, setOpen] = useState(enabled)

  useEffect(() => {
    if (enabled) setOpen(true)
  }, [enabled])

  return (
    <div className="rounded-control border border-[var(--color-border)]">
      <div className="flex h-g7 items-center gap-g1 px-[6px]">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-g1 text-left text-caption text-[var(--color-text)]"
        >
          <Icon as={open ? ChevronDown : ChevronRight} size={12} className="shrink-0 opacity-70" />
          <span className="shrink-0">{label}</span>
          {hint && enabled && (
            <span className="truncate text-caption text-[var(--color-text-dim)]">· {hint}</span>
          )}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`${label}: ${enabled ? 'ligado' : 'desligado'}`}
          data-testid={testId}
          onClick={() => onToggle(!enabled)}
          className={`relative h-[14px] w-g6 shrink-0 rounded-full transition ${
            enabled ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-surface-2)]'
          }`}
        >
          <span
            className={`absolute top-g0h h-[10px] w-[10px] rounded-full bg-[var(--color-bg)] transition ${
              enabled ? 'left-g3' : 'left-g0h'
            }`}
          />
        </button>
      </div>
      {open && enabled && <div className="flex flex-col gap-g2 px-[6px] pb-g2">{children}</div>}
    </div>
  )
}
