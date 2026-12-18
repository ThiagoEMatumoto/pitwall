// O que o renderer precisa saber no 1º frame, antes de qualquer IPC: se a intro
// roda, com som ou não, com qual tema e se a GPU está desligada. O main lê do banco ao criar a
// janela e passa por additionalArguments; o preload expõe em window.api.boot.

export const SHOW_INTRO_ON_BOOT_KEY = 'app.showIntroOnBoot'
export const INTRO_SOUND_KEY = 'app.introSound'
export const THEME_PREF_KEY = 'theme'
export const BOOT_ARG_PREFIX = '--pitwall-boot='

// Mesmo formato do ThemePref do renderer (src/lib/themes.ts).
export interface BootThemePref {
  presetId: string
  accent?: string
}

export interface BootPrefs {
  showIntro: boolean
  introSound: boolean
  theme: BootThemePref | null
  gpuOff: boolean
}

export const DEFAULT_BOOT_PREFS: BootPrefs = {
  showIntro: true,
  introSound: false,
  theme: null,
  gpuOff: false,
}

export function toBootThemePref(raw: unknown): BootThemePref | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { presetId, accent } = raw as Record<string, unknown>
  if (typeof presetId !== 'string') return null
  return typeof accent === 'string' ? { presetId, accent } : { presetId }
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
    // Desligado salvo o valor explícito true.
    introSound: r.introSound === true,
    theme: toBootThemePref(r.theme),
    gpuOff: r.gpuOff === true,
  }
}
