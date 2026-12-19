// Como o header da sessão degrada pela largura REAL do painel (4 panes lado a
// lado caem em ~320-480px). Nada se perde: o que sai da linha vai para o menu
// "…" ou para o tooltip. Puro para ser testado nas larguras de referência.
export interface HeaderLayout {
  // Faixa de telemetria completa: meta sobre o título grande, rótulo sobre valor.
  // Abaixo disso (split), o header vira uma linha só.
  hero: boolean
  // Modelo e tempo da última atividade visíveis na linha; abaixo disso, só no
  // tooltip do contexto e do status.
  telemetryInline: boolean
  // "vincular a uma frente" vira só o ícone (aria-label/tooltip mantêm o texto).
  featureLinkIconOnly: boolean
  // Chips de relacionadas sem piso de largura: truncam em vez de empurrar.
  chipsShrink: boolean
  // Marcar mãe, tornar filha e bastão (fora do crítico) vão para o "…".
  secondaryInMenu: boolean
  // Toggle Chat⇄Terminal também vai para o "…".
  toggleInMenu: boolean
}

export const HEADER_HERO_MIN = 960
export const HEADER_COMPACT_BELOW = 720
export const HEADER_TIGHT_BELOW = 480

export function headerLayout(width: number | undefined): HeaderLayout {
  // Antes da 1ª medição (e em jsdom): tudo à vista, no hero. Uma pane em split
  // nasce hero e encolhe para a linha na 1ª medição (um fit a mais na montagem).
  const w = width ?? Number.POSITIVE_INFINITY
  const compact = w < HEADER_COMPACT_BELOW
  const tight = w < HEADER_TIGHT_BELOW
  return {
    hero: w >= HEADER_HERO_MIN,
    telemetryInline: !compact,
    featureLinkIconOnly: compact,
    chipsShrink: compact,
    secondaryInMenu: compact,
    toggleInMenu: tight,
  }
}
