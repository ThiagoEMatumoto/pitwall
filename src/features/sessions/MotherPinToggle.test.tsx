import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MotherPinToggle } from './MotherPinToggle'

describe('MotherPinToggle', () => {
  it('usa o anel de foco padrão (2px com offset), não o contorno fino de 1px', () => {
    render(<MotherPinToggle pinned={false} onToggle={vi.fn()} />)
    const btn = screen.getByTestId('mother-pin-toggle')
    expect(btn).toHaveClass('focus-ring')
    expect(btn.className).not.toMatch(/outline-1\b/)
  })
})
