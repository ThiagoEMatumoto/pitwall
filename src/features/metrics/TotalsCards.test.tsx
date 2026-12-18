import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { computeTotals, type TotalsRow } from '@main/services/metrics-totals'
import { TotalsCards } from './TotalsCards'

function makeRow(overrides: Partial<TotalsRow> = {}): TotalsRow {
  return {
    turns: 0,
    subagent_turns: 0,
    agent_calls: 0,
    skill_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0,
    agent_rounds: 0,
    parallel_rounds: 0,
    inline_explore_calls: 0,
    ...overrides,
  }
}

function cacheHitValue(): HTMLElement {
  const card = screen.getByText('Cache hit').closest('[data-testid="totals-card"]') as HTMLElement
  return card.querySelector('[data-testid="totals-value"]') as HTMLElement
}

describe('TotalsCards', () => {
  it('cache hit 0.0% sem amostra (n=0) fica em text-dim, não em danger', () => {
    render(<TotalsCards totals={computeTotals([makeRow({ turns: 2 })])} />)
    const value = cacheHitValue()
    expect(value.textContent).toBe('0.0%')
    expect(value.style.color).toContain('--color-text-dim')
    expect(value.style.color).not.toContain('--color-danger')
  })

  it('cache hit 0.0% com amostra fica na cor de texto', () => {
    render(<TotalsCards totals={computeTotals([makeRow({ turns: 2, input_tokens: 500 })])} />)
    const value = cacheHitValue()
    expect(value.textContent).toBe('0.0%')
    expect(value.style.color).toBe('var(--color-text)')
  })

  it('números dos cards são estáticos: sem numeric-tabular nem font-mono', () => {
    render(<TotalsCards totals={computeTotals([makeRow({ turns: 2 })])} />)
    for (const value of screen.getAllByTestId('totals-value')) {
      expect(value.className).not.toContain('numeric-tabular')
      expect(value.className).not.toContain('font-mono')
    }
  })
})
