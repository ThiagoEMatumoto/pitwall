import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DecisionCard } from './DecisionCard'

describe('DecisionCard', () => {
  it('pendente: material elevated na elevação 2, com a borda de "sua vez"', () => {
    render(
      <DecisionCard pending data-testid="card">
        decida
      </DecisionCard>,
    )
    const card = screen.getByTestId('card')
    expect(card).toHaveClass('material-elevated', 'shadow-elevation-2', 'rounded-panel')
    expect(card).toHaveAttribute('data-pending', 'true')
    expect(card.style.borderColor).toBe('var(--color-flag-attention-fill)')
  })

  it('decidido: volta à elevação 1 e à borda hairline do material', () => {
    render(
      <DecisionCard pending={false} data-testid="card" style={{ width: 10 }}>
        feito
      </DecisionCard>,
    )
    const card = screen.getByTestId('card')
    expect(card).toHaveClass('material-elevated', 'shadow-elevation-1')
    expect(card).not.toHaveAttribute('data-pending')
    expect(card.style.borderColor).toBe('')
    expect(card.style.width).toBe('10px')
  })
})
