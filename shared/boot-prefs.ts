// O que o renderer precisa saber no 1º frame, antes de qualquer IPC: se a intro
// roda, com qual tema e se a GPU está desligada. O main lê do banco ao criar a
// janela e passa por additionalArguments; o preload expõe em window.api.boot.

export const SHOW_INTRO_ON_BOOT_KEY = 'app.showIntroOnBoot'
export const THEME_PREF_KEY = 'theme'
export const BOOT_ARG_PREFIX = '--pitwall-boot='

export const INTRO_VARIANTS = ['lights', 'streaks'] as const
export type IntroVariant = (typeof INTRO_VARIANTS)[number]
export const DEFAULT_INTRO_VARIANT: IntroVariant = 'streaks'

// Mesmo formato do ThemePref do renderer (src/lib/themes.ts).
export interface BootThemePref {
  presetId: string
  accent?: string
}

export interface BootPrefs {
  showIntro: boolean
  theme: BootThemePref | null
  gpuOff: boolean
  introVariant: IntroVariant
}

export const DEFAULT_BOOT_PREFS: BootPrefs = {
  showIntro: true,
  theme: null,
  gpuOff: false,
  introVariant: DEFAULT_INTRO_VARIANT,
}

export function toBootThemePref(raw: unknown): BootThemePref | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { presetId, accent } = raw as Record<string, unknown>
  if (typeof presetId !== 'string') return null
  return typeof accent === 'string' ? { presetId, accent } : { presetId }
}

export function toIntroVariant(raw: unknown): IntroVariant {
  return INTRO_VARIANTS.find((v) => v === raw) ?? DEFAULT_INTRO_VARIANT
}

export function encodeBootArg(prefs: BootPrefs): string {
  return `${BOOT_ARG_PREFIX}${encodeURIComponent(JSON.stringify(prefs))}`
}

// argv vem do processo do renderer: qualquer coisa fora do contrato cai no default.
export function parseBootArg(argv: readonly string[]): BootPrefs {
  const arg = argv.find((a) => a.startsWith(BOOT_ARG_PREFIX))
  if (!arg) return DEFAULT_BOOT_PREFS
  let raw: unknown
  try {
    raw = JSON.parse(decodeURIComponent(arg.slice(BOOT_ARG_PREFIX.length)))
  } catch {
    return DEFAULT_BOOT_PREFS
  }
  if (typeof raw !== 'object' || raw === null) return DEFAULT_BOOT_PREFS
  const r = raw as Record<string, unknown>
  return {
    showIntro: r.showIntro !== false,
    theme: toBootThemePref(r.theme),
    gpuOff: r.gpuOff === true,
    introVariant: toIntroVariant(r.introVariant),
  }
}
