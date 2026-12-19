import { describe, expect, it } from 'vitest'
import { contrastRatio } from '@/lib/contrast'
import { PRESETS, getPreset, type ThemePreset } from '@/lib/themes'

// O "você." do hero (texto ≥40px) fica sobre o fundo da Home. Nos escuros ele é
// flag-attention; no Claro é a cor de texto, com a atenção num sublinhado fino
// (o amarelo escuro do Claro ficava oliva em 52px). Texto grande pede ≥3:1
// (WCAG 1.4.3); o que vale aqui é ≥4.5. Mede contra bg e surface (o pior dos dois).
// O sublinhado e o ponto do card "Sua vez" não são texto: ≥3:1 (WCAG 1.4.11).
const AA = 4.5
const NON_TEXT = 3

const THEMES = PRESETS.map((p) => [p.label, p.id] as const)

// Espelha HomeHero (YOU_HIGHLIGHT): o variant in-data-[scheme=light] troca a cor.
function heroYouColor(preset: ThemePreset): string {
  return preset.scheme === 'light' ? preset.tokens.text : preset.tokens['flag-attention']
}

function onHomeBackground(id: string, color: (p: ThemePreset) => string): number {
  const preset = getPreset(id)
  const fg = color(preset)
  return Math.min(contrastRatio(fg, preset.tokens.bg), contrastRatio(fg, preset.tokens.surface))
}

describe('hero: "você." sobre o fundo da Home', () => {
  it('só o Claro é light: é o único que troca flag-attention pela cor de texto', () => {
    expect(PRESETS.filter((p) => p.scheme === 'light').map((p) => p.id)).toEqual(['paper'])
    expect(heroYouColor(getPreset('paper'))).toBe(getPreset('paper').tokens.text)
  })

  // Medido: Vácuo 13.24 · Sinal 12.64 · Gelo 12.45 · Papaia 12.76 · Claro 16.33.
  it.each(THEMES)('%s: texto ≥4.5:1', (_label, id) => {
    expect(onHomeBackground(id, heroYouColor)).toBeGreaterThanOrEqual(AA)
  })

  // Medido: 3.28:1 sobre bg (o sublinhado é marca: flag-attention-fill).
  it('Claro: sublinhado em flag-attention-fill ≥3:1', () => {
    expect(
      onHomeBackground('paper', (p) => p.tokens['flag-attention-fill']),
    ).toBeGreaterThanOrEqual(NON_TEXT)
  })
})

// O card usa material-elevated (surface-2 nos escuros, surface no Claro): mede
// contra os dois. A atenção fica só no ponto (marca, flag-attention-fill) e o
// rótulo "Sua vez" vai na cor de texto.
describe('card "Sua vez" sobre material-elevated', () => {
  // Medido no pior dos dois: escuros ≥11, Claro 3.08 (surface-2).
  it.each(THEMES)('%s: ponto em flag-attention-fill ≥3:1', (_label, id) => {
    const t = getPreset(id).tokens
    for (const surface of [t.surface, t['surface-2']]) {
      expect(contrastRatio(t['flag-attention-fill'], surface)).toBeGreaterThanOrEqual(NON_TEXT)
    }
  })

  it.each(THEMES)('%s: rótulo na cor de texto ≥4.5:1', (_label, id) => {
    const t = getPreset(id).tokens
    for (const surface of [t.surface, t['surface-2']]) {
      expect(contrastRatio(t.text, surface)).toBeGreaterThanOrEqual(AA)
    }
  })
})
