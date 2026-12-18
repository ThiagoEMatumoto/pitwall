import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { IconButton } from './IconButton'

describe('IconButton', () => {
  it('label vira aria-label e title; default ghost md, type=button', () => {
    render(<IconButton label="Fechar" icon={<svg />} />)
    const btn = screen.getByRole('button', { name: 'Fechar' })
    expect(btn).toHaveAttribute('aria-label', 'Fechar')
    expect(btn).toHaveAttribute('title', 'Fechar')
    expect(btn).toHaveAttribute('type', 'button')
    expect(btn).toHaveAttribute('data-variant', 'ghost')
    expect(btn).toHaveAttribute('data-size', 'md')
    expect(btn).toHaveClass(
      'pw-btn',
      'pw-icon-btn',
      'pw-icon-btn-md',
      'pw-btn-ghost',
      'pw-btn-intrinsic',
    )
  })

  it('sm e secondary reusam as classes do Button', () => {
    render(<IconButton label="Mais" icon={<svg />} size="sm" variant="secondary" />)
    expect(screen.getByRole('button', { name: 'Mais' })).toHaveClass(
      'pw-icon-btn-sm',
      'pw-btn-secondary',
    )
  })

  it('primary reusa o preenchimento do Button primário', () => {
    render(<IconButton label="Enviar" icon={<svg />} variant="primary" />)
    const btn = screen.getByRole('button', { name: 'Enviar' })
    expect(btn).toHaveAttribute('data-variant', 'primary')
    expect(btn).toHaveClass('pw-icon-btn', 'pw-btn-primary')
    expect(btn).not.toHaveClass('pw-btn-ghost')
  })

  it('className do caller vai por último e a ref chega ao <button>', () => {
    const ref = createRef<HTMLButtonElement>()
    render(<IconButton ref={ref} label="X" icon={<svg />} className="caller" />)
    const btn = screen.getByRole('button', { name: 'X' })
    expect(btn.className.split(' ').at(-1)).toBe('caller')
    expect(ref.current).toBe(btn)
  })
})
