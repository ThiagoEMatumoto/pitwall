import { act, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc', () => ({
  prefsApi: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
}))

const { notePistaFocusOrigin, usePistaStore } = await import('./pista-store')
const { usePistaTransient } = await import('./usePistaTransient')

function Harness({ context }: { context: 'projects' | 'other' }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const expanded = usePistaStore((s) => s.expanded[context])
  usePistaTransient(context === 'projects' && expanded, context, rootRef)
  return (
    <>
      <textarea aria-label="composer" />
      <button type="button">fora</button>
      <div role="menu">
        <button type="button">item do menu</button>
      </div>
      <div ref={rootRef} data-pista-dock={context}>
        <button type="button" data-pista-card-main aria-label="card">
          card
        </button>
      </div>
    </>
  )
}

const el = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const byText = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === text)!
const expanded = (context: 'projects' | 'other') => usePistaStore.getState().expanded[context]

beforeEach(() => {
  usePistaStore.setState({
    expanded: { projects: true, other: true },
    loaded: true,
    touched: [],
    focusNonce: 0,
  })
  notePistaFocusOrigin(null)
})

describe('Pista transitório em Projetos', () => {
  it('Esc no dock recolhe e devolve o foco para onde estava', () => {
    render(<Harness context="projects" />)
    el('composer').focus()
    el('card').focus()
    fireEvent.keyDown(el('card'), { key: 'Escape' })
    expect(expanded('projects')).toBe(false)
    expect(document.activeElement).toBe(el('composer'))
  })

  // Caminho real do Ctrl+J: o foco sai do composer direto para o 1º card enquanto o
  // dock abre; o hook só liga depois, e mesmo assim sabe para onde devolver.
  it('Ctrl+J a partir do composer: Esc devolve o foco ao composer', () => {
    usePistaStore.setState({ expanded: { projects: false, other: true } })
    render(<Harness context="projects" />)
    el('composer').focus()
    act(() => {
      usePistaStore.setState({ expanded: { projects: true, other: true } })
      el('card').focus()
    })
    fireEvent.keyDown(el('card'), { key: 'Escape' })
    expect(expanded('projects')).toBe(false)
    expect(document.activeElement).toBe(el('composer'))
  })

  it('Esc fora do dock (no terminal/composer) não recolhe', () => {
    render(<Harness context="projects" />)
    el('composer').focus()
    fireEvent.keyDown(el('composer'), { key: 'Escape' })
    expect(expanded('projects')).toBe(true)
  })

  it('clicar fora recolhe; clicar num overlay (menu) não', () => {
    render(<Harness context="projects" />)
    fireEvent.pointerDown(byText('item do menu'))
    expect(expanded('projects')).toBe(true)
    fireEvent.pointerDown(byText('fora'))
    expect(expanded('projects')).toBe(false)
  })

  // Escolher um card recolhe no onOpen do card (PistaDock.test.tsx), não aqui.
  it('Esc sem origem conhecida só tira o foco do dock', () => {
    render(<Harness context="projects" />)
    el('card').focus()
    fireEvent.keyDown(el('card'), { key: 'Escape' })
    expect(expanded('projects')).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it('fora de Projetos o Pista expandido fica (é o repouso da Home)', () => {
    render(<Harness context="other" />)
    el('card').focus()
    fireEvent.keyDown(el('card'), { key: 'Escape' })
    fireEvent.pointerDown(byText('fora'))
    expect(expanded('other')).toBe(true)
  })
})
