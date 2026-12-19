import { contrastRatio, mixHex } from './contrast'

export type ThemeTokenKey =
  | 'bg'
  | 'surface'
  | 'surface-2'
  | 'border'
  | 'text'
  | 'text-dim'
  | 'accent'
  | 'accent-dim'
  | 'accent2'
  | 'accent-solid'
  | 'on-accent-solid'
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'flag-attention'
  | 'flag-attention-fill'
  | 'on-flag-attention'
  | 'flag-running'
  | 'flag-error'

export type ThemeTokens = Record<ThemeTokenKey, string>

export type ThemeScheme = 'dark' | 'light'

export interface ThemePreset {
  id: string
  label: string
  scheme: ThemeScheme
  tokens: ThemeTokens
}

// Vácuo é o default da marca Pitwall. As chaves internas (ember/slate/ocean/
// forest) são preservadas como IDs persistidos em prefs (ThemePref.presetId) —
// só valores e labels mudam, então preferências salvas não quebram:
// slate→Vácuo (default), forest→Sinal, ocean→Gelo, ember→Papaia (ex-laranja),
// paper→Claro (único tema claro).
export const DEFAULT_PRESET_ID = 'slate'

// Semântica do acento (vale em todos os temas):
// - accent: destaque SEGURO como texto, ícone, borda e anel de foco (AA ≥4.5
//   sobre bg/surface/surface-2, travado em src/styles/tokens.contrast.test.ts).
//   É o que as ~160 classes text-accent/var(--color-accent) já usam.
// - accent-solid: preenchimento do controle primário, sempre com texto em
//   on-accent-solid. No Claro o laranja da marca não passa AA como texto sobre
//   fundo claro, por isso lá accent (texto) e accent-solid (preenchimento) diferem.
const PITWALL_ORANGE = '#FF5A1F'
const PITWALL_ORANGE_INK = '#1A0A03'

// Texto e semânticas dos temas escuros anteriores ao mockup híbrido (Sinal, Gelo,
// Papaia). O Vácuo usa os neutros do mockup; o Claro tem variantes escuras
// próprias, porque as dos temas escuros somem sobre fundo claro.
const TEXT_DARK = { text: '#F1F0F6', 'text-dim': '#A5A1BD' } as const
const SEMANTIC_DARK = {
  success: '#6FD695',
  warning: '#FFB057',
  danger: '#FF8D75',
  info: '#7FA7E8',
} as const

// Bandeiras de pista: attention = "sua vez" (amarelo puro), running = "andando"
// (verde), error = vermelho. Separadas das cores de estado (warning é âmbar) e
// longe do acento laranja; contraste e ΔE2000 travados em
// src/styles/tokens.contrast.test.ts. Valores do mockup aprovado. flag-error
// como texto só em superfície opaca; no floating, só ponto/ícone/borda com
// rótulo em cor de texto ao lado (regra em src/styles/tokens.css).
// flag-attention é a atenção como TEXTO; flag-attention-fill é a mesma atenção
// como marca ou preenchimento (ponto, barra, borda, badge), sempre com texto em
// on-flag-attention por cima. Nos escuros as duas são o mesmo amarelo; no Claro
// diferem (ver o comentário do claro).
const FLAGS_DARK = {
  'flag-attention': '#FFD23F',
  'flag-attention-fill': '#FFD23F',
  'flag-running': '#2FE38B',
  'flag-error': '#FF3D5A',
} as const

type BaseTokens = Omit<ThemeTokens, 'accent-solid' | 'on-accent-solid' | 'on-flag-attention'>

// Temas em que o próprio accent já passa como preenchimento do primário, com
// texto em bg (como antes do accent-solid existir). Nos escuros o texto sobre a
// bandeira amarela também é o bg.
function withAccentFill(t: BaseTokens): ThemeTokens {
  return { ...t, 'accent-solid': t.accent, 'on-accent-solid': t.bg, 'on-flag-attention': t.bg }
}

const vacuo: ThemeTokens = {
  bg: '#07070A',
  surface: '#0F0F14',
  'surface-2': '#16161D',
  border: '#26252E',
  text: '#F4F3EF',
  'text-dim': '#A6A4B0',
  accent: PITWALL_ORANGE,
  'accent-dim': darken(PITWALL_ORANGE),
  accent2: '#B47CFF',
  'accent-solid': PITWALL_ORANGE,
  'on-accent-solid': PITWALL_ORANGE_INK,
  ...SEMANTIC_DARK,
  ...FLAGS_DARK,
  'on-flag-attention': '#07070A',
}

const sinal = withAccentFill({
  bg: '#0B0D0C',
  surface: '#121614',
  'surface-2': '#182019',
  border: '#232B26',
  ...TEXT_DARK,
  accent: '#35D07F',
  'accent-dim': darken('#35D07F'),
  accent2: '#7FE0A8',
  ...SEMANTIC_DARK,
  ...FLAGS_DARK,
})

const gelo = withAccentFill({
  bg: '#090D12',
  surface: '#101722',
  'surface-2': '#16202E',
  border: '#22303F',
  ...TEXT_DARK,
  accent: '#5FC9EA',
  'accent-dim': darken('#5FC9EA'),
  accent2: '#8FECD2',
  ...SEMANTIC_DARK,
  ...FLAGS_DARK,
})

const papaia = withAccentFill({
  bg: '#100D0A',
  surface: '#181310',
  'surface-2': '#201A14',
  border: '#33291F',
  ...TEXT_DARK,
  accent: '#FF8A50',
  'accent-dim': darken('#FF8A50'),
  accent2: '#FFC46B',
  ...SEMANTIC_DARK,
  ...FLAGS_DARK,
})

// Claro: o pior caso do vidro (texto escuro atrás do floating) escurece o fundo,
// então toda cor de texto precisa de ~6:1 sobre branco. text-dim é mais escuro
// que o usual porque o text-hero-dim (mistura fixa com bg em tokens.css) tem de
// ficar ≥3:1 sobre surface-2. Bandeiras: verde vira verde-petróleo para passar
// AA e manter ΔE dos laranjas. A atenção se divide em duas: texto ≥4.5 no pior
// caso do vidro exige L* ≤ 41, faixa em que todo âmbar é marrom e cai a ΔE < 8
// do warning (trava ≥15); por isso o TEXTO fica em ouro escuro e as MARCAS e
// preenchimentos usam um âmbar de verdade (≥3:1 non-text, ΔE ≥17 do warning e
// ≥20 dos laranjas), com tinta escura por cima (≥4.5).
const claro: ThemeTokens = {
  bg: '#F5F5F3',
  surface: '#FFFFFF',
  'surface-2': '#EEEEEB',
  border: '#DAD9D4',
  text: '#18171C',
  'text-dim': '#4E4C57',
  accent: '#A83B14',
  'accent-dim': darken('#A83B14'),
  accent2: '#7545BA',
  'accent-solid': PITWALL_ORANGE,
  'on-accent-solid': PITWALL_ORANGE_INK,
  success: '#376B3D',
  warning: '#935000',
  danger: '#9F2D2D',
  info: '#2F5FAC',
  'flag-attention': '#725D00',
  'flag-attention-fill': '#B67C00',
  'on-flag-attention': '#18171C',
  'flag-running': '#006D5B',
  'flag-error': '#B5174F',
}

export const PRESETS: ThemePreset[] = [
  { id: 'slate', label: 'Vácuo', scheme: 'dark', tokens: vacuo },
  { id: 'forest', label: 'Sinal', scheme: 'dark', tokens: sinal },
  { id: 'ocean', label: 'Gelo', scheme: 'dark', tokens: gelo },
  { id: 'ember', label: 'Papaia', scheme: 'dark', tokens: papaia },
  { id: 'paper', label: 'Claro', scheme: 'light', tokens: claro },
]

export function getPreset(id: string): ThemePreset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]
}

// Esquema dos tokens resolvidos. O bg identifica o preset porque o accent
// customizado (ThemePref.accent) não mexe no bg; assim quem só recebe tokens
// (applyTheme, onThemeChange, xterm) não precisa da pref.
export function schemeOf(tokens: ThemeTokens): ThemeScheme {
  return PRESETS.find((p) => p.tokens.bg === tokens.bg)?.scheme ?? 'dark'
}

export interface ThemePref {
  presetId: string
  accent?: string
}

// Darkens a hex color by mixing toward black, used to derive accent-dim
// from a custom accent so hover/secondary states stay coherent.
export function darken(hex: string, amount = 0.22): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 0xff
  const g = (n >> 8) & 0xff
  const b = n & 0xff
  const f = (c: number) => Math.round(c * (1 - amount))
  const out = (f(r) << 16) | (f(g) << 8) | f(b)
  return `#${out.toString(16).padStart(6, '0')}`
}

export interface XtermThemeColors {
  background: string
  foreground: string
  cursor: string
  cursorAccent: string
  selectionBackground: string
  black: string
  brightBlack: string
  red?: string
  green?: string
  yellow?: string
  blue?: string
  magenta?: string
  cyan?: string
  white?: string
  brightRed?: string
  brightGreen?: string
  brightYellow?: string
  brightBlue?: string
  brightMagenta?: string
  brightCyan?: string
  brightWhite?: string
}

// A paleta ANSI padrão do xterm.js é feita para fundo escuro: white, yellow e os
// brights somem sobre o Claro. Esta é a do GitHub Light (Primer), com white e
// brightWhite escurecidos para ≥3:1 sobre o bg do Claro (travado em teste).
const ANSI_LIGHT = {
  red: '#CF222E',
  green: '#116329',
  yellow: '#7D4E00',
  blue: '#0969DA',
  magenta: '#8250DF',
  cyan: '#1B7C83',
  white: '#6E7781',
  brightRed: '#A40E26',
  brightGreen: '#1A7F37',
  brightYellow: '#946300',
  brightBlue: '#0550AE',
  brightMagenta: '#6E40C9',
  brightCyan: '#136B73',
  brightWhite: '#7C848E',
} as const

// Seleção do xterm no Claro. O border (#DAD9D4) dava 1,29:1 sobre o bg e a
// seleção quase sumia; este cinza-azulado chega a ≥1,5:1 sobre o bg mantendo o
// texto ≥7:1 por cima (travado em teste). Mais escuro que isso derruba as cores
// ANSI claras (white/brightWhite) sobre a seleção. O xterm pinta a variante
// opaca (blend com o bg), então o hex é o que aparece na tela.
const SELECTION_LIGHT = '#C2C7CF'

// Tema do xterm derivado dos tokens do app: mapeia bg/text/accent/border/
// surface/text-dim do tema ativo para os campos que o xterm entende, de modo
// que o terminal herda o accent da marca sem cor hardcoded. No escuro, os
// Contraste mínimo do xterm: no Claro, o texto é ajustado até 4.5:1 contra o
// fundo da célula. As TUIs pintam com cores de 256/truecolor pensadas para fundo
// escuro, que não passam pela paleta ANSI. Nos escuros fica desligado (1).
export function xtermMinimumContrast(tokens: ThemeTokens): number {
  return schemeOf(tokens) === 'light' ? 4.5 : 1
}

// campos ANSI omitidos caem no padrão do xterm; no claro, vêm de ANSI_LIGHT.
export function xtermTheme(tokens: ThemeTokens): XtermThemeColors {
  const base = {
    background: tokens.bg,
    foreground: tokens.text,
    cursor: tokens.accent,
    cursorAccent: tokens.bg,
    selectionBackground: tokens.border,
    brightBlack: tokens['text-dim'],
  }
  if (schemeOf(tokens) === 'light') {
    return { ...base, black: tokens.text, selectionBackground: SELECTION_LIGHT, ...ANSI_LIGHT }
  }
  return { ...base, black: tokens.surface }
}

const ACCENT_TEXT_MIN_CONTRAST = 4.5
const ACCENT_MIX_STEPS = 20

function readsOnSurfaces(color: string, t: ThemeTokens): boolean {
  return [t.bg, t.surface, t['surface-2']].every(
    (surface) => contrastRatio(color, surface) >= ACCENT_TEXT_MIN_CONTRAST,
  )
}

// O accent é texto/ícone/anel de foco: um customizado que não passa AA sobre as
// superfícies do preset (ex.: lilás claro no Claro) é puxado em direção ao text
// do preset até passar. O preenchimento (accent-solid) segue a cor escolhida.
function readableAccent(accent: string, t: ThemeTokens): string {
  if (readsOnSurfaces(accent, t)) return accent
  for (let i = 1; i <= ACCENT_MIX_STEPS; i++) {
    const candidate = mixHex(accent, t.text, 1 - i / ACCENT_MIX_STEPS)
    if (readsOnSurfaces(candidate, t)) return candidate
  }
  return t.text
}

export function resolveTokens(pref: ThemePref | null | undefined): ThemeTokens {
  const t = getPreset(pref?.presetId ?? DEFAULT_PRESET_ID).tokens
  const custom = pref?.accent
  if (!custom) return t
  const accent = readableAccent(custom, t)
  // Texto do primário: entre a tinta escura, o bg e o text do preset, o que ler
  // melhor sobre a cor escolhida. O bg do Claro sobre um accent claro dava ~2,4:1;
  // um accent escuro num tema escuro só lê com o text claro.
  const onAccentSolid = [PITWALL_ORANGE_INK, t.bg, t.text].reduce((best, c) =>
    contrastRatio(c, custom) > contrastRatio(best, custom) ? c : best,
  )
  return {
    ...t,
    accent,
    'accent-dim': darken(accent),
    'accent-solid': custom,
    'on-accent-solid': onAccentSolid,
  }
}
