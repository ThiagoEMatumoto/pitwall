import type { ReactNode } from 'react'

// Casca dos cards da Home: material do tema + borda hairline, nada de cor fixa
// (funciona no tema claro).
export const HOME_CARD =
  'material-base rounded-sheet border border-[var(--color-hairline)] shadow-elevation-1'

// Rótulo de seção da Home (TORRE DE TEMPOS, BANDEIRAS, FEATURES EM FOCO).
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="font-display text-caption font-bold tracking-[0.16em] text-[var(--color-text)] [font-stretch:125%]">
      {children}
    </h2>
  )
}
