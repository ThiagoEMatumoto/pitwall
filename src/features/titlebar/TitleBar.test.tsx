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
const attention = vi.hoisted(() => ({ queue: [] as Array<{ key: string; sessionId: string }> }))
vi.mock('@/features/session-switcher/useAttentionQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/session-switcher/useAttentionQueue')>()),
  useAttentionQueue: () => attention.queue,
}))

const { AttentionChip, TitleBar, clusterFits } = await import('./TitleBar')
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
  it('o cluster da direita cabe se não invade a busca nem empurra os controles', () => {
    // Medido no drive-app (900px, sidebar recolhida, header 64→900) antes do fix:
    // o chip quebrava no min-content e invadia 21,5px da busca.
    expect(
      clusterFits({ searchRight: 627.3, clusterLeft: 605.8, clusterRight: 900, headerRight: 900 }),
    ).toBe(false)
    // Mesmo header com o nowrap: a busca encolhe para 313,8px e sobra o gap.
    expect(
      clusterFits({ searchRight: 593.8, clusterLeft: 605.8, clusterRight: 900, headerRight: 900 }),
    ).toBe(true)
    // Busca no mínimo e ainda falta: os controles passariam da borda da janela.
    expect(
      clusterFits({ searchRight: 536, clusterLeft: 548, clusterRight: 900.2, headerRight: 900 }),
    ).toBe(false)
    // Encostar não é sobrepor; ruído abaixo de uma unidade de layout também não.
    expect(
      clusterFits({ searchRight: 548, clusterLeft: 548, clusterRight: 900.001, headerRight: 900 }),
    ).toBe(true)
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
    // nowrap: o min-content do chip tem de ser a largura real, senão a direita se
    // declara menor do que ocupa e o chip transborda por cima da busca.
    expect(chip).toHaveClass('tabular-nums', 'shrink-0', 'whitespace-nowrap')
  })

  describe('a toolbar decide o ponto pela sobra real, não por largura fixa', () => {
    // Larguras medidas no drive-app (Projetos, 900px): chip "1 sua vez" 86,2px e
    // ponto 28px; fila 16; uso no mínimo 24; controles 3×48. Header: pl 12 e gap
    // 12; cluster: gap 8. Cada dígito a mais no chip ≈ 7px (tabular-nums).
    const SIDEBAR = 64
    const chipWidth = (count: number, chipFull: boolean) =>
      chipFull ? 86.2 + 7 * (String(count).length - 1) : 28

    // Modelo do flex do header: a busca fica em 320 e só encolhe (até 160) quando
    // esquerda (mín. 192) e cluster já estão no mínimo; o resto se divide por igual
    // entre os dois. Abaixo disso a linha transborda pela direita.
    function layout(width: number, count: number, chipFull: boolean) {
      const chip = chipWidth(count, chipFull)
      const cluster = chip + 8 + 16 + 8 + 24 + 8 + 144
      const room = width - 12 - 12 * 2
      const search = Math.min(320, Math.max(160, room - 192 - cluster))
      const rest = room - search
      const right = Math.max(rest / 2, cluster)
      const left = Math.max(rest - right, 192)
      const searchRight = SIDEBAR + 12 + left + 12 + search
      const clusterRight = searchRight + 12 + right
      return {
        chip,
        searchRight,
        searchWidth: search,
        clusterLeft: clusterRight - cluster,
        clusterRight,
        headerRight: SIDEBAR + width,
      }
    }

    let width = 0
    let roCallbacks: Array<() => void> = []
    const rect = (left: number, right: number) =>
      ({
        x: left,
        y: 0,
        top: 0,
        left,
        width: right - left,
        height: 48,
        right,
        bottom: 48,
      }) as DOMRect

    beforeEach(() => {
      roCallbacks = []
      attention.queue = [{ key: 'a', sessionId: 's1' }]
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
      // O mock responde com o layout do modelo para o estado atual do chip: na
      // tentativa (chip inteiro) e depois da decisão (ponto).
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const chip = document.querySelector('[data-testid="titlebar-attention-badge"]')
        const l = layout(width, attention.queue.length, !chip?.hasAttribute('data-compact'))
        if (this.hasAttribute('data-titlebar')) return rect(SIDEBAR, l.headerRight)
        if (this.firstElementChild?.getAttribute('data-testid') === 'titlebar-search') {
          return rect(l.searchRight - l.searchWidth, l.searchRight)
        }
        if (this.parentElement?.getAttribute('data-testid') === 'titlebar-trailing') {
          if (!this.previousElementSibling) return rect(l.clusterLeft, l.clusterLeft + l.chip)
          if (!this.nextElementSibling) return rect(l.clusterRight - 144, l.clusterRight)
        }
        return rect(0, 0)
      })
      useAppStore.setState({ area: 'overview', liveSessions: [] })
    })
    afterEach(() => {
      attention.queue = []
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    function renderAt(w: number) {
      width = w
      const { container } = render(<TitleBar onOpenPalette={() => {}} />)
      const resize = (next: number) => {
        width = next
        act(() => roCallbacks.forEach((cb) => cb()))
      }
      return { header: container.querySelector('[data-titlebar]')!, resize }
    }
    const chip = () => screen.getByTestId('titlebar-attention-badge')

    it('836px (900 de janela, sidebar recolhida): o chip fica inteiro e a busca cede', () => {
      const { header } = renderAt(836)
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(chip()).toHaveTextContent(/^1 sua vez$/)
      expect(header).not.toHaveAttribute('data-compact')
      // A busca encolhe de 320 para 313,8px e o chip fica a um gap (12px) dela.
      const l = layout(836, 1, true)
      expect(l.searchWidth).toBeCloseTo(313.8)
      expect(l.clusterLeft - l.searchRight).toBeCloseTo(12)
    })

    it('668px (sidebar aberta): inteiro não cabe nem com a busca no mínimo → ponto', () => {
      const { header } = renderAt(668)
      expect(chip()).toHaveAttribute('data-compact')
      expect(chip()).toHaveAccessibleName('1 sua vez')
      expect(chip().textContent).toBe('')
      expect(header).toHaveAttribute('data-compact')
    })

    it('abrir e recolher a sidebar mede de novo: 668 → 836 inteiro, → 668 ponto', () => {
      const { header, resize } = renderAt(668)
      expect(chip()).toHaveAttribute('data-compact')
      resize(836)
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(header).not.toHaveAttribute('data-compact')
      resize(668)
      expect(chip()).toHaveAttribute('data-compact')
    })

    it('o degrau é onde o chip inteiro para de caber: 12+192+12+160+12+294,2 = 682,2px', () => {
      const { resize } = renderAt(683)
      expect(chip()).not.toHaveAttribute('data-compact')
      resize(682)
      expect(chip()).toHaveAttribute('data-compact')
    })

    it('e anda com a largura do chip: "12 sua vez" vira ponto abaixo de 689,2px', () => {
      attention.queue = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, sessionId: `s${i}` }))
      const { resize } = renderAt(690)
      expect(chip()).toHaveTextContent(/^12 sua vez$/)
      resize(686)
      expect(chip()).toHaveAttribute('data-compact')
      expect(chip()).toHaveAccessibleName('12 sua vez')
    })

    it('sem fila não há o que compactar: nem chip, nem data-compact', () => {
      attention.queue = []
      const { header } = renderAt(640)
      expect(screen.queryByTestId('titlebar-attention-badge')).toBeNull()
      expect(header).not.toHaveAttribute('data-compact')
    })

    it('de 640 a 1600px: 0px de sobreposição, e ponto só quando o chip inteiro não cabe', () => {
      const { resize } = renderAt(640)
      for (let w = 640; w <= 1600; w += 4) {
        resize(w)
        const compact = chip().hasAttribute('data-compact')
        expect(clusterFits(layout(w, 1, !compact)), `${w}px`).toBe(true)
        expect(compact, `${w}px`).toBe(!clusterFits(layout(w, 1, true)))
      }
    })
  })
})
