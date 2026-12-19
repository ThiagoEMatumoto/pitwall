import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MeasureBlocks } from './MeasureBlocks'

describe('MeasureBlocks', () => {
  it('brand (default) a 50% pinta os blocos no accent', () => {
    render(<MeasureBlocks percent={50} />)
    expect(screen.getByText('▮▮▮▮▮▯▯▯▯▯').style.color).toBe('var(--color-accent)')
  })

  it('quiet a 12%: preenchido no text-dim, vazio na hairline', () => {
    render(<MeasureBlocks percent={12} tone="quiet" />)
    expect(screen.getByText('▮').style.color).toBe('var(--color-text-dim)')
    expect(screen.getByText('▯▯▯▯▯▯▯▯▯').style.color).toBe('var(--color-hairline)')
  })

  it('quiet a 84% segue no text-dim', () => {
    render(<MeasureBlocks percent={84} tone="quiet" />)
    expect(screen.getByText('▮▮▮▮▮▮▮▮').style.color).toBe('var(--color-text-dim)')
    expect(screen.getByText('▯▯').style.color).toBe('var(--color-hairline)')
  })

  it('quiet a partir de 85% pinta os preenchidos no warning', () => {
    render(<MeasureBlocks percent={85} tone="quiet" />)
    expect(screen.getByText('▮▮▮▮▮▮▮▮▮').style.color).toBe('var(--color-warning)')
    expect(screen.getByText('▯').style.color).toBe('var(--color-hairline)')
  })
})
