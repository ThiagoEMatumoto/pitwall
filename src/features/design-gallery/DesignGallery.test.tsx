import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc', () => {
  const api = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) })
  return new Proxy({}, { get: () => api })
})

// Espiões que repassam para o real: o tema muda de verdade e a tabela ao vivo
// reage. loadAndApplyTheme simula a pref salva = null (tema default).
vi.mock('@/app/useTheme', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/useTheme')>()
  return {
    ...actual,
    applyThemePref: vi.fn(actual.applyThemePref),
    loadAndApplyTheme: vi.fn(async () => actual.applyThemePref(null)),
  }
})

import { applyThemePref, getCurrentThemeTokens, loadAndApplyTheme } from '@/app/useTheme'
import { DEFAULT_PRESET_ID, getPreset } from '@/lib/themes'
import DesignGallery from './DesignGallery'

const SECTIONS = [
  'typography',
  'colors',
  'spacing',
  'radius',
  'elevation',
  'materials',
  'motion',
  'primitives',
  'legacy',
]

// Host mínimo: como a palette, desmonta a galeria no onClose.
function Host() {
  const [open, setOpen] = useState(true)
  return open ? <DesignGallery onClose={() => setOpen(false)} /> : null
}

beforeEach(() => {
  // jsdom não implementa matchMedia (a seção motion lê prefers-reduced-motion).
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  )
  // No beforeEach: o unmount do teste anterior (cleanup do RTL) também restaura o tema.
  vi.mocked(applyThemePref).mockClear()
  vi.mocked(loadAndApplyTheme).mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DesignGallery', () => {
  it('renders all 9 sections inside a modal overlay', () => {
    render(<Host />)
    for (const id of SECTIONS) {
      expect(screen.getByTestId(`gallery-${id}`)).toBeInTheDocument()
    }
    const overlay = screen.getByRole('dialog', { name: 'Design system' })
    expect(overlay).toHaveAttribute('data-modal-overlay')
    expect(overlay.className).toContain('z-[1000]')
  })

  it('shows the hero sample: 2nd line in text-hero-dim with one word in flag-attention', () => {
    render(<Host />)
    const hero = screen.getByTestId('type-hero')
    expect(hero.querySelector('p.text-hero')).not.toBeNull()
    const word = hero.querySelector('.text-flag-attention')
    expect(word).toHaveTextContent('sua')
    expect(word?.closest('.text-text-hero-dim')).not.toBeNull()
    expect(screen.getByTestId('contrast-flag-attention-bg')).toBeInTheDocument()
  })

  it('previews a theme with applyThemePref and updates the live contrast table', () => {
    render(<Host />)
    const cell = screen.getByTestId('contrast-accent-bg')
    const before = cell.textContent

    fireEvent.click(screen.getByRole('button', { name: 'Papaia' }))

    expect(applyThemePref).toHaveBeenCalledWith({ presetId: 'ember' })
    expect(screen.getByRole('button', { name: 'Papaia' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('contrast-accent-bg').textContent).not.toBe(before)
  })

  it('closing with the X restores the saved theme via loadAndApplyTheme', async () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Gelo' }))
    expect(getCurrentThemeTokens()).toEqual(getPreset('ocean').tokens)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Fechar galeria' }))
    })

    expect(loadAndApplyTheme).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('gallery-typography')).not.toBeInTheDocument()
    expect(getCurrentThemeTokens()).toEqual(getPreset(DEFAULT_PRESET_ID).tokens)
  })

  it('Esc closes the gallery; with no preview there is nothing to restore', () => {
    render(<Host />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Design system' })).not.toBeInTheDocument()
    expect(loadAndApplyTheme).not.toHaveBeenCalled()
  })

  it('Esc with the example Sheet open closes only the Sheet; the next Esc closes the gallery', () => {
    render(<Host />)
    const opener = screen.getByRole('button', { name: 'Abrir sheet' })
    opener.focus()
    fireEvent.click(opener)
    const sheet = screen.getByRole('dialog', { name: 'Excluir worktree?' })
    expect(sheet.contains(document.activeElement)).toBe(true)

    // Esc real: parte do foco (dentro do Sheet), não da window.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Excluir worktree?' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Design system' })).toBeInTheDocument()
    expect(opener).toHaveFocus()

    fireEvent.keyDown(opener, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Design system' })).not.toBeInTheDocument()
  })

  it('Esc with the example Popover open closes only the Popover', () => {
    render(<Host />)
    const anchor = screen.getByRole('button', { name: 'Abrir popover' })
    fireEvent.click(anchor)
    const popover = screen.getByRole('dialog', { name: 'Exemplo de popover' })
    expect(popover.contains(document.activeElement)).toBe(true)

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Exemplo de popover' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Design system' })).toBeInTheDocument()
    expect(anchor).toHaveFocus()
  })

  it('restores focus to whatever had it before opening', () => {
    function Opener() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button onClick={() => setOpen(true)}>Abrir galeria</button>
          {open && <DesignGallery onClose={() => setOpen(false)} />}
        </>
      )
    }
    render(<Opener />)
    const opener = screen.getByRole('button', { name: 'Abrir galeria' })
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('dialog', { name: 'Design system' })).toHaveFocus()

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: 'Design system' })).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })
})
