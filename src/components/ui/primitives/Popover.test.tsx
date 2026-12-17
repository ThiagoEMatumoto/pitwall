import { useRef } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { Popover } from './Popover'

function Harness({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button ref={anchorRef}>anchor</button>
      <div data-testid="outside">fora</div>
      <Popover open={open} onOpenChange={onOpenChange} anchorRef={anchorRef} aria-label="Opções">
        <button>dentro</button>
      </Popover>
    </>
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
})
