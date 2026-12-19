import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ModeSegmented } from './ModeSegmented'

describe('ModeSegmented', () => {
  it('marca o modo atual e oferece o outro como destino', () => {
    render(<ModeSegmented mode="chat" onToggleMode={() => {}} />)
    const group = screen.getByRole('group', { name: 'Modo da sessão' })
    expect(group).toHaveAttribute('data-mode', 'chat')
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Mudar para Terminal' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getByTestId('mode-segmented-thumb').className).toContain('translate-x-0')
  })

  it('o thumb anda para o segmento do terminal', () => {
    render(<ModeSegmented mode="terminal" onToggleMode={() => {}} />)
    expect(screen.getByRole('button', { name: 'Terminal' })).toHaveAttribute('aria-pressed', 'true')
    const thumb = screen.getByTestId('mode-segmented-thumb')
    expect(thumb.className).toContain('translate-x-full')
    expect(thumb.className).toContain('ease-spring-snappy')
    expect(thumb.className).toContain('duration-(--duration-base)')
  })

  it('clicar no outro modo troca; clicar no atual não faz nada', () => {
    const onToggleMode = vi.fn()
    render(<ModeSegmented mode="terminal" onToggleMode={onToggleMode} />)
    fireEvent.click(screen.getByRole('button', { name: 'Terminal' }))
    expect(onToggleMode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Mudar para Chat' }))
    expect(onToggleMode).toHaveBeenCalledTimes(1)
  })

  it('o thumb é elevado (mais claro que o trilho) e o inativo tem hover e press distintos', () => {
    render(<ModeSegmented mode="chat" onToggleMode={() => {}} />)
    const thumb = screen.getByTestId('mode-segmented-thumb').className
    expect(thumb).toContain('material-elevated')
    expect(thumb).toContain('shadow-elevation-1')
    expect(thumb).not.toContain('bg-fill-active')
    const inactive = screen.getByRole('button', { name: 'Mudar para Terminal' }).className
    expect(inactive).toContain('hover:bg-fill-hover')
    expect(inactive).toContain('active:bg-fill-active')
  })

  it('o anel de foco usa a cor do texto, não o focus-ring laranja', () => {
    render(<ModeSegmented mode="chat" onToggleMode={() => {}} />)
    for (const name of ['Chat', 'Mudar para Terminal']) {
      const classes = screen.getByRole('button', { name }).className.split(/\s+/)
      expect(classes).toContain('outline-none')
      expect(classes).toContain('focus-visible:outline-2')
      expect(classes).toContain('focus-visible:outline-offset-2')
      expect(classes).toContain('focus-visible:outline-text')
      expect(classes).not.toContain('focus-ring')
    }
  })

  it('só ícones no header compacto, com o nome no aria-label', () => {
    render(<ModeSegmented mode="chat" onToggleMode={() => {}} iconOnly />)
    expect(screen.queryByText('Chat')).toBeNull()
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mudar para Terminal' })).toBeInTheDocument()
  })
})
