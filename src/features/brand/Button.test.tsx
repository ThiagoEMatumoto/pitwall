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

  it('size sm passa direto, com as métricas legadas', () => {
    render(<Button size="sm">Pequeno</Button>)
    const btn = screen.getByRole('button', { name: 'Pequeno' })
    expect(btn).toHaveAttribute('data-size', 'sm')
    expect(btn).toHaveClass('gap-1.5', 'px-3', 'py-1', 'text-xs')
  })

  it('md reaplica as métricas legadas', () => {
    render(<Button>Médio</Button>)
    expect(screen.getByRole('button', { name: 'Médio' })).toHaveClass(
      'gap-2',
      'px-4',
      'py-2',
      'text-sm',
    )
  })

  it('só o primary fica medium; as outras variantes voltam a font-normal', () => {
    render(
      <>
        <Button variant="secondary">Secundário</Button>
        <Button variant="primary">Primário</Button>
      </>,
    )
    expect(screen.getByRole('button', { name: 'Secundário' })).toHaveClass('font-normal')
    expect(screen.getByRole('button', { name: 'Primário' })).not.toHaveClass('font-normal')
  })

  it('className do caller vem por último', () => {
    render(<Button className="caller">Último</Button>)
    expect(screen.getByRole('button', { name: 'Último' }).className.split(' ').at(-1)).toBe(
      'caller',
    )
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
