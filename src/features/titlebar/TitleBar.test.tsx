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
// O medidor de uso: o texto (que entra na chave da medição) e a largura que ele
// ocupa no modelo do flex mais abaixo. hidden = fora da toolbar.
const usage = vi.hoisted(() => ({
  text: '5h 42% · 7d 13%',
  width: 101,
  listeners: new Set<() => void>(),
}))
vi.mock('./UsageWidget', async () => {
  const { createElement, useSyncExternalStore } = await import('react')
  const subscribe = (cb: () => void) => {
    usage.listeners.add(cb)
    return () => usage.listeners.delete(cb)
  }
  return {
    useUsageStatus: () => useSyncExternalStore(subscribe, () => usage.text),
    usageText: (text: string) => text,
    UsageWidget: ({ hidden }: { hidden?: boolean }) =>
      createElement('div', { 'data-testid': 'usage-widget', hidden }),
  }
})
const attention = vi.hoisted(() => ({ queue: [] as Array<{ key: string; sessionId: string }> }))
vi.mock('@/features/session-switcher/useAttentionQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/session-switcher/useAttentionQueue')>()),
  useAttentionQueue: () => attention.queue,
}))

const { AttentionChip, TitleBar, clusterFits, usageFits } = await import('./TitleBar')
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
    // O atalho é kbd: fica em mono (números e horários, não).
    expect(search.querySelector('kbd')).toHaveClass('font-mono')

    // A direita não encolhe abaixo do conteúdo (sem min-w-0) e os controles, nunca.
    expect(screen.getByTestId('titlebar-trailing')).toHaveClass('flex-1')
    expect(screen.getByTestId('titlebar-trailing')).not.toHaveClass('min-w-0')
    expect(screen.getByRole('button', { name: 'Fechar' }).parentElement).toHaveClass('shrink-0')
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveClass('min-w-0', 'overflow-hidden')
  })

  it('nenhum ícone solto: a seta da fila é o 2º segmento do controle "N sua vez"', () => {
    attention.queue = [{ key: 'a', sessionId: 's1' }]
    try {
      render(<TitleBar onOpenPalette={() => {}} />)
      const control = screen.getByTestId('titlebar-attention')
      expect(control).toContainElement(screen.getByTestId('titlebar-attention-badge'))
      expect(control).toContainElement(screen.getByTestId('titlebar-attention-list'))
      expect(control).toHaveClass('shrink-0', 'rounded-control')
      expect(screen.getByTestId('titlebar-attention-list')).toHaveAccessibleName(
        'Ver a fila de atenção',
      )
      // Sem largura medida (jsdom): o uso fica fora e o chip inteiro.
      expect(screen.getByTestId('usage-widget')).not.toBeVisible()
      expect(screen.getByTestId('titlebar-attention-badge')).toHaveTextContent(/^1 sua vez$/)
    } finally {
      attention.queue = []
    }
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
    const edges = (searchRight: number, clusterLeft: number, clusterRight: number) => ({
      searchRight,
      searchWidth: 320,
      clusterLeft,
      clusterRight,
      headerRight: 900,
    })
    expect(clusterFits(edges(627.3, 605.8, 900))).toBe(false)
    // Mesmo header com o nowrap: a busca encolhe para 313,8px e sobra o gap.
    expect(clusterFits(edges(593.8, 605.8, 900))).toBe(true)
    // Busca no mínimo e ainda falta: os controles passariam da borda da janela.
    expect(clusterFits(edges(536, 548, 900.2))).toBe(false)
    // Encostar não é sobrepor; ruído abaixo de uma unidade de layout também não.
    expect(clusterFits(edges(548, 548, 900.001))).toBe(true)
  })

  it('o uso só fica se couber sem tirar largura da busca', () => {
    const withUsage = (searchWidth: number) => ({
      searchRight: 600,
      searchWidth,
      clusterLeft: 612,
      clusterRight: 900,
      headerRight: 900,
    })
    expect(usageFits(withUsage(320), 320)).toBe(true)
    // Cabe, mas a busca cedeu 0,2px para ele: o uso sai antes de a busca encolher.
    expect(usageFits(withUsage(319.8), 320)).toBe(false)
    expect(usageFits(withUsage(320 - 1 / 128), 320)).toBe(true)
    // Busca intacta, mas o cluster passaria da borda: também não.
    expect(usageFits({ ...withUsage(320), clusterRight: 901 }, 320)).toBe(false)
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

  it('largo: o chip com o número à vista, em text-label e numeric-tabular', () => {
    render(<AttentionChip count={12} compact={false} nextCombo="Alt+A" onClick={() => {}} />)
    const chip = screen.getByTestId('titlebar-attention-badge')
    expect(chip).not.toHaveAttribute('data-compact')
    expect(chip).toHaveTextContent(/^12 sua vez$/)
    expect(chip).toHaveAccessibleName('12 sua vez')
    // nowrap: o min-content do chip tem de ser a largura real, senão a direita se
    // declara menor do que ocupa e o chip transborda por cima da busca.
    expect(chip).toHaveClass('text-label', 'numeric-tabular', 'shrink-0', 'whitespace-nowrap')
    expect(chip).not.toHaveClass('font-mono')
  })

  describe('degraus pela sobra real: uso → atalho da busca → ponto', () => {
    // Larguras: chip "1 sua vez" 86,2px e ponto 28 (drive-app, 900px), cada dígito
    // a mais ≈ 7px; seta da fila 24 (w-g6), colada ao chip; uso "5h 42% · 7d 13%"
    // 101 (estimado, text-label); controles 3×48. Header: pl 12 e gap 12; cluster:
    // gap 8. Sidebar recolhida 64, aberta 232 (900 de janela → header 836 e 668).
    const SIDEBAR = 64
    const ARROW = 24
    const controlWidth = (count: number, chipFull: boolean) =>
      (chipFull ? 86.2 + 7 * (String(count).length - 1) : 28) + ARROW

    // Modelo do flex do header: a busca fica em 320 e só encolhe (até 160) quando
    // esquerda (mín. 192) e cluster já estão no mínimo; o resto se divide por igual
    // entre os dois, cada um com o seu mínimo. Abaixo disso a linha transborda pela
    // direita.
    function layout(width: number, count: number, chipFull: boolean, usageShown: boolean) {
      const control = count > 0 ? controlWidth(count, chipFull) : 0
      const cluster =
        (count > 0 ? control + 8 : 0) + (usageShown ? usage.width + 8 : 0) + 144
      const room = width - 12 - 12 * 2
      const search = Math.min(320, Math.max(160, room - 192 - cluster))
      const rest = room - search
      let right = Math.max(rest / 2, cluster)
      let left = rest - right
      if (left < 192) {
        left = 192
        right = Math.max(cluster, rest - 192)
      }
      const searchRight = SIDEBAR + 12 + left + 12 + search
      const clusterRight = searchRight + 12 + right
      return {
        control,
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
      usage.text = '5h 42% · 7d 13%'
      usage.width = 101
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
      // O mock responde com o layout do modelo para o estado atual do DOM (chip
      // inteiro ou ponto, uso à vista ou hidden): em cada quadro de medição e no final.
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: Element,
      ) {
        const chip = document.querySelector('[data-testid="titlebar-attention-badge"]')
        const meter = document.querySelector<HTMLElement>('[data-testid="usage-widget"]')
        const usageShown = !!meter && !meter.hidden
        const l = layout(
          width,
          attention.queue.length,
          !chip?.hasAttribute('data-compact'),
          usageShown,
        )
        if (this.hasAttribute('data-titlebar')) return rect(SIDEBAR, l.headerRight)
        if (this.firstElementChild?.getAttribute('data-testid') === 'titlebar-search') {
          return rect(l.searchRight - l.searchWidth, l.searchRight)
        }
        const testId = this.getAttribute('data-testid')
        if (testId === 'titlebar-attention') return rect(l.clusterLeft, l.clusterLeft + l.control)
        if (testId === 'usage-widget') {
          const right = l.clusterRight - 144 - 8
          return usageShown ? rect(right - usage.width, right) : rect(0, 0)
        }
        if (
          this.parentElement?.getAttribute('data-testid') === 'titlebar-trailing' &&
          !this.nextElementSibling
        ) {
          return rect(l.clusterRight - 144, l.clusterRight)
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
    const meter = () => screen.getByTestId('usage-widget')
    // O atalho é CSS (@max-[200px]/search): no modelo, some com a busca ≤ 200px.
    const shortcutShown = (w: number) => layout(w, attention.queue.length, true, false).searchWidth > 200

    it('836px (900 de janela, sidebar recolhida): o uso sai inteiro; busca cheia, com atalho; chip inteiro', () => {
      const { header } = renderAt(836)
      expect(meter()).not.toBeVisible()
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(chip()).toHaveTextContent(/^1 sua vez$/)
      expect(header).not.toHaveAttribute('data-compact')
      expect(layout(836, 1, true, false).searchWidth).toBe(320)
      // Com o uso, a busca cederia 83,2px: por isso ele sai primeiro.
      expect(layout(836, 1, true, true).searchWidth).toBeCloseTo(236.8)
    })

    it('668px (900 de janela, sidebar aberta): sem uso e sem atalho, o chip segue "1 sua vez"', () => {
      const { header } = renderAt(668)
      expect(meter()).not.toBeVisible()
      expect(shortcutShown(668)).toBe(false)
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(chip()).toHaveTextContent(/^1 sua vez$/)
      expect(header).not.toHaveAttribute('data-compact')
      expect(layout(668, 1, true, false).searchWidth).toBeCloseTo(177.8)
    })

    it('uso some abaixo de 919,2px de header: 36+192+320+(110,2+8+101+8+144)', () => {
      const { resize } = renderAt(920)
      expect(meter()).toBeVisible()
      expect(chip()).not.toHaveAttribute('data-compact')
      resize(919)
      expect(meter()).not.toBeVisible()
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(shortcutShown(919)).toBe(true)
    })

    it('atalho some a partir de 690,2px e o ponto só abaixo de 650,2px: 36+192+160+262,2', () => {
      expect(shortcutShown(691)).toBe(true)
      expect(shortcutShown(690)).toBe(false)
      const { header, resize } = renderAt(651)
      expect(chip()).not.toHaveAttribute('data-compact')
      resize(650)
      expect(chip()).toHaveAttribute('data-compact')
      expect(chip()).toHaveAccessibleName('1 sua vez')
      expect(chip().textContent).toBe('')
      expect(header).toHaveAttribute('data-compact')
      expect(meter()).not.toBeVisible()
    })

    it('abrir e recolher a sidebar mede de novo: 640 ponto → 836 inteiro → 640 ponto', () => {
      const { header, resize } = renderAt(640)
      expect(chip()).toHaveAttribute('data-compact')
      resize(836)
      expect(chip()).not.toHaveAttribute('data-compact')
      expect(header).not.toHaveAttribute('data-compact')
      resize(640)
      expect(chip()).toHaveAttribute('data-compact')
    })

    it('e anda com a largura do chip: "12 sua vez" vira ponto abaixo de 657,2px', () => {
      attention.queue = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, sessionId: `s${i}` }))
      const { resize } = renderAt(658)
      expect(chip()).toHaveTextContent(/^12 sua vez$/)
      resize(657)
      expect(chip()).toHaveAttribute('data-compact')
      expect(chip()).toHaveAccessibleName('12 sua vez')
    })

    it('texto de uso novo mede de novo: a 930px "Entre no Claude Code" (130px) não cabe', () => {
      renderAt(930)
      expect(meter()).toBeVisible()
      act(() => {
        usage.text = 'Entre no Claude Code'
        usage.width = 130
        usage.listeners.forEach((cb) => cb())
      })
      expect(meter()).not.toBeVisible()
    })

    it('sem fila: nem chip nem data-compact, e o uso volta a partir de 801px', () => {
      attention.queue = []
      const { header, resize } = renderAt(640)
      expect(screen.queryByTestId('titlebar-attention-badge')).toBeNull()
      expect(header).not.toHaveAttribute('data-compact')
      expect(meter()).not.toBeVisible()
      resize(801)
      expect(meter()).toBeVisible()
      resize(800)
      expect(meter()).not.toBeVisible()
    })

    it('de 640 a 1600px: 0px de sobreposição e os degraus na ordem uso → atalho → ponto', () => {
      const { resize } = renderAt(640)
      for (let w = 640; w <= 1600; w += 4) {
        resize(w)
        const compact = chip().hasAttribute('data-compact')
        const usageShown = !meter().hidden
        const l = layout(w, 1, !compact, usageShown)
        expect(clusterFits(l), `${w}px`).toBe(true)
        // Uso só com a busca cheia; ponto só quando o chip inteiro não cabe nem sem o uso.
        expect(usageShown, `${w}px`).toBe(layout(w, 1, true, true).searchWidth === 320)
        expect(compact, `${w}px`).toBe(!clusterFits(layout(w, 1, true, false)))
        if (usageShown) expect(l.searchWidth, `${w}px`).toBe(320)
        if (!shortcutShown(w)) expect(usageShown, `${w}px`).toBe(false)
        if (compact) expect(shortcutShown(w), `${w}px`).toBe(false)
      }
    })
  })
})
