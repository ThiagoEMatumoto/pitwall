import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc', () => ({
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
  sessionsApi: {},
  prefsApi: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
  windowApi: {
    isMaximized: () => new Promise(() => {}),
    onMaximizeChange: () => () => {},
    toggleMaximize: vi.fn(),
    minimize: vi.fn(),
    close: vi.fn(),
  },
}))
vi.mock('./UsageWidget', () => ({ UsageWidget: () => null }))

const { AttentionChip, TitleBar, TOOLBAR_COMPACT_BELOW, isCompactToolbar } =
  await import('./TitleBar')
const { useAppStore } = await import('@/store/appStore')
const { startAreaHistory, useAreaHistoryStore } = await import('@/app/area-history')

type LiveSessionInfo = import('../../../shared/types/ipc').LiveSessionInfo

describe('TitleBar (toolbar unificada)', () => {
  let stop: () => void
  beforeEach(() => {
    useAppStore.setState({ area: 'overview', liveSessions: [] })
    useAreaHistoryStore.setState({ entries: [], index: -1 })
    stop = startAreaHistory()
  })
  afterEach(() => stop())

  it('o campo de busca abre a Command Palette e mostra o atalho dela', () => {
    const onOpenPalette = vi.fn()
    render(<TitleBar onOpenPalette={onOpenPalette} />)
    const search = screen.getByTestId('titlebar-search')
    expect(search).toHaveTextContent('Buscar ações, projetos, repos…')
    expect(search.querySelector('kbd')?.textContent).toMatch(/K$/)
    fireEvent.click(search)
    expect(onOpenPalette).toHaveBeenCalledTimes(1)
  })

  it('voltar/avançar andam pelo histórico de áreas', () => {
    render(<TitleBar onOpenPalette={() => {}} />)
    const back = screen.getByTestId('titlebar-back')
    const forward = screen.getByTestId('titlebar-forward')
    expect(back).toBeDisabled()
    expect(forward).toBeDisabled()

    fireEvent.click(screen.getByTestId('titlebar-search')) // não mexe no histórico
    act(() => useAppStore.getState().setArea('tasks'))
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent('Tarefas')
    expect(back).toBeEnabled()

    fireEvent.click(back)
    expect(useAppStore.getState().area).toBe('overview')
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent('Home')
    expect(forward).toBeEnabled()

    fireEvent.click(forward)
    expect(useAppStore.getState().area).toBe('tasks')
    expect(forward).toBeDisabled()
  })

  it('em Projetos o breadcrumb leva o projeto e a sessão em foco', () => {
    const live = {
      id: 's1',
      ccSessionId: 'cc1',
      title: 'fix janela da claim',
      name: null,
      repo: null,
    } as unknown as LiveSessionInfo
    useAppStore.setState({ area: 'projects', liveSessions: [live] })
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: 's1', sessionTitle: null }}
      />,
    )
    // À vista só o último segmento; o caminho inteiro vai para o title.
    const crumb = screen.getByTestId('titlebar-breadcrumb')
    expect(crumb.querySelector('[aria-current="location"]')).toHaveTextContent(
      /^fix janela da claim$/,
    )
    expect(crumb).toHaveAttribute('title', 'Projetos / legal-core / fix janela da claim')
    // Leitor de tela segue ouvindo o caminho (os anteriores em sr-only).
    expect(crumb.querySelector('.sr-only')).toHaveTextContent('Projetos / legal-core /')
    expect(crumb.querySelector('[aria-current="location"]')).toHaveClass('truncate')
  })

  it('aba dormindo (fora das vivas) usa o título do store', () => {
    useAppStore.setState({ area: 'projects', liveSessions: [] })
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: null, sessionTitle: 'dormindo' }}
      />,
    )
    const crumb = screen.getByTestId('titlebar-breadcrumb')
    expect(crumb.querySelector('[aria-current="location"]')).toHaveTextContent(/^dormindo$/)
    expect(crumb).toHaveAttribute('title', 'Projetos / legal-core / dormindo')
  })

  it('só a busca encolhe (320 → 160px); esquerda guarda 192px e os controles nunca cedem', () => {
    const { container } = render(<TitleBar onOpenPalette={() => {}} />)
    // O header não pode ser container: no Chromium 128 container-type vira stacking
    // context e o popover da fila ficaria por baixo do conteúdo.
    const header = container.querySelector('[data-titlebar]')!
    expect(header.className).not.toMatch(/@container/)
    expect(header.firstElementChild).toHaveClass('flex-1', 'min-w-g48')

    const search = screen.getByTestId('titlebar-search')
    expect(search.parentElement).toHaveClass(
      '@container/search',
      'flex-initial',
      'w-g80',
      'min-w-g40',
    )
    // O texto trunca (com o mesmo texto no title); o atalho sai na busca estreita.
    expect(search.querySelector('span')).toHaveClass('truncate')
    expect(search).toHaveAttribute('title', expect.stringMatching(/^Buscar ações, projetos, repos/))
    expect(search.querySelector('kbd')).toHaveClass('@max-[200px]/search:hidden')

    // A direita não encolhe abaixo do conteúdo (sem min-w-0) e os controles, nunca.
    expect(screen.getByTestId('titlebar-trailing')).toHaveClass('flex-1')
    expect(screen.getByTestId('titlebar-trailing')).not.toHaveClass('min-w-0')
    expect(screen.getByRole('button', { name: 'Fechar' }).parentElement).toHaveClass('shrink-0')
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveClass('min-w-0', 'overflow-hidden')
  })

  it('fora de Projetos o foco da aba não aparece no breadcrumb', () => {
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: null, sessionTitle: 'x' }}
      />,
    )
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent(/^Home$/)
  })
})

describe('chip "N sua vez" → ponto na toolbar estreita', () => {
  it('o degrau: abaixo de 800px de toolbar é compacto; 0 (não medido) não é', () => {
    expect(TOOLBAR_COMPACT_BELOW).toBe(800)
    // 900px de janela: 668 com a sidebar aberta, 836 com ela recolhida.
    expect(isCompactToolbar(668)).toBe(true)
    expect(isCompactToolbar(799)).toBe(true)
    expect(isCompactToolbar(800)).toBe(false)
    expect(isCompactToolbar(836)).toBe(false)
    expect(isCompactToolbar(0)).toBe(false)
  })

  it('compacto: só o ponto, com "N sua vez" no nome acessível e no title', () => {
    const onClick = vi.fn()
    render(<AttentionChip count={3} compact nextCombo="Alt+A" onClick={onClick} />)
    const chip = screen.getByTestId('titlebar-attention-badge')
    expect(chip).toHaveAttribute('data-compact')
    expect(chip).toHaveAccessibleName('3 sua vez')
    expect(chip).toHaveAttribute('title', expect.stringContaining('3 sua vez'))
    expect(chip.textContent).toBe('')
    expect(chip).toHaveClass('w-g7', 'shrink-0')
    fireEvent.click(chip)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('largo: o chip com o número à vista, em tabular-nums', () => {
    render(<AttentionChip count={12} compact={false} nextCombo="Alt+A" onClick={() => {}} />)
    const chip = screen.getByTestId('titlebar-attention-badge')
    expect(chip).not.toHaveAttribute('data-compact')
    expect(chip).toHaveTextContent(/^12 sua vez$/)
    expect(chip).toHaveAccessibleName('12 sua vez')
    expect(chip).toHaveClass('tabular-nums', 'shrink-0')
  })

  describe('a toolbar mede a própria largura', () => {
    let width = 0
    let roCallbacks: Array<() => void> = []
    beforeEach(() => {
      roCallbacks = []
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            roCallbacks.push(cb)
          }
          observe() {}
          disconnect() {}
        },
      )
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const w = this.hasAttribute('data-titlebar') ? width : 0
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: w,
          height: 48,
          right: w,
          bottom: 48,
        } as DOMRect
      })
      useAppStore.setState({ area: 'overview', liveSessions: [] })
    })
    afterEach(() => {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('a 900px com a sidebar aberta fica compacta; ao recolher a sidebar, volta', () => {
      width = 668
      const { container } = render(<TitleBar onOpenPalette={() => {}} />)
      const header = container.querySelector('[data-titlebar]')!
      expect(header).toHaveAttribute('data-compact')

      width = 836
      act(() => roCallbacks.forEach((cb) => cb()))
      expect(header).not.toHaveAttribute('data-compact')
    })
  })
})
