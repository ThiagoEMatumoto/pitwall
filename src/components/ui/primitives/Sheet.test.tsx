import { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { Dialog } from '../Dialog'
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

  it('Esc dentro do painel chama onClose e consome o evento; Esc já consumido não fecha', () => {
    const onClose = vi.fn()
    render(
      <Sheet open onClose={onClose}>
        <button>dentro</button>
      </Sheet>,
    )
    const inside = screen.getByRole('button', { name: 'dentro' })
    const consumed = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    consumed.preventDefault()
    inside.dispatchEvent(consumed)
    expect(onClose).not.toHaveBeenCalled()

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    inside.dispatchEvent(esc)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(esc.defaultPrevented).toBe(true)
  })

  it('com um Dialog aberto por baixo, Esc dentro do Sheet fecha só o Sheet', () => {
    const onDialogClose = vi.fn()
    const onSheetClose = vi.fn()
    render(
      <>
        <Dialog open onClose={onDialogClose} title="Por baixo">
          conteúdo do dialog
        </Dialog>
        <Sheet open onClose={onSheetClose}>
          <button>no sheet</button>
        </Sheet>
      </>,
    )
    const inside = screen.getByRole('button', { name: 'no sheet' })
    expect(inside).toHaveFocus()
    fireEvent.keyDown(inside, { key: 'Escape' })
    expect(onSheetClose).toHaveBeenCalledTimes(1)
    expect(onDialogClose).not.toHaveBeenCalled()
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
    const field = screen.getByRole('textbox', { name: 'campo' })
    expect(field).toHaveFocus()
    fireEvent.keyDown(field, { key: 'Escape' })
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
