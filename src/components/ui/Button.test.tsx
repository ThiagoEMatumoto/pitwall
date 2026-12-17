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

  it('ghost legado vira secondary (tinha borda) com o texto dim de antes', () => {
    render(<Button variant="ghost">Cancelar</Button>)
    const btn = screen.getByRole('button', { name: 'Cancelar' })
    expect(btn).toHaveAttribute('data-variant', 'secondary')
    expect(btn).toHaveClass('text-text-dim', 'enabled:hover:text-text')
  })

  it('reaplica as métricas legadas (30px) como utilitários', () => {
    render(<Button>Métricas</Button>)
    const btn = screen.getByRole('button', { name: 'Métricas' })
    expect(btn).toHaveClass('gap-1.5', 'px-4', 'py-1.5', 'text-sm')
    expect(btn).not.toHaveClass('text-text-dim')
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

  it('spinner do loading mantém o tamanho legado (h-3 w-3)', () => {
    render(<Button loading>Girando</Button>)
    const spinner = screen.getByRole('button', { name: 'Girando' }).querySelector('.animate-spin')
    expect(spinner).toHaveClass('h-3', 'w-3')
    expect(spinner).not.toHaveClass('size-g3')
  })

  it('não leva pw-btn-intrinsic (legado encolhia e herdava white-space)', () => {
    render(<Button>Encolhe</Button>)
    const btn = screen.getByRole('button', { name: 'Encolhe' })
    expect(btn).toHaveClass('pw-btn', 'pw-btn-md', 'pw-btn-primary')
    expect(btn).not.toHaveClass('pw-btn-intrinsic')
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
