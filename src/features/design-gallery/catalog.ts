// Catálogo de tokens exibidos na galeria. Só nomes e classes: os valores vêm de
// tokens.css em runtime. Classes escritas por extenso para o scanner do Tailwind.

import type { ThemeTokenKey } from '@/lib/themes'

export const TYPE_SCALE = [
  { name: 'caption', className: 'text-caption' },
  { name: 'label', className: 'text-label' },
  { name: 'ui', className: 'text-ui' },
  { name: 'body', className: 'text-body' },
  { name: 'headline', className: 'text-headline' },
  { name: 'title', className: 'text-title' },
  { name: 'display', className: 'text-display' },
] as const

export const COLOR_TOKENS = [
  'bg',
  'surface',
  'surface-2',
  'border',
  'text',
  'text-dim',
  'accent',
  'accent-dim',
  'accent2',
  'accent-solid',
  'on-accent-solid',
  'success',
  'warning',
  'danger',
  'info',
  'violet',
  'flag-attention',
  'flag-attention-fill',
  'on-flag-attention',
  'flag-running',
  'flag-error',
] as const

export const DERIVED_COLOR_TOKENS = [
  'hairline',
  'fill-hover',
  'fill-active',
  'on-accent',
  'focus-ring',
  'scrim',
  'text-hero-dim',
] as const

// Mesmos pares do tokens.contrast.test.ts.
export const CONTRAST_FOREGROUNDS: ThemeTokenKey[] = [
  'text',
  'text-dim',
  'accent',
  'accent2',
  'success',
  'warning',
  'danger',
  'info',
  'flag-attention',
  'flag-running',
  'flag-error',
]
export const CONTRAST_BACKGROUNDS: ThemeTokenKey[] = ['bg', 'surface', 'surface-2']
export const AA_RATIO = 4.5

export const SPACING = [
  { name: 'g1', className: 'w-g1' },
  { name: 'g2', className: 'w-g2' },
  { name: 'g3', className: 'w-g3' },
  { name: 'g4', className: 'w-g4' },
  { name: 'g5', className: 'w-g5' },
  { name: 'g6', className: 'w-g6' },
  { name: 'g7', className: 'w-g7' },
  { name: 'g8', className: 'w-g8' },
  { name: 'g10', className: 'w-g10' },
  { name: 'g12', className: 'w-g12' },
  { name: 'g16', className: 'w-g16' },
] as const

export const RADII = [
  { name: 'control', className: 'rounded-control', use: 'botão, input, chip' },
  { name: 'card', className: 'rounded-card', use: 'card, linha de lista, popover' },
  { name: 'panel', className: 'rounded-panel', use: 'painel, card grande' },
  { name: 'sheet', className: 'rounded-sheet', use: 'sheet, modal' },
] as const

export const ELEVATIONS = [
  { name: 'elevation-1', className: 'shadow-elevation-1', use: 'controle/card em repouso' },
  { name: 'elevation-2', className: 'shadow-elevation-2', use: 'hover, drag, menu' },
  { name: 'elevation-3', className: 'shadow-elevation-3', use: 'popover, sheet' },
] as const

export const MATERIALS = [
  { name: 'base', className: 'material-base', use: 'painel sobre o fundo da janela' },
  { name: 'elevated', className: 'material-elevated', use: 'card/menu dentro de um painel' },
  { name: 'floating', className: 'material-floating', use: 'popover/sheet, vidro com blur' },
] as const

export const DURATIONS = ['--duration-fast', '--duration-base', '--duration-slow'] as const

// Cada curva com a duração recomendada em tokens.css.
export const EASES = [
  {
    name: 'standard',
    className: 'ease-standard duration-(--duration-base)',
    duration: '--duration-base',
  },
  {
    name: 'enter',
    className: 'ease-enter duration-(--duration-base)',
    duration: '--duration-base',
  },
  { name: 'exit', className: 'ease-exit duration-(--duration-base)', duration: '--duration-base' },
  {
    name: 'spring-snappy',
    className: 'ease-spring-snappy duration-(--duration-base)',
    duration: '--duration-base',
  },
  {
    name: 'spring-smooth',
    className: 'ease-spring-smooth duration-(--duration-slow)',
    duration: '--duration-slow',
  },
  {
    name: 'spring-bouncy',
    className: 'ease-spring-bouncy duration-(--duration-slow)',
    duration: '--duration-slow',
  },
] as const
