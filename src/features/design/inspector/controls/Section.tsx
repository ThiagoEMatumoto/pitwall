import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'

interface Props {
  title: string
  summary?: string
  children: ReactNode
  defaultOpen?: boolean
  // Rendered on the right of the header (a toggle, an add button).
  action?: ReactNode
}

export function Section({ title, summary, children, defaultOpen = true, action }: Props) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="border-b border-[var(--color-border)]">
      <div className="flex items-center gap-g1 px-g4 py-g2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="focus-ring flex min-w-0 flex-1 items-center gap-g1 text-left text-caption font-medium text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
        >
          <Icon as={open ? ChevronDown : ChevronRight} size={12} />
          {title}
          {!open && summary && (
            <span className="ml-auto truncate text-ui numeric-tabular text-text">{summary}</span>
          )}
        </button>
        {action}
      </div>
      {open && <div className="flex flex-col gap-g3 px-g4 pb-g4">{children}</div>}
    </section>
  )
}

// Label + control on one row; the inspector is a two-column grid everywhere.
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[64px_1fr] items-center gap-g2">
      <span className="truncate text-caption text-[var(--color-text-dim)]" title={label}>
        {label}
      </span>
      <div className="min-w-0 text-ui numeric-tabular">{children}</div>
    </div>
  )
}
