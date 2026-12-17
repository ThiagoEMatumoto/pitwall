import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { Button } from './Button'

describe('Button (legado, adaptador)', () => {
  it('default é primary, md', () => {
    render(<Button>Salvar</Button>)
    const btn = screen.getByRole('button', { name: 'Salvar' })
    expect(btn).toHaveAttribute('data-variant', 'primary')
    expect(btn).toHaveAttribute('data-size', 'md')
  })

  it('ghost legado vira secondary (tinha borda)', () => {
    render(<Button variant="ghost">Cancelar</Button>)
    expect(screen.getByRole('button', { name: 'Cancelar' })).toHaveAttribute(
      'data-variant',
      'secondary',
    )
  })

  it('danger vira destructive', () => {
    render(<Button variant="danger">Apagar</Button>)
    expect(screen.getByRole('button', { name: 'Apagar' })).toHaveAttribute(
      'data-variant',
      'destructive',
    )
  })

  it('sem type continua submit (default HTML histórico)', () => {
    render(<Button>Enviar</Button>)
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).type).toBe(
      'submit',
    )
  })

  it('type explícito vence', () => {
    render(<Button type="button">Fechar</Button>)
    expect((screen.getByRole('button', { name: 'Fechar' }) as HTMLButtonElement).type).toBe(
      'button',
    )
  })

  it('loading desabilita e marca aria-busy', () => {
    render(<Button loading>Indo</Button>)
    const btn = screen.getByRole('button', { name: 'Indo' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('aria-busy', 'true')
  })

  it('mantém style e className do caller', () => {
    render(
      <Button className="caller" style={{ width: 120 }}>
        X
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'X' })
    expect(btn.className.split(' ').at(-1)).toBe('caller')
    expect(btn.style.width).toBe('120px')
  })
})
