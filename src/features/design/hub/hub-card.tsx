import type { DesignFolder } from '@shared/types/design'
import { folderDotStyle } from './folder-colors'

// Casca dos cards dos dois hubs (DocCard e DiagramCard): um lugar só, para os
// dois não divergirem de novo.

// Hover: o card sobe 2px, ganha sombra (spring suave) e um tom por cima do
// surface (gradiente: não troca o bg). Sem overflow-hidden: o anel de foco do
// ::after fica fora da borda.
export const CARD_CLASS =
  'relative flex h-full flex-col gap-g3 rounded-panel border border-hairline bg-surface p-g3 transition-[translate,scale,box-shadow,background-color] duration-(--duration-base) ease-spring-smooth hover:-translate-y-[2px] hover:shadow-elevation-2 hover:bg-[linear-gradient(var(--color-fill-hover),var(--color-fill-hover))] motion-reduce:transition-none motion-reduce:hover:translate-y-0'

// Press: afunda (spring rápida), menos quando o aperto é no menu do card. Só
// com movimento permitido: o seletor arbitrário venceria um motion-reduce:scale-100.
export const CARD_PRESS_CLASS =
  'active:duration-(--duration-fast) active:ease-spring-snappy motion-safe:[&:active:not(:has([data-card-action]:active))]:scale-[0.98]'

// Pasta na meta do card. Só nome e cor: serve às pastas do Design e às do Diagramas.
export function FolderChip({ folder }: { folder: Pick<DesignFolder, 'name' | 'color'> }) {
  return (
    <span className="flex min-w-0 items-center gap-g1">
      <span
        aria-hidden
        className="size-g2 shrink-0 rounded-full"
        style={folderDotStyle(folder.color)}
      />
      <span className="truncate">{folder.name}</span>
    </span>
  )
}
