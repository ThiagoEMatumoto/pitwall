import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, deltaE2000, mixHex } from '@/lib/contrast'
import { PRESETS, getPreset, type ThemeTokenKey } from '@/lib/themes'

// Contraste AA (4.5:1, texto normal) de todos os tokens de texto em todos os
// temas, escuros e Claro.
// A opacidade do material floating vem do próprio tokens.css, para que baixar o
// valor lá quebre este teste em vez de passar despercebido.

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

function floatingOpacity(): number {
  const m = /--material-floating:\s*color-mix\(in srgb, var\(--color-surface-2\) (\d+)%/.exec(TOKENS_CSS)
  if (!m) throw new Error('--material-floating not found in tokens.css')
  return Number(m[1]) / 100
}

function heroDimWeight(): number {
  const m =
    /--color-text-hero-dim:\s*color-mix\(in srgb, var\(--color-text-dim\) (\d+)%, var\(--color-bg\)\)/.exec(
      TOKENS_CSS,
    )
  if (!m) throw new Error('--color-text-hero-dim not found in tokens.css')
  return Number(m[1]) / 100
}

describe('text token contrast (WCAG AA)', () => {
  const opacity = floatingOpacity()

  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: text tokens on solid backgrounds`, () => {
      for (const fg of TEXT_TOKENS) {
        for (const bg of SOLID_BACKGROUNDS) {
          expect(contrastRatio(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
      }
    })

    // Pior caso do vidro: atrás dele só há texto na cor do tema (claro nos
    // escuros, escuro no Claro), que puxa o fundo para o lado do texto.
    it(`${preset.label}: text tokens on floating material, worst-case backdrop`, () => {
      const floating = mixHex(t['surface-2'], t.text, opacity)
      for (const fg of FLOATING_TEXT_TOKENS) {
        expect(contrastRatio(t[fg], floating), `${fg} on floating`).toBeGreaterThanOrEqual(AA)
      }
    })

    it(`${preset.label}: flag-error as a non-text mark on floating, worst-case backdrop`, () => {
      const floating = mixHex(t['surface-2'], t.text, opacity)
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
// warning âmbar. CIEDE2000 ≥ 20 = cores claramente distintas lado a lado.
const FLAG_TOKENS = ['flag-attention', 'flag-running', 'flag-error'] as const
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

    it(`${preset.label}: flag-attention is >= ${MIN_DE_ATTENTION_VS_WARNING} from warning`, () => {
      expect(deltaE2000(t['flag-attention'], t.warning)).toBeGreaterThanOrEqual(
        MIN_DE_ATTENTION_VS_WARNING,
      )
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
