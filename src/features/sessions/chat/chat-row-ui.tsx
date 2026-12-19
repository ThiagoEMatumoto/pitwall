import { ChevronRight } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'

// Linha clicável de telemetria: mesma altura, mesmo foco, mesmo chevron em
// todo o chat — linhas de ferramenta, grupo e raciocínio falam a mesma língua.
export const ROW_BUTTON =
  'group/row flex w-full min-w-0 items-center gap-g2 rounded-control px-g2 py-g1 text-left text-caption transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] focus-ring'

export function Chevron({ open }: { open: boolean }) {
  return (
    <Icon
      as={ChevronRight}
      size={12}
      className={`shrink-0 text-[var(--color-text-dim)] transition-transform duration-(--duration-base) ease-standard motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
    />
  )
}
