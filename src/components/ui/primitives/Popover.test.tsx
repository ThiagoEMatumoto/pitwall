import { useRef, useState, type ReactNode } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { Popover } from './Popover'
import { Sheet } from './Sheet'

function Harness({
  open,
  onOpenChange,
  children = <button>dentro</button>,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  children?: ReactNode
}) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={anchorRef}>anchor</button>
      <div data-testid="outside">fora</div>
      <Popover open={open} onOpenChange={onOpenChange} anchorRef={anchorRef} aria-label="Opções">
        {children}
      </Popover>
    </>
  )
}

function PopoverInSheet({ onSheetClose }: { onSheetClose: () => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <Sheet open onClose={onSheetClose}>
      <button ref={anchorRef} onClick={() => setOpen(true)}>
        anchor
      </button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} aria-label="Opções">
        <button>dentro</button>
      </Popover>
    </Sheet>
  )
}

describe('Popover', () => {
  it('fechado não renderiza', () => {
    render(<Harness open={false} onOpenChange={vi.fn()} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('aberto: dialog não-modal, portal no body, fixed z-[1010], posicionado', () => {
    render(<Harness open onOpenChange={vi.fn()} />)
    const panel = screen.getByRole('dialog', { name: 'Opções' })
    expect(panel).not.toHaveAttribute('aria-modal')
    expect(panel.parentElement).toBe(document.body)
    expect(panel.className).toContain('fixed')
    expect(panel.className).toContain('z-[1010]')
    expect(panel.className).toContain('animate-popover-in')
    // jsdom: anchor em 0,0 com altura 0 → cabe abaixo → top definido.
    expect(panel.style.visibility).toBe('')
    expect(panel.style.top).not.toBe('')
    expect(panel.style.getPropertyValue('--popover-offset-y')).toBe('-4px')
  })

  it('mousedown fora → onOpenChange(false); no anchor e dentro não', () => {
    const onOpenChange = vi.fn()
    render(<Harness open onOpenChange={onOpenChange} />)
    fireEvent.mouseDown(screen.getByRole('button', { name: 'anchor' }))
    fireEvent.mouseDown(screen.getByRole('button', { name: 'dentro' }))
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.mouseDown(screen.getByTestId('outside'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('Esc fecha, consome o evento e devolve o foco ao anchor', () => {
    const onOpenChange = vi.fn()
    render(<Harness open onOpenChange={onOpenChange} />)
    const inside = screen.getByRole('button', { name: 'dentro' })
    inside.focus()
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    inside.dispatchEvent(esc)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(esc.defaultPrevented).toBe(true)
    expect(screen.getByRole('button', { name: 'anchor' })).toHaveFocus()
  })

  it('foco saindo por Tab para fora do painel e do anchor fecha', () => {
    const onOpenChange = vi.fn()
    render(
      <>
        <Harness open onOpenChange={onOpenChange} />
        <button>depois</button>
      </>,
    )
    fireEvent.focusOut(screen.getByRole('button', { name: 'dentro' }), {
      relatedTarget: screen.getByRole('button', { name: 'depois' }),
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('foco indo para o anchor ou para dentro do painel não fecha', () => {
    const onOpenChange = vi.fn()
    render(
      <Harness open onOpenChange={onOpenChange}>
        <button>um</button>
        <button>dois</button>
      </Harness>,
    )
    const um = screen.getByRole('button', { name: 'um' })
    fireEvent.focusOut(um, { relatedTarget: screen.getByRole('button', { name: 'dois' }) })
    fireEvent.focusOut(um, { relatedTarget: screen.getByRole('button', { name: 'anchor' }) })
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('focusout sem relatedTarget (troca de janela) não fecha', () => {
    const onOpenChange = vi.fn()
    render(<Harness open onOpenChange={onOpenChange} />)
    fireEvent.focusOut(screen.getByRole('button', { name: 'dentro' }), { relatedTarget: null })
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('ao abrir, o foco vai para o primeiro focável do painel', () => {
    render(<Harness open onOpenChange={vi.fn()} />)
    const panel = screen.getByRole('dialog', { name: 'Opções' })
    expect(screen.getByRole('button', { name: 'dentro' })).toHaveFocus()
    expect(panel.contains(document.activeElement)).toBe(true)
  })

  it('sem focáveis, o foco vai para o próprio painel', () => {
    render(
      <Harness open onOpenChange={vi.fn()}>
        só texto
      </Harness>,
    )
    expect(screen.getByRole('dialog', { name: 'Opções' })).toHaveFocus()
  })

  it('dentro de um Sheet, Esc fecha só o Popover; o Esc seguinte fecha o Sheet', () => {
    const onSheetClose = vi.fn()
    render(<PopoverInSheet onSheetClose={onSheetClose} />)
    const anchor = screen.getByRole('button', { name: 'anchor' })
    fireEvent.click(anchor)
    const inside = screen.getByRole('button', { name: 'dentro' })
    expect(inside).toHaveFocus()

    fireEvent.keyDown(inside, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(onSheetClose).not.toHaveBeenCalled()
    expect(anchor).toHaveFocus()

    fireEvent.keyDown(anchor, { key: 'Escape' })
    expect(onSheetClose).toHaveBeenCalledTimes(1)
  })
})
