import { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { Sheet } from './Sheet'

describe('Sheet', () => {
  it('fechado não renderiza', () => {
    render(
      <Sheet open={false} onClose={vi.fn()}>
        conteúdo
      </Sheet>,
    )
    expect(screen.queryByText('conteúdo')).not.toBeInTheDocument()
    expect(document.body.querySelector('[data-modal-overlay]')).toBeNull()
  })

  it('aberto: portal no body, role=dialog modal com título e descrição ligados', () => {
    const { container } = render(
      <Sheet open onClose={vi.fn()} title="Título" description="Descrição">
        conteúdo
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleName('Título')
    expect(dialog).toHaveAccessibleDescription('Descrição')
    const overlay = document.body.querySelector('[data-modal-overlay]')!
    expect(overlay.parentElement).toBe(document.body)
    expect(container.contains(overlay)).toBe(false)
    expect(overlay.className).toContain('z-[1000]')
  })

  it('Esc chama onClose; Esc já consumido (defaultPrevented) não', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose}>
        conteúdo
      </Sheet>,
    )
    const consumed = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    consumed.preventDefault()
    window.dispatchEvent(consumed)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('mousedown no scrim fecha; dentro do painel não', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose}>
        conteúdo
      </Sheet>,
    )
    fireEvent.mouseDown(screen.getByText('conteúdo'))
    fireEvent.mouseDown(screen.getByRole('dialog'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(document.body.querySelector('[data-modal-overlay]')!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('foco entra no primeiro focável e volta ao opener ao fechar', () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button onClick={() => setOpen(true)}>abrir</button>
          <Sheet open={open} onClose={() => setOpen(false)} footer={<button>ok</button>}>
            <input aria-label="campo" />
          </Sheet>
        </>
      )
    }
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'abrir' })
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('textbox', { name: 'campo' })).toHaveFocus()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('sem focáveis, o foco vai para o painel', () => {
    render(
      <Sheet open onClose={vi.fn()}>
        só texto
      </Sheet>,
    )
    expect(screen.getByRole('dialog')).toHaveFocus()
  })

  it('Tab e Shift+Tab ficam presos no painel', () => {
    render(
      <Sheet open onClose={vi.fn()} footer={<button>último</button>}>
        <button>primeiro</button>
      </Sheet>,
    )
    const first = screen.getByRole('button', { name: 'primeiro' })
    const last = screen.getByRole('button', { name: 'último' })
    expect(first).toHaveFocus()
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(first).toHaveFocus()
  })
})
