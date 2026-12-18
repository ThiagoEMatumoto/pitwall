import { useRef, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Popover } from '@/components/ui/primitives'
import type { FeatureWithActivity } from './feature-activity'

const { FeaturePicker } = await import('./FeaturePicker')

// O veredito do focusout do Popover sai num microtask, depois do commit.
const flush = () => act(async () => {})

const features = [
  {
    id: 'f1',
    projectId: 'p1',
    slug: 'f1',
    title: 'Frente 1',
    status: 'in-progress',
    objective: null,
    docPath: '/tmp/f1.md',
    synthMode: 'auto',
    model: null,
    repos: [],
    origin: 'manual',
    objectiveLinkCount: 0,
    isAppDev: false,
    pinned: false,
    focusRank: null,
    createdAt: 0,
    updatedAt: 0,
    completedAt: null,
    archivedAt: null,
  } as unknown as FeatureWithActivity,
]

function PickerInPopover({ onPick }: { onPick: (id: string | null) => void }) {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(true)
  const [picking, setPicking] = useState(false)
  return (
    <>
      <button ref={anchorRef}>anchor</button>
      <button>fora</button>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} aria-label="Vincular">
        <div className="relative">
          <button onClick={() => setPicking(true)}>escolher frente</button>
          {picking && (
            <FeaturePicker
              features={features}
              value={null}
              onPick={onPick}
              onClose={() => setPicking(false)}
            />
          )}
        </div>
      </Popover>
    </>
  )
}

async function openPicker(onPick = vi.fn()) {
  render(<PickerInPopover onPick={onPick} />)
  fireEvent.click(screen.getByRole('button', { name: 'escolher frente' }))
  await flush()
  return onPick
}

describe('FeaturePicker dentro de um Popover', () => {
  it('a busca em autoFocus recebe o foco e o Popover pai continua aberto', async () => {
    await openPicker()
    expect(screen.getByRole('textbox', { name: 'Buscar frente' })).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Vincular' })).toBeInTheDocument()
  })

  it('clicar numa opção escolhe a frente sem fechar o Popover pai', async () => {
    const onPick = await openPicker()
    const option = screen.getByRole('option', { name: /Frente 1/ })
    fireEvent.mouseDown(option)
    fireEvent.click(option)
    await flush()
    expect(onPick).toHaveBeenCalledWith('f1')
    expect(screen.getByRole('dialog', { name: 'Vincular' })).toBeInTheDocument()
  })

  it('mousedown fora dos dois ainda fecha o Popover', async () => {
    await openPicker()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'fora' }))
    await flush()
    expect(screen.queryByRole('dialog', { name: 'Vincular' })).not.toBeInTheDocument()
  })
})
