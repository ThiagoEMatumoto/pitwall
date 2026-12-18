import type { ReactNode } from 'react'
import { cx } from '@/features/brand'

// Casca dos cards da Home: material do tema + borda hairline, nada de cor fixa
// (funciona no tema claro).
export const HOME_CARD =
  'material-base rounded-sheet border border-[var(--color-hairline)] shadow-elevation-1'

// Título de seção da Home, em sentence case. Só a Torre (ranking) passa
// `uppercase tracking-caps` por className.
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cx('text-headline text-[var(--color-text)]', className)}>{children}</h2>
}
