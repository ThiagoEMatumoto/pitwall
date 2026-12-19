import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, deltaE2000, mixHex } from '@/lib/contrast'
import {
  PRESETS,
  getPreset,
  type ThemeScheme,
  type ThemeTokenKey,
  type ThemeTokens,
} from '@/lib/themes'

// Contraste AA (4.5:1, texto normal) de todos os tokens de texto em todos os
// temas, escuros e Claro.
// Base e opacidade do material floating (e os demais materiais e tokens do
// Button) vêm do próprio tokens.css, para que mudar o valor lá quebre este teste
// em vez de passar despercebido.

const AA = 4.5
const TEXT_TOKENS: ThemeTokenKey[] = [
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
const SOLID_BACKGROUNDS: ThemeTokenKey[] = ['bg', 'surface', 'surface-2']
// Bandeiras vivem em materiais opacos (torre, pista, sidebar); sobre o floating o
// vermelho do mockup cai para ~3.4 no pior caso teórico (texto claro atrás do
// vidro), e a decisão foi manter o tom aprovado: no floating ele só aparece como
// elemento não textual (ponto, ícone, borda), que exige ≥3:1 (WCAG 1.4.11).
const NON_TEXT = 3
const FLOATING_TEXT_TOKENS = TEXT_TOKENS.filter((k) => k !== 'flag-error')

const TOKENS_CSS = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
const COMPONENTS_CSS = readFileSync(resolve(process.cwd(), 'src/styles/components.css'), 'utf8')

const LIGHT_RULE = /:root\[data-scheme='light'\]\s*\{([^}]*)\}/.exec(TOKENS_CSS)
if (!LIGHT_RULE) throw new Error(":root[data-scheme='light'] not found in tokens.css")
const LIGHT_CSS = LIGHT_RULE[1]
const ROOT_CSS = TOKENS_CSS.replace(LIGHT_RULE[0], '')

// Valor da custom property como o esquema a vê: no Claro o bloco
// :root[data-scheme='light'] vence o :root.
function cssValue(prop: string, scheme: ThemeScheme): string {
  const re = new RegExp(`${prop}:\\s*([^;]+);`)
  const m = (scheme === 'light' ? re.exec(LIGHT_CSS) : null) ?? re.exec(ROOT_CSS)
  if (!m) throw new Error(`${prop} not found in tokens.css`)
  return m[1].trim()
}

function colorToken(value: string): ThemeTokenKey {
  const m = /^var\(--color-([\w-]+)\)$/.exec(value)
  if (!m) throw new Error(`expected var(--color-…), got ${value}`)
  return m[1] as ThemeTokenKey
}

// color-mix(in srgb, var(--color-X) N%, transparent): o token X a N%.
function translucent(value: string): { key: ThemeTokenKey; weight: number } {
  const m = /^color-mix\(in srgb, var\(--color-([\w-]+)\) (\d+)%, transparent\)$/.exec(value)
  if (!m) throw new Error(`expected color-mix(… N%, transparent), got ${value}`)
  return { key: m[1] as ThemeTokenKey, weight: Number(m[2]) / 100 }
}

// Pior caso do vidro: atrás dele só há texto na cor do tema (claro nos escuros,
// escuro no Claro), que puxa o fundo para o lado do texto.
function floatingWorstCase(t: ThemeTokens, scheme: ThemeScheme): string {
  const { key, weight } = translucent(cssValue('--material-floating', scheme))
  return mixHex(t[key], t.text, weight)
}

// Mais claro = mais contraste contra o preto (a razão cresce com a luminância).
const lightness = (hex: string) => contrastRatio(hex, '#000000')

function heroDimWeight(): number {
  const m =
    /--color-text-hero-dim:\s*color-mix\(in srgb, var\(--color-text-dim\) (\d+)%, var\(--color-bg\)\)/.exec(
      TOKENS_CSS,
    )
  if (!m) throw new Error('--color-text-hero-dim not found in tokens.css')
  return Number(m[1]) / 100
}

describe('text token contrast (WCAG AA)', () => {
  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: text tokens on solid backgrounds`, () => {
      for (const fg of TEXT_TOKENS) {
        for (const bg of SOLID_BACKGROUNDS) {
          expect(contrastRatio(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
      }
    })

    it(`${preset.label}: text tokens on floating material, worst-case backdrop`, () => {
      const floating = floatingWorstCase(t, preset.scheme)
      for (const fg of FLOATING_TEXT_TOKENS) {
        expect(contrastRatio(t[fg], floating), `${fg} on floating`).toBeGreaterThanOrEqual(AA)
      }
    })

    it(`${preset.label}: flag-error as a non-text mark on floating, worst-case backdrop`, () => {
      const floating = floatingWorstCase(t, preset.scheme)
      expect(contrastRatio(t['flag-error'], floating)).toBeGreaterThanOrEqual(NON_TEXT)
    })

    // Button primário (--button-primary-fill/-text em tokens.css).
    it(`${preset.label}: on-accent-solid text over the accent-solid fill`, () => {
      expect(contrastRatio(t['on-accent-solid'], t['accent-solid'])).toBeGreaterThanOrEqual(AA)
    })

    // --color-on-accent (= bg) sobre accent e sobre o gradiente da marca
    // (accent → accent2), que segue em uso fora do Button.
    it(`${preset.label}: on-accent text over accent and the brand gradient`, () => {
      for (const fill of ['accent', 'accent2'] as const) {
        expect(contrastRatio(t.bg, t[fill]), `bg on ${fill}`).toBeGreaterThanOrEqual(AA)
      }
    })
  }
})

// Bandeiras de pista: não podem ser lidas como o acento laranja nem como o
// warning âmbar. CIEDE2000 ≥ 20 = cores claramente distintas lado a lado. A
// atenção vale como texto e como marca/preenchimento (flag-attention-fill).
const FLAG_TOKENS = ['flag-attention', 'flag-attention-fill', 'flag-running', 'flag-error'] as const
const ATTENTION_TOKENS = ['flag-attention', 'flag-attention-fill'] as const
const MIN_DE_VS_ORANGE = 20
const MIN_DE_ATTENTION_VS_WARNING = 15
// Acento da Wave 2 (mockup híbrida): fundo do botão "Revisar plano".
const WAVE2_ACCENT = '#FF5A1F'
// Medido 17.77; vizinhos por natureza (vermelho×laranja); o rótulo textual
// desambigua (decisão da mãe).
const MIN_DE_ERROR_VS_WAVE2 = 17

describe('flag tokens stay apart from the orange accent and from warning (CIEDE2000)', () => {
  const emberAccent = getPreset('ember').tokens.accent

  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: each flag stays apart from both orange accents`, () => {
      for (const flag of FLAG_TOKENS) {
        for (const orange of [emberAccent, WAVE2_ACCENT]) {
          const min =
            flag === 'flag-error' && orange === WAVE2_ACCENT ? MIN_DE_ERROR_VS_WAVE2 : MIN_DE_VS_ORANGE
          expect(deltaE2000(t[flag], orange), `${flag} vs ${orange}`).toBeGreaterThanOrEqual(min)
        }
      }
    })

    it(`${preset.label}: attention (text and fill) is >= ${MIN_DE_ATTENTION_VS_WARNING} from warning`, () => {
      for (const attention of ATTENTION_TOKENS) {
        expect(deltaE2000(t[attention], t.warning), attention).toBeGreaterThanOrEqual(
          MIN_DE_ATTENTION_VS_WARNING,
        )
      }
    })
  }
})

// Atenção como marca (ponto, barra, borda: ≥3:1 non-text, WCAG 1.4.11) e como
// preenchimento de badge, com on-flag-attention por cima (AA). Os badges e pontos
// do shell ficam em superfícies opacas e no dock do Pista, por isso o vidro também.
describe('attention as a mark or fill (flag-attention-fill + on-flag-attention)', () => {
  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: the fill is a >= ${NON_TEXT}:1 mark on solid backgrounds and on floating`, () => {
      for (const bg of SOLID_BACKGROUNDS) {
        expect(
          contrastRatio(t['flag-attention-fill'], t[bg]),
          `fill on ${bg}`,
        ).toBeGreaterThanOrEqual(NON_TEXT)
      }
      expect(
        contrastRatio(t['flag-attention-fill'], floatingWorstCase(t, preset.scheme)),
        'fill on floating',
      ).toBeGreaterThanOrEqual(NON_TEXT)
    })

    it(`${preset.label}: on-flag-attention text over the fill is >= AA`, () => {
      expect(
        contrastRatio(t['on-flag-attention'], t['flag-attention-fill']),
      ).toBeGreaterThanOrEqual(AA)
    })
  }
})

// O que sobe (card elevado, popover, sheet) nunca fica mais escuro que a página:
// a profundidade vem da sombra. No Claro o surface-2 é mais escuro que o bg, e
// fazia o elevado afundar.
describe('materials never sink below the page', () => {
  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: elevated and floating are at least as light as the bg`, () => {
      const materials = {
        elevated: colorToken(cssValue('--material-elevated', preset.scheme)),
        floating: translucent(cssValue('--material-floating', preset.scheme)).key,
        'floating-solid': colorToken(cssValue('--material-floating-solid', preset.scheme)),
      }
      for (const [name, key] of Object.entries(materials)) {
        expect(lightness(t[key]), `${name} (${key}) vs bg`).toBeGreaterThanOrEqual(lightness(t.bg))
      }
    })
  }

  // Com o elevado e o vidro brancos sobre branco no Claro, a hairline é o que
  // separa a camada além da sombra (o menu ⋯ do Pista, por exemplo).
  it('every material utility draws the hairline border', () => {
    for (const material of ['base', 'elevated', 'floating']) {
      const rule = new RegExp(`@utility material-${material}\\s*\\{([^}]*)`).exec(TOKENS_CSS)
      expect(rule, `@utility material-${material}`).not.toBeNull()
      expect(rule![1], material).toMatch(/border: 1px solid var\(--color-hairline\);/)
    }
  })

  it('Claro: elevated and floating sit on the white surface, not on surface-2', () => {
    expect(cssValue('--material-elevated', 'light')).toBe('var(--color-surface)')
    expect(cssValue('--material-floating-solid', 'light')).toBe('var(--color-surface)')
    expect(translucent(cssValue('--material-floating', 'light')).key).toBe('surface')
  })
})

// Button primário (tokens --button-* em tokens.css, aplicados em components.css).
// Anel de foco: o accent a 2px de um botão accent-solid se fundia ao botão; o anel
// do primário tem de contrastar com o fundo e ficar longe do preenchimento.
// Desabilitado: fundo neutro e texto legível, nunca o accent desbotado.
const MIN_DE_FROM_ACCENT_FILL = 20

describe('primary button: focus ring and disabled state', () => {
  const ring = colorToken(cssValue('--button-primary-focus-ring', 'dark'))
  const disabledText = colorToken(cssValue('--button-disabled-text', 'dark'))
  // --button-disabled-fill aponta para uma cor derivada (fill-active), que é o
  // texto do tema a N% sobre o que estiver atrás.
  const disabledFillVar = /^var\(--color-([\w-]+)\)$/.exec(
    cssValue('--button-disabled-fill', 'dark'),
  )
  if (!disabledFillVar) throw new Error('--button-disabled-fill must point to a --color-* var')
  const disabledFill = translucent(cssValue(`--color-${disabledFillVar[1]}`, 'dark'))

  it('components.css wires the tokens into the primitive (and disabled no longer fades)', () => {
    expect(COMPONENTS_CSS).toMatch(
      /\.pw-btn-primary:focus-visible\s*\{\s*outline-color: var\(--button-primary-focus-ring\);/,
    )
    const disabledRule = /\.pw-btn:disabled\s*\{([^}]*)\}/.exec(COMPONENTS_CSS)?.[1] ?? ''
    expect(disabledRule).toMatch(/color: var\(--button-disabled-text\);/)
    expect(disabledRule).not.toMatch(/opacity/)
    // As variantes com fundo ou borda viram o mesmo chip neutro, sem borda.
    const fillRule = /([^{}]+)\{([^}]*background: var\(--button-disabled-fill\);[^}]*)\}/.exec(
      COMPONENTS_CSS,
    )
    expect(fillRule, 'rule with background: var(--button-disabled-fill)').not.toBeNull()
    for (const variant of ['primary', 'secondary', 'destructive']) {
      expect(fillRule![1]).toContain(`.pw-btn-${variant}:disabled`)
    }
    expect(fillRule![2]).toMatch(/border-color: transparent;/)
  })

  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: the primary focus ring is >= ${NON_TEXT}:1 on the background and apart from the fill`, () => {
      for (const bg of SOLID_BACKGROUNDS) {
        expect(contrastRatio(t[ring], t[bg]), `ring on ${bg}`).toBeGreaterThanOrEqual(NON_TEXT)
      }
      expect(deltaE2000(t[ring], t['accent-solid'])).toBeGreaterThanOrEqual(MIN_DE_FROM_ACCENT_FILL)
    })

    it(`${preset.label}: disabled primary has neutral fill and AA text on every background`, () => {
      for (const bg of SOLID_BACKGROUNDS) {
        const fill = mixHex(t[disabledFill.key], t[bg], disabledFill.weight)
        expect(
          contrastRatio(t[disabledText], fill),
          `disabled text on ${bg}`,
        ).toBeGreaterThanOrEqual(AA)
        expect(
          deltaE2000(fill, t['accent-solid']),
          `disabled fill on ${bg} vs accent`,
        ).toBeGreaterThanOrEqual(MIN_DE_FROM_ACCENT_FILL)
      }
    })
  }
})

// Hero (text-hero, 52px): 1ª linha em text, 2ª em text-hero-dim, uma palavra em
// flag-attention.
describe('hero contrast', () => {
  // Critério AA large text (WCAG 1.4.3), válido só porque o token é restrito a ≥40px.
  const AA_LARGE = 3
  const weight = heroDimWeight()

  for (const preset of PRESETS) {
    const t = preset.tokens
    const heroDim = mixHex(t['text-dim'], t.bg, weight)

    it(`${preset.label}: text-hero-dim (2nd line) is >= ${AA_LARGE}:1 and below text-dim`, () => {
      for (const bg of SOLID_BACKGROUNDS) {
        const ratio = contrastRatio(heroDim, t[bg])
        expect(ratio, `text-hero-dim on ${bg}`).toBeGreaterThanOrEqual(AA_LARGE)
        expect(ratio, `text-hero-dim below text-dim on ${bg}`).toBeLessThan(
          contrastRatio(t['text-dim'], t[bg]),
        )
      }
    })

    it(`${preset.label}: the flag-attention word is >= AA 4.5:1`, () => {
      for (const bg of SOLID_BACKGROUNDS) {
        expect(contrastRatio(t['flag-attention'], t[bg]), `flag-attention on ${bg}`).toBeGreaterThanOrEqual(
          AA,
        )
      }
    })
  }
})

// Cor sólida de um token: var(--color-X) ou color-mix(in srgb, var(--color-A)
// N%, var(--color-B)).
function solidColor(value: string, t: ThemeTokens): string {
  const mix = /^color-mix\(in srgb, var\(--color-([\w-]+)\) (\d+)%, var\(--color-([\w-]+)\)\)$/.exec(
    value,
  )
  if (mix) return mixHex(t[mix[1] as ThemeTokenKey], t[mix[3] as ThemeTokenKey], Number(mix[2]) / 100)
  return t[colorToken(value)]
}

describe('segmented thumb is lighter than its track', () => {
  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: control-thumb sobre o trilho (fill-hover sobre surface)`, () => {
      const thumb = solidColor(cssValue('--color-control-thumb', preset.scheme), t)
      const { key, weight } = translucent(cssValue('--color-fill-hover', preset.scheme))
      const track = mixHex(t[key], t.surface, weight)
      expect(lightness(thumb), `thumb ${thumb} vs trilho ${track}`).toBeGreaterThan(lightness(track))
      expect(contrastRatio(thumb, track)).toBeGreaterThanOrEqual(1.05)
    })
  }
})
