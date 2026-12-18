import { describe, expect, it } from 'vitest'
import { contrastRatio } from '@/lib/contrast'
import { PRESETS, getPreset } from '@/lib/themes'

// O "você." do hero (texto ≥40px) pinta flag-attention direto sobre o fundo da
// Home. Texto grande pede ≥3:1 (WCAG 1.4.3); o ideal, e o que vale hoje, é ≥4.5.
// Mede contra bg e surface (o pior dos dois), sem mexer na cor do tema.
const LARGE_TEXT = 3
const AA = 4.5

function heroHighlightContrast(id: string): number {
  const t = getPreset(id).tokens
  return Math.min(
    contrastRatio(t['flag-attention'], t.bg),
    contrastRatio(t['flag-attention'], t.surface),
  )
}

describe('hero: "você." em flag-attention sobre o fundo da Home', () => {
  it('Claro: passa texto grande e o ideal AA (medido 5.77:1 sobre bg)', () => {
    const ratio = heroHighlightContrast('paper')
    expect(ratio).toBeGreaterThanOrEqual(LARGE_TEXT)
    expect(ratio).toBeGreaterThanOrEqual(AA)
  })

  it.each(PRESETS.map((p) => [p.label, p.id]))('%s: ≥4.5:1', (_label, id) => {
    expect(heroHighlightContrast(id)).toBeGreaterThanOrEqual(AA)
  })
})
