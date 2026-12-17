import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { Button } from './Button'

describe('Button', () => {
  it('defaults: secondary, md, type=button', () => {
    render(<Button>Salvar</Button>)
    const btn = screen.getByRole('button', { name: 'Salvar' })
    expect(btn).toHaveAttribute('data-variant', 'secondary')
    expect(btn).toHaveAttribute('data-size', 'md')
    expect(btn).toHaveAttribute('type', 'button')
    expect(btn).not.toHaveAttribute('aria-busy')
    expect(btn).toHaveClass('pw-btn', 'pw-btn-md', 'pw-btn-secondary', 'pw-btn-intrinsic')
  })

  it('reflete variant e size em data-*', () => {
    render(
      <Button variant="destructive" size="sm">
        Apagar
      </Button>,
    )
    const btn = screen.getByRole('button', { name: 'Apagar' })
    expect(btn).toHaveAttribute('data-variant', 'destructive')
    expect(btn).toHaveAttribute('data-size', 'sm')
    expect(btn).toHaveClass('pw-btn', 'pw-btn-sm', 'pw-btn-destructive')
  })

  it('respeita type explícito', () => {
    render(<Button type="submit">Enviar</Button>)
    expect(screen.getByRole('button', { name: 'Enviar' })).toHaveAttribute('type', 'submit')
  })

  it('loading ⇒ disabled + aria-busy + spinner', () => {
    const { container } = render(<Button loading>Carregando</Button>)
    const btn = screen.getByRole('button', { name: 'Carregando' })
    expect(btn).toBeDisabled()
    expect(btn).toHaveAttribute('aria-busy', 'true')
    expect(container.querySelector('.animate-spin')).not.toBeNull()
  })

  it('className do caller vai por último', () => {
    render(<Button className="caller-class">X</Button>)
    const classes = screen.getByRole('button', { name: 'X' }).className.split(' ')
    expect(classes[classes.length - 1]).toBe('caller-class')
  })

  it('encaminha ref para o <button>', () => {
    const ref = createRef<HTMLButtonElement>()
    render(<Button ref={ref}>R</Button>)
    expect(ref.current).toBe(screen.getByRole('button', { name: 'R' }))
  })
})
