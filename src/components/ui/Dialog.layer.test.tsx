import { useRef, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'
import { Popover, Sheet } from './primitives'

// O veredito do focusout do Popover sai num microtask, depois do commit.
const flush = () => act(async () => {})

// Popover de ações num Sheet; o item abre um Dialog do Sheet com busca em autoFocus.
// O Sheet só fecha pelo overlay ou pelo Esc; quem consulta a camada dele é o Popover,
// para decidir se o foco que saiu foi para dentro do Sheet ou para trás do overlay.
function SheetWithDialog({
  onSheetClose,
  onSave,
}: {
  onSheetClose: () => void
  onSave: () => void
}) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  return (
    <Sheet open onClose={onSheetClose} title="Frente">
      <button ref={anchorRef} onClick={() => setMenuOpen(true)}>
        mais
      </button>
      <Popover open={menuOpen} onOpenChange={setMenuOpen} anchorRef={anchorRef} aria-label="Ações">
        <button onClick={() => setDialogOpen(true)}>renomear</button>
      </Popover>
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title="Renomear">
        <input aria-label="novo nome" autoFocus />
        <button onClick={onSave}>salvar</button>
      </Dialog>
    </Sheet>
  )
}

describe('Dialog dentro de um Sheet', () => {
  it('o foco do Dialog fica nele, e clicar no Dialog não fecha o Sheet pai', async () => {
    const onSheetClose = vi.fn()
    const onSave = vi.fn()
    render(<SheetWithDialog onSheetClose={onSheetClose} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'mais' }))
    expect(screen.getByRole('button', { name: 'renomear' })).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'renomear' }))
    await flush()

    // Foco indo para o Dialog conta como dentro do Sheet: o Popover fecha sem
    // devolver o foco ao gatilho dele.
    expect(screen.getByRole('textbox', { name: 'novo nome' })).toHaveFocus()
    expect(screen.queryByRole('dialog', { name: 'Ações' })).not.toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'salvar' })
    fireEvent.mouseDown(save)
    fireEvent.click(save)
    await flush()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSheetClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Frente' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'novo nome' })).toBeInTheDocument()
  })
})
