import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, mixHex } from '@/lib/contrast'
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
          expect(contrastRatio(t[fg], t[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA)
        }
      }
    })

    // Pior caso do vidro: atrás dele só há texto claro (o blur não escurece nada).
    it(`${preset.label}: text tokens on floating material, worst-case backdrop`, () => {
      const floating = mixHex(t['surface-2'], t.text, opacity)
      for (const fg of TEXT_TOKENS) {
        expect(contrastRatio(t[fg], floating), `${fg} on floating`).toBeGreaterThanOrEqual(AA)
      }
    })

    // Primário: texto --color-on-accent (= bg) sobre o gradiente accent → accent2.
    it(`${preset.label}: on-accent text over the primary fill`, () => {
      for (const fill of ['accent', 'accent2'] as const) {
        expect(contrastRatio(t.bg, t[fill]), `bg on ${fill}`).toBeGreaterThanOrEqual(AA)
      }
    })
  }
})
