import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { Button } from './Button'

describe('Button (brand, adaptador)', () => {
  it('default é secondary, md, type=button', () => {
    render(<Button>Ok</Button>)
    const btn = screen.getByRole('button', { name: 'Ok' })
    expect(btn).toHaveAttribute('data-variant', 'secondary')
    expect(btn).toHaveAttribute('data-size', 'md')
    expect((btn as HTMLButtonElement).type).toBe('button')
  })

  it('size sm passa direto', () => {
    render(<Button size="sm">Pequeno</Button>)
    expect(screen.getByRole('button', { name: 'Pequeno' })).toHaveAttribute('data-size', 'sm')
  })

  it('danger vira destructive; ghost e primary mantêm o nome', () => {
    render(
      <>
        <Button variant="danger">Encerrar</Button>
        <Button variant="ghost">Fantasma</Button>
        <Button variant="primary">Principal</Button>
      </>,
    )
    expect(screen.getByRole('button', { name: 'Encerrar' })).toHaveAttribute(
      'data-variant',
      'destructive',
    )
    expect(screen.getByRole('button', { name: 'Fantasma' })).toHaveAttribute(
      'data-variant',
      'ghost',
    )
    expect(screen.getByRole('button', { name: 'Principal' })).toHaveAttribute(
      'data-variant',
      'primary',
    )
  })

  it('type explícito vence o default', () => {
    render(<Button type="submit">Enviar</Button>)
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).type).toBe(
      'submit',
    )
  })
})
