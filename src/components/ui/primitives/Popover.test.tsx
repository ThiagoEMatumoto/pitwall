import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { Menu } from '../Menu'
import { useLayerPortal } from './layer'
import { Popover } from './Popover'
import { Sheet } from './Sheet'

// O veredito do focusout sai num microtask (depois do commit que roubou o foco).
const flush = () => act(async () => {})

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

function PopoverWithMenu() {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
      <button ref={anchorRef}>anchor</button>
      <button>fora</button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} aria-label="Opções">
        <Menu
          portal
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          items={[{ label: 'Renomear', onClick: vi.fn() }]}
        >
          <button onClick={() => setMenuOpen(true)}>mais</button>
        </Menu>
      </Popover>
    </>
  )
}

// Portal filho registrado na camada com busca em autoFocus (padrão do FeaturePicker).
function SearchPortal() {
  const ref = useRef<HTMLDivElement>(null)
  useLayerPortal(ref)
  return createPortal(
    <div ref={ref}>
      <input aria-label="busca" autoFocus />
    </div>,
    document.body,
  )
}

function PopoverWithSearch() {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(true)
  const [search, setSearch] = useState(false)
  return (
    <>
      <button ref={anchorRef}>anchor</button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} aria-label="Opções">
        <button onClick={() => setSearch(true)}>filtrar</button>
        {search && <SearchPortal />}
      </Popover>
    </>
  )
}

function PopoverInSheetWithBackground() {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button>atrás</button>
      <Sheet open onClose={vi.fn()} footer={<button>salvar</button>}>
        <button ref={anchorRef} onClick={() => setOpen(true)}>
          anchor
        </button>
        <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} aria-label="Opções">
          <button>primeiro</button>
          <button>último</button>
        </Popover>
      </Sheet>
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
    // Vidro com hairline (tokens.css) e sombra 3: no Claro, branco sobre branco.
    expect(panel).toHaveClass('material-floating', 'shadow-elevation-3')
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

  it('foco saindo por Tab para fora do painel e do anchor fecha', async () => {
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
    await flush()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('foco indo para o anchor ou para dentro do painel não fecha', async () => {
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
    await flush()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('focusout sem relatedTarget (troca de janela) não fecha', async () => {
    const onOpenChange = vi.fn()
    render(<Harness open onOpenChange={onOpenChange} />)
    fireEvent.focusOut(screen.getByRole('button', { name: 'dentro' }), { relatedTarget: null })
    await flush()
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

describe('Popover com portais filhos', () => {
  it('Menu legado portalizado aberto de dentro: foco e mousedown nele não fecham; foco fora dos dois fecha', async () => {
    render(<PopoverWithMenu />)
    const popover = screen.getByRole('dialog', { name: 'Opções' })
    const more = screen.getByRole('button', { name: 'mais' })
    expect(more).toHaveFocus()

    fireEvent.click(more)
    const item = screen.getByRole('button', { name: 'Renomear' })
    expect(popover.contains(item)).toBe(false)

    fireEvent.mouseDown(item)
    act(() => item.focus())
    await flush()
    expect(screen.getByRole('dialog', { name: 'Opções' })).toBeInTheDocument()
    expect(item).toHaveFocus()

    const outside = screen.getByRole('button', { name: 'fora' })
    act(() => outside.focus())
    await flush()
    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Renomear' })).not.toBeInTheDocument()
    expect(outside).toHaveFocus()
  })

  it('portal filho com busca em autoFocus: o foco vai para a busca e o Popover continua aberto', async () => {
    render(<PopoverWithSearch />)
    fireEvent.click(screen.getByRole('button', { name: 'filtrar' }))
    await flush()
    expect(screen.getByRole('textbox', { name: 'busca' })).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Opções' })).toBeInTheDocument()
  })
})

describe('Popover dentro de Sheet', () => {
  function openPopover() {
    render(<PopoverInSheetWithBackground />)
    const anchor = screen.getByRole('button', { name: 'anchor' })
    fireEvent.click(anchor)
    expect(screen.getByRole('button', { name: 'primeiro' })).toHaveFocus()
    return anchor
  }

  it('Tab no último item fecha e devolve o foco ao trigger, dentro do Sheet', () => {
    const anchor = openPopover()
    const last = screen.getByRole('button', { name: 'último' })
    act(() => last.focus())
    const notPrevented = fireEvent.keyDown(last, { key: 'Tab' })
    expect(notPrevented).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(anchor).toHaveFocus()
    expect(screen.getByRole('dialog').contains(anchor)).toBe(true)
  })

  it('Shift+Tab no primeiro item volta ao trigger; o trap do Sheet não reprocessa o Tab', () => {
    const anchor = openPopover()
    fireEvent.keyDown(screen.getByRole('button', { name: 'primeiro' }), {
      key: 'Tab',
      shiftKey: true,
    })
    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(anchor).toHaveFocus()
  })

  it('Tab no meio do painel segue o fluxo normal', () => {
    openPopover()
    const notPrevented = fireEvent.keyDown(screen.getByRole('button', { name: 'primeiro' }), {
      key: 'Tab',
    })
    expect(notPrevented).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Opções' })).toBeInTheDocument()
  })

  it('foco indo para trás do overlay fecha e termina no trigger', async () => {
    const anchor = openPopover()
    act(() => screen.getByRole('button', { name: 'atrás' }).focus())
    await flush()
    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(anchor).toHaveFocus()
  })

  it('foco indo para outro controle do Sheet fecha sem mexer no foco', async () => {
    openPopover()
    const save = screen.getByRole('button', { name: 'salvar' })
    act(() => save.focus())
    await flush()
    expect(screen.queryByRole('dialog', { name: 'Opções' })).not.toBeInTheDocument()
    expect(save).toHaveFocus()
  })
})

describe('Popover sem Sheet', () => {
  it('foco indo para fora fecha e fica onde foi; Tab no último item não é interceptado', async () => {
    const onOpenChange = vi.fn()
    render(
      <>
        <Harness open onOpenChange={onOpenChange} />
        <button>depois</button>
      </>,
    )
    const inside = screen.getByRole('button', { name: 'dentro' })
    expect(fireEvent.keyDown(inside, { key: 'Tab' })).toBe(true)
    expect(onOpenChange).not.toHaveBeenCalled()

    const after = screen.getByRole('button', { name: 'depois' })
    act(() => after.focus())
    await flush()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(after).toHaveFocus()
  })
})
