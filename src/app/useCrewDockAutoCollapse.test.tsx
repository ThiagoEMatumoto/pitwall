import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import {
  CREW_DOCK_COLLAPSE_BELOW,
  crossedBelow,
  useCrewDockAutoCollapse,
} from './useCrewDockAutoCollapse'

describe('crossedBelow', () => {
  it('só o cruzamento para baixo de 720px conta', () => {
    expect(CREW_DOCK_COLLAPSE_BELOW).toBe(720)
    expect(crossedBelow(900, 719)).toBe(true)
    expect(crossedBelow(720, 668)).toBe(true)
    expect(crossedBelow(700, 668)).toBe(false)
    expect(crossedBelow(668, 720)).toBe(false)
    expect(crossedBelow(900, 720)).toBe(false)
  })

  it('a primeira medida estreita conta como cruzamento (app aberto já estreito)', () => {
    expect(crossedBelow(null, 668)).toBe(true)
    expect(crossedBelow(null, 836)).toBe(false)
  })
})

describe('useCrewDockAutoCollapse', () => {
  const realCollapse = useCrewDockStore.getState().collapse
  let resize: (width: number) => void = () => {}
  let observed: Element | null = null

  beforeEach(() => {
    observed = null
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
          resize = (width) => act(() => cb([{ contentRect: { width } }]))
        }
        observe(el: Element) {
          observed = el
        }
        disconnect() {}
      },
    )
    localStorage.clear()
    useCrewDockStore.setState({ collapsed: false })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    useCrewDockStore.setState({ collapsed: true, collapse: realCollapse })
  })

  const mount = () => {
    const row = document.createElement('div')
    renderHook(() => useCrewDockAutoCollapse(row))
    expect(observed).toBe(row)
  }

  it('recolhe a Equipe quando a linha de conteúdo cruza 720px para baixo', () => {
    mount()
    resize(1200)
    expect(useCrewDockStore.getState().collapsed).toBe(false)
    resize(668)
    expect(useCrewDockStore.getState().collapsed).toBe(true)
    // A escolha automática persiste como as do usuário (mesma API do store).
    expect(JSON.parse(localStorage.getItem('cm:crew-dock')!).collapsed).toBe(true)
  })

  it('reaberta com a linha estreita, fica aberta até o próximo cruzamento', () => {
    mount()
    resize(1200)
    resize(668)
    act(() => useCrewDockStore.getState().expand())

    resize(700)
    resize(650)
    expect(useCrewDockStore.getState().collapsed).toBe(false)

    resize(900)
    expect(useCrewDockStore.getState().collapsed).toBe(false)
    resize(700)
    expect(useCrewDockStore.getState().collapsed).toBe(true)
  })

  it('abrir o app já estreito recolhe; já largo, não mexe', () => {
    mount()
    resize(668)
    expect(useCrewDockStore.getState().collapsed).toBe(true)

    act(() => useCrewDockStore.getState().expand())
    mount()
    resize(836)
    expect(useCrewDockStore.getState().collapsed).toBe(false)
  })

  it('linha sem caixa (largura 0) não conta como medida', () => {
    mount()
    resize(0)
    expect(useCrewDockStore.getState().collapsed).toBe(false)
    resize(1200)
    resize(0)
    expect(useCrewDockStore.getState().collapsed).toBe(false)
  })

  it('já recolhida, não chama collapse de novo', () => {
    useCrewDockStore.setState({ collapsed: true })
    const collapse = vi.fn()
    useCrewDockStore.setState({ collapse })
    mount()
    resize(668)
    expect(collapse).not.toHaveBeenCalled()
  })
})
