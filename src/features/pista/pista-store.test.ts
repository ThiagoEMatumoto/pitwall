import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  stored: {} as Record<string, unknown>,
  set: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({
  prefsApi: {
    get: (key: string) => Promise.resolve(h.stored[key] ?? null),
    set: (key: string, value: unknown) => h.set(key, value),
  },
}))

const { PISTA_PREF_KEYS, clickTogglePista, togglePista, usePistaStore } = await import(
  './pista-store'
)

function reset() {
  usePistaStore.setState({
    expanded: { projects: false, other: true },
    loaded: false,
    touched: [],
    focusNonce: 0,
  })
}

beforeEach(() => {
  h.stored = {}
  h.set.mockClear()
  reset()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('usePistaStore — persistência', () => {
  it('sem pref gravada: recolhido nos terminais, expandido fora deles', async () => {
    await usePistaStore.getState().load()
    expect(usePistaStore.getState().expanded).toEqual({ projects: false, other: true })
  })

  it('lê o estado gravado de cada contexto, nas chaves da pref', async () => {
    expect(PISTA_PREF_KEYS).toEqual({
      projects: 'pista.expanded.projects',
      other: 'pista.expanded.other',
    })
    h.stored = { 'pista.expanded.projects': true, 'pista.expanded.other': false }
    await usePistaStore.getState().load()
    expect(usePistaStore.getState().expanded).toEqual({ projects: true, other: false })
  })

  it('valor que não é booleano cai no padrão', async () => {
    h.stored = { 'pista.expanded.projects': 'sim' }
    await usePistaStore.getState().load()
    expect(usePistaStore.getState().expanded.projects).toBe(false)
  })

  // Ctrl+J/clique durante o boot: o load chega depois e não pode desfazer.
  it('alternar antes das prefs chegarem vence o valor gravado, só naquele contexto', async () => {
    h.stored = { 'pista.expanded.projects': false, 'pista.expanded.other': false }
    const loading = usePistaStore.getState().load()
    togglePista('projects')
    await loading
    expect(usePistaStore.getState().expanded).toEqual({ projects: true, other: false })
    expect(usePistaStore.getState().loaded).toBe(true)
  })

  it('alternar grava só o contexto alterado', async () => {
    await usePistaStore.getState().setExpanded('other', false)
    expect(usePistaStore.getState().expanded).toEqual({ projects: false, other: false })
    expect(h.set).toHaveBeenCalledWith('pista.expanded.other', false)
    expect(h.set).toHaveBeenCalledTimes(1)
  })
})

describe('togglePista', () => {
  function dom() {
    const origin = document.createElement('textarea')
    const dock = document.createElement('div')
    dock.setAttribute('data-pista-dock', 'projects')
    const card = document.createElement('button')
    dock.appendChild(card)
    const elsewhere = document.createElement('input')
    document.body.append(origin, dock, elsewhere)
    return { origin, dock, card, elsewhere }
  }

  it('recolhido → expande, persiste e pede foco no 1º card', () => {
    dom().origin.focus()
    togglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(true)
    expect(usePistaStore.getState().focusNonce).toBe(1)
    expect(h.set).toHaveBeenCalledWith('pista.expanded.projects', true)
  })

  it('expandido com foco no dock → recolhe e devolve o foco a quem o tinha', () => {
    const { origin, card } = dom()
    origin.focus()
    togglePista('projects')
    card.focus()
    togglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(false)
    expect(h.set).toHaveBeenLastCalledWith('pista.expanded.projects', false)
    expect(document.activeElement).toBe(origin)
  })

  it('expandido com o foco fora do dock → não recolhe, só pede foco no 1º card', () => {
    const { origin, elsewhere } = dom()
    origin.focus()
    togglePista('projects')
    elsewhere.focus()
    togglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(true)
    expect(usePistaStore.getState().focusNonce).toBe(2)
    expect(h.set).toHaveBeenCalledTimes(1)
  })

  // No 'other' o dock nasce aberto: o 1º Ctrl+J recolhia sem nunca focar.
  it("'other' já expandido: 1º atalho foca; com o foco no card, o 2º recolhe e devolve", () => {
    const { origin, card } = dom()
    origin.focus()
    togglePista('other')
    expect(usePistaStore.getState().expanded.other).toBe(true)
    expect(usePistaStore.getState().focusNonce).toBe(1)
    expect(h.set).not.toHaveBeenCalled()
    card.focus()
    togglePista('other')
    expect(usePistaStore.getState().expanded.other).toBe(false)
    expect(document.activeElement).toBe(origin)
  })

  it('a origem é quem tinha o foco no último atalho vindo de fora do dock', () => {
    const { origin, card, elsewhere } = dom()
    origin.focus()
    togglePista('projects')
    elsewhere.focus()
    togglePista('projects')
    card.focus()
    togglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(false)
    expect(document.activeElement).toBe(elsewhere)
  })

  it('recolher pelo mouse esquece a origem', () => {
    const { origin, card } = dom()
    origin.focus()
    togglePista('projects')
    clickTogglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(false)
    clickTogglePista('projects')
    expect(usePistaStore.getState().focusNonce).toBe(1)
    card.focus()
    togglePista('projects')
    expect(usePistaStore.getState().expanded.projects).toBe(false)
    expect(document.activeElement).not.toBe(origin)
    expect(document.activeElement).not.toBe(card)
  })

  it('origem que sumiu do DOM: só tira o foco do card', () => {
    const { origin, card } = dom()
    origin.focus()
    togglePista('projects')
    origin.remove()
    card.focus()
    togglePista('projects')
    expect(document.activeElement).not.toBe(card)
  })

  it('cada contexto alterna o seu estado', () => {
    dom()
    togglePista('projects')
    expect(usePistaStore.getState().expanded).toEqual({ projects: true, other: true })
    clickTogglePista('other')
    expect(usePistaStore.getState().expanded).toEqual({ projects: true, other: false })
  })
})
