import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRESETS, type ThemeTokenKey } from '@/lib/themes'

// Contraste AA (4.5:1, texto normal) de todos os tokens de texto nos 4 temas.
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
]
const SOLID_BACKGROUNDS: ThemeTokenKey[] = ['bg', 'surface', 'surface-2']

type Rgb = [number, number, number]

function rgb(hex: string): Rgb {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function mix(a: Rgb, b: Rgb, weightA: number): Rgb {
  return a.map((v, i) => v * weightA + b[i] * (1 - weightA)) as Rgb
}

function floatingOpacity(): number {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
  const m = /--material-floating:\s*color-mix\(in srgb, var\(--color-surface-2\) (\d+)%/.exec(css)
  if (!m) throw new Error('--material-floating not found in tokens.css')
  return Number(m[1]) / 100
}

describe('text token contrast (WCAG AA)', () => {
  const opacity = floatingOpacity()

  for (const preset of PRESETS) {
    const t = preset.tokens

    it(`${preset.label}: text tokens on solid backgrounds`, () => {
      for (const fg of TEXT_TOKENS) {
        for (const bg of SOLID_BACKGROUNDS) {
          expect(contrast(rgb(t[fg]), rgb(t[bg])), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
      }
    })

    // Pior caso do vidro: atrás dele só há texto claro (o blur não escurece nada).
    it(`${preset.label}: text tokens on floating material, worst-case backdrop`, () => {
      const floating = mix(rgb(t['surface-2']), rgb(t.text), opacity)
      for (const fg of TEXT_TOKENS) {
        expect(contrast(rgb(t[fg]), floating), `${fg} on floating`).toBeGreaterThanOrEqual(AA)
      }
    })

    // Primário: texto --color-on-accent (= bg) sobre o gradiente accent → accent2.
    it(`${preset.label}: on-accent text over the primary fill`, () => {
      for (const fill of ['accent', 'accent2'] as const) {
        expect(contrast(rgb(t.bg), rgb(t[fill])), `bg on ${fill}`).toBeGreaterThanOrEqual(AA)
      }
    })
  }
})
