import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DockviewReact, type DockviewApi } from 'dockview'
import { readFileSync } from 'node:fs'
import { useState } from 'react'
import { activePaneIdOf } from '@/app/active-pane'
import type { ActivePane } from '@/store/appStore'
import type { LiveSessionInfo } from '../../../shared/types/ipc'

const h = vi.hoisted(() => ({
  // Vivas visíveis (com card) e vivas sem aba (filhas no dock): as duas formam
  // o snapshot do store; só as visíveis entram na lista do Pista.
  sessions: [] as LiveSessionInfo[],
  background: [] as LiveSessionInfo[],
  all: [] as LiveSessionInfo[],
  waitingCount: { value: 0 },
  navigateToFeature: vi.fn(),
  endSessionAsked: vi.fn(),
  prefsSet: vi.fn(),
}))

vi.mock('@/lib/nav', () => ({
  navigateToFeature: (id: string) => h.navigateToFeature(id),
  navigateToObjective: vi.fn(),
  navigateToTask: vi.fn(),
  navigateToProject: vi.fn(),
  navigateToDiagram: vi.fn(),
}))
vi.mock('@/lib/ipc', () => ({
  featuresApi: { get: vi.fn(), listWithStats: vi.fn().mockResolvedValue([]) },
  sessionsApi: { listFeatureIndex: vi.fn().mockResolvedValue([]) },
  prefsApi: {
    get: vi.fn().mockResolvedValue(null),
    set: (key: string, value: unknown) => h.prefsSet(key, value),
  },
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
  motherPinsApi: {
    list: () => Promise.resolve([]),
    onUpdated: () => () => {},
    onRestart: () => () => {},
  },
}))
vi.mock('@/features/session-switcher/useGlobalSessions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useVisibleLiveSessionsCore: () => h.sessions,
}))
vi.mock('@/store/live-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLiveSessionsCore: () => h.all,
}))
vi.mock('@/features/session-switcher/useWaitingCount', () => ({
  useWaitingCount: () => h.waitingCount.value,
}))
// Store real (zustand) com só o que o Pista lê: os cards assinam a própria
// sessão com seletor estreito e o clique busca o objeto completo no getState.
vi.mock('@/store/appStore', async () => {
  const { create } = await import('zustand')
  return {
    pendingEndSessionIds: () => new Set<string>(),
    useAppStore: create(() => ({
      liveSessions: [],
      panes: [],
      focusPaneId: null,
      focusOrOpenSession: () => Promise.resolve(),
    })),
  }
})
// O Encerrar passa pelo pedido com confirmação (end-child), não direto pelo store.
vi.mock('@/features/handoffs/end-child', () => ({
  endSessionAsked: (sessionId: string) => h.endSessionAsked(sessionId),
}))

const { PistaDock } = await import('./PistaDock')
const { togglePista, usePistaStore } = await import('./pista-store')
const { usePistaPinsStore } = await import('./pins-store')
const { useAppStore } = await import('@/store/appStore')
const { useSessionFeatureStore } = await import('@/store/sessionFeatureStore')
const { useSessionGraphStore } = await import('@/features/sessions/session-graph-store')
const { useMotherPinsStore } = await import('@/features/sessions/mother-pins-store')
const { useFocusFilterStore } = await import('@/lib/focus-filter-store')
const { useChildActivityStore } = await import('@/features/handoffs/child-activity-store')

const openSession = vi.fn()

// Estado inicial com as ações reais: alguns testes trocam setPinned/prune/
// setEnabled por mocks, e isso não pode vazar para o teste seguinte.
const initialPins = usePistaPinsStore.getState()
const initialMotherPins = useMotherPinsStore.getState()
const initialFocusFilter = useFocusFilterStore.getState()

function makeSession(over: Partial<LiveSessionInfo> = {}): LiveSessionInfo {
  return {
    id: 's-1',
    ccSessionId: 'cc-1',
    name: 'sessão viva',
    title: null,
    status: 'idle',
    lastActivityAt: Date.now(),
    lastText: null,
    repo: { id: 'r1', label: 'claude-manager', path: '/repo' },
    projectName: 'pitwall',
    projectIcon: null,
    projectColor: null,
    ...over,
  } as LiveSessionInfo
}

const named = (id: string, over: Partial<LiveSessionInfo> = {}) =>
  makeSession({ id, ccSessionId: `cc-${id}`, name: id, ...over })

function node(sessionId: string, over: Record<string, unknown> = {}) {
  return { sessionId, ccSessionId: `cc-${sessionId}`, hierarchyMotherId: null, ...over }
}

function graph(nodes: ReturnType<typeof node>[]) {
  useSessionGraphStore.setState({ graph: { nodes: nodes as never, lanes: [], edges: [] } })
}

function setup(
  opts: {
    context?: 'projects' | 'other'
    panes?: { paneId: string; id: string; ccSessionId: string }[]
    focusPaneId?: string | null
    activePaneId?: string | null
    onOpenSwitcher?: () => void
    onNewSession?: () => void
    // A forma do AppShell: a coluna é pai do slot (e da linha do conteúdo).
    inShell?: boolean
  } = {},
) {
  h.all = [...h.sessions, ...h.background]
  useAppStore.setState({
    liveSessions: h.all,
    panes: (opts.panes ?? []).map(
      (p) =>
        // Só o que o Pista lê da pane: o id dela e a sessão que ela mostra.
        ({ paneId: p.paneId, session: { id: p.id, ccSessionId: p.ccSessionId } }) as unknown as ActivePane,
    ),
    focusPaneId: opts.focusPaneId ?? null,
    focusOrOpenSession: openSession,
  })
  const dock = (
    <PistaDock
      context={opts.context ?? 'other'}
      onOpenSwitcher={opts.onOpenSwitcher ?? (() => {})}
      onNewSession={opts.onNewSession ?? (() => {})}
      activePaneId={opts.activePaneId ?? null}
    />
  )
  return render(
    opts.inShell ? (
      <div data-testid="shell-column">
        <div data-pista-slot>{dock}</div>
      </div>
    ) : (
      dock
    ),
  )
}

const cards = () => [...document.querySelectorAll<HTMLElement>('[data-strip-chip]')]
const cardNames = () => cards().map((c) => c.querySelector('.truncate')?.textContent ?? '')
// Filtro de foco, seletor e dica do atalho moram no menu "⋯" junto ao cabeçalho.
const openMenu = () => fireEvent.click(screen.getByTestId('pista-menu'))

// Como no browser, observar um elemento entrega uma 1ª observação: é ela que faz a
// medição da montagem (o Pista só mede no callback do observer ou num rAF).
beforeAll(() => {
  globalThis.ResizeObserver = class {
    callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(target: Element) {
      // contentRect como no browser: o dockview (testes de painel ativo) lê a largura dele.
      const entry = { target, contentRect: target.getBoundingClientRect() }
      this.callback([entry as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))

beforeEach(() => {
  h.navigateToFeature.mockClear()
  h.endSessionAsked.mockClear()
  h.prefsSet.mockClear()
  openSession.mockClear()
  h.sessions.length = 0
  h.background.length = 0
  h.all = []
  h.waitingCount.value = 0
  graph([])
  usePistaStore.setState({
    expanded: { projects: false, other: true },
    loaded: true,
    focusNonce: 0,
  })
  usePistaPinsStore.setState({ ...initialPins, pinnedIds: [], loaded: true })
  useMotherPinsStore.setState({
    ...initialMotherPins,
    keys: [],
    loaded: true,
    restartPending: new Set(),
  })
  useFocusFilterStore.setState({ ...initialFocusFilter, enabled: false, loaded: true })
  useChildActivityStore.setState({ unread: {} })
  useSessionFeatureStore.setState({
    bySessionId: { 's-1': 'f-42' },
    featureTitles: { 'f-42': 'Extração TRF4' },
    hydrated: true,
    hydrate: vi.fn().mockResolvedValue(undefined),
  })
})

// 1. Clique foca/abre a sessão.
describe('Pista — clique no card', () => {
  it('clique fora dos botões de ação abre a sessão (objeto completo do snapshot), uma vez só', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const [card] = cards()
    const actions = within(card).getByTestId('strip-chip-actions')
    const main = card.querySelector<HTMLElement>('[data-pista-card-main]')!

    for (const target of [actions, card, main, screen.getByText('pw')]) {
      openSession.mockClear()
      fireEvent.click(target)
      expect(openSession).toHaveBeenCalledTimes(1)
      expect(openSession).toHaveBeenCalledWith(h.sessions[0])
    }
  })

  // Em Projetos o expandido é passageiro: escolher recolhe, venha o clique de onde
  // vier no card. O nome fica por cima da camada do botão principal (absolute), então
  // o alvo do clique não é o botão: a regra mora no onOpen, não no alvo.
  it('em Projetos, clicar no nome do card abre a sessão e recolhe o Pista', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    usePistaStore.setState({ expanded: { projects: true, other: true } })
    setup({ context: 'projects' })
    fireEvent.click(screen.getByText('pw'))
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(usePistaStore.getState().expanded.projects).toBe(false)
  })

  it('fora de Projetos, escolher a sessão não recolhe o Pista', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup({ context: 'other' })
    fireEvent.click(screen.getByText('pw'))
    expect(openSession).toHaveBeenCalledTimes(1)
    expect(usePistaStore.getState().expanded.other).toBe(true)
  })

  it('botão de ação não abre a sessão', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    fireEvent.click(screen.getByLabelText('Encerrar o processo desta sessão'))
    fireEvent.click(screen.getByLabelText('Fixar no início do Pista'))
    expect(openSession).not.toHaveBeenCalled()
  })
})

// 2. Ações do hover: Fixar, Marcar como mãe, Encerrar (com confirmação).
describe('Pista — ações do hover', () => {
  it('Fixar, Marcar como mãe e Encerrar agem na sessão do card', () => {
    const setPinned = vi.fn().mockResolvedValue(undefined)
    useMotherPinsStore.setState({ setPinned })
    h.sessions.push(makeSession({ id: 's-a', ccSessionId: 'cc-a', name: 'a' }))
    setup()
    const [card] = cards()

    fireEvent.click(within(card).getByLabelText('Fixar no início do Pista'))
    expect(usePistaPinsStore.getState().pinnedIds).toEqual(['s-a'])

    fireEvent.click(within(card).getByTestId('mother-pin-toggle'))
    expect(setPinned).toHaveBeenCalledWith('s-a', true)

    fireEvent.click(within(card).getByLabelText('Encerrar o processo desta sessão'))
    expect(h.endSessionAsked).toHaveBeenCalledWith('s-a')
  })

  // jsdom não tem hover: trava o contrato de CSS. As ações ficam invisíveis e só
  // aparecem no hover/foco, dividindo a célula do grid com o rótulo de estado (não
  // flutuam por cima do nome nem empurram os vizinhos).
  it('as ações aparecem só no hover/foco e dividem a célula com o rótulo de estado', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const [card] = cards()
    const actions = within(card).getByTestId('strip-chip-actions')
    const state = within(card).getByTestId('pista-card-state')
    const classes = actions.className.split(/\s+/)

    expect(card.className.split(/\s+/)).toContain('group')
    expect(classes).toEqual(
      expect.arrayContaining(['invisible', 'group-hover:visible', 'group-focus-within:visible']),
    )
    expect(classes).not.toContain('absolute')
    expect(actions.parentElement).toBe(state.parentElement)
    expect(actions.parentElement!.className.split(/\s+/)).toContain('grid')
    for (const el of [actions, state]) {
      expect(el.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['col-start-1', 'row-start-1']),
      )
    }
    expect(state.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['group-hover:invisible', 'group-focus-within:invisible']),
    )
  })

  // O foco é do botão que cobre o card: o anel dele contorna o card inteiro. Em
  // repouso, contorno hairline; no hover e no foco, fill-hover em duration-fast.
  it('foco: focus-ring no card inteiro; hover e foco em fill-hover, contorno hairline', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const [card] = cards()
    const main = card.querySelector<HTMLElement>('[data-pista-card-main]')!
    expect(main.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['focus-ring', 'absolute', 'inset-0', 'rounded-card']),
    )
    expect(main).toHaveAttribute('aria-label', 'pw · Ocioso')
    expect(card.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        'rounded-card',
        'border',
        'border-hairline',
        'hover:bg-fill-hover',
        'focus-within:bg-fill-hover',
        'duration-(--duration-fast)',
      ]),
    )
    expect(card.className).not.toMatch(/material-elevated/)
  })

  // O tempo vai na 2ª linha, ao lado da última fala. A largura do card é a do flex
  // (não a do conteúdo): "agora" → "há 12min" não mexe no "+N".
  it('o tempo fica na 2ª linha, na fonte da UI com dígitos tabulares (mono só em código)', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const [card] = cards()
    const time = within(card).getByTestId('pista-card-time')
    expect(time.parentElement).toBe(within(card).getByTestId('pista-card-subtitle').parentElement)
    expect(time).toHaveClass('numeric-tabular')
    expect(time).not.toHaveClass('font-mono')
  })
})

// 3. Fixada: indicador sempre visível, fora das ações; fixadas primeiro.
describe('Pista — card fixado', () => {
  it('fixadas vêm primeiro, na ordem de fixação; o resto mantém a ordem', () => {
    h.sessions.push(named('a'), named('b'), named('c'))
    usePistaPinsStore.setState({ pinnedIds: ['c', 'b'], loaded: true })
    setup()
    expect(cardNames()).toEqual(['c', 'b', 'a'])
  })

  it('o indicador de fixado fica fora da célula das ações do hover', () => {
    h.sessions.push(named('fixa'), named('solta'))
    usePistaPinsStore.setState({ pinnedIds: ['fixa'], loaded: true })
    setup()

    const [pinned, loose] = cards().map((card) => ({
      card,
      actions: within(card).getByTestId('strip-chip-actions'),
    }))
    const unpin = within(pinned.card).getByLabelText('Desafixar do início do Pista')
    expect(unpin).toHaveAttribute('aria-pressed', 'true')
    expect(pinned.actions).not.toContainElement(unpin)
    expect(within(pinned.card).queryByLabelText('Fixar no início do Pista')).not.toBeInTheDocument()
    expect(within(loose.actions).getByLabelText('Fixar no início do Pista')).toBeInTheDocument()

    fireEvent.click(unpin)
    expect(usePistaPinsStore.getState().pinnedIds).toEqual([])
    expect(openSession).not.toHaveBeenCalled()
  })
})

// 4. Menu de contexto: Marcar/Desmarcar como mãe e, em filha, Tornar mãe.
describe('Pista — menu de contexto', () => {
  function family() {
    h.sessions.push(named('mae'), named('filha'))
    graph([node('mae'), node('filha', { hierarchyMotherId: 'mae' })])
  }

  it('sessão comum: só Marcar como mãe', () => {
    const setPinned = vi.fn().mockResolvedValue(undefined)
    useMotherPinsStore.setState({ setPinned })
    family()
    setup()
    fireEvent.contextMenu(cards()[0])
    expect(screen.queryByText('Tornar mãe')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Marcar como mãe'))
    expect(setPinned).toHaveBeenCalledWith('mae', true)
  })

  it('mãe marcada: Desmarcar como mãe', () => {
    const setPinned = vi.fn().mockResolvedValue(undefined)
    useMotherPinsStore.setState({ keys: ['cc-mae'], setPinned })
    family()
    setup()
    fireEvent.contextMenu(cards()[0])
    fireEvent.click(screen.getByText('Desmarcar como mãe'))
    expect(setPinned).toHaveBeenCalledWith('mae', false)
  })

  it('filha: Tornar mãe promove quando ficar ociosa', () => {
    const promote = vi.fn().mockResolvedValue(undefined)
    useMotherPinsStore.setState({ promote })
    family()
    setup()
    fireEvent.contextMenu(cards()[1])
    fireEvent.click(screen.getByText('Tornar mãe'))
    expect(promote).toHaveBeenCalledWith('filha', 'when-idle')
  })

  it('filha com reinício pendente: Tornar mãe desabilitado', () => {
    useMotherPinsStore.setState({ restartPending: new Set(['filha']) })
    family()
    setup()
    fireEvent.contextMenu(cards()[1])
    expect(
      screen.getByText('Tornar mãe (reinicia ao fim do turno)').closest('button'),
    ).toBeDisabled()
  })
})

// 5. Tooltip: status · tempo relativo + prévia do lastText; tick de 5s.
describe('Pista — tooltip e tempo', () => {
  afterEach(() => vi.useRealTimers())

  it('mostra status, tempo e prévia; o tempo anda sozinho', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'))
    h.sessions.push(
      makeSession({
        status: 'waiting',
        lastActivityAt: Date.now() - 10 * 60_000,
        lastText: 'Posso   aplicar\n o plano?',
      }),
    )
    setup()
    const [card] = cards()
    expect(card.title).toBe('aguardando você · há 10min\nPosso aplicar o plano?')
    expect(within(card).getByTestId('pista-card-time')).toHaveTextContent('há 10min')

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(card.title).toBe('aguardando você · há 11min\nPosso aplicar o plano?')
    expect(within(card).getByTestId('pista-card-time')).toHaveTextContent('há 11min')
  })
})

// 6. Rótulo de estado em texto (nunca só cor): barra de 3px + rótulo, sem glifo.
describe('Pista — estado do card', () => {
  it('aguardando: "Sua vez" na cor; sem ponto, spinner nem animação contínua', () => {
    h.sessions.push(makeSession({ status: 'waiting' }))
    setup()
    const [card] = cards()
    expect(card.dataset.waiting).toBe('true')
    const state = within(card).getByTestId('pista-card-state')
    expect(state).toHaveTextContent(/^Sua vez$/)
    expect(state).toHaveClass('text-caption', 'text-flag-attention')
    expect(card.querySelector('.pw-pulse, .animate-spin, .animate-pulse')).toBeNull()
    // Montou já esperando: sem pulso (abrir o app não pisca o Pista inteiro).
    expect(within(card).queryByTestId('pista-turn-pulse')).not.toBeInTheDocument()
  })

  it('trabalhando e iniciando: "Andando" em text-dim, sem spinner nem ponto do projeto', () => {
    h.sessions.push(
      named('w', { status: 'working', projectColor: 'var(--color-info)' }),
      named('s', { status: 'starting' }),
    )
    setup()
    for (const card of cards()) {
      expect(card.querySelector('.animate-spin')).toBeNull()
      expect(within(card).queryByTestId('tab-project-dot')).not.toBeInTheDocument()
      const state = within(card).getByTestId('pista-card-state')
      expect(state).toHaveTextContent(/^Andando$/)
      expect(state).toHaveClass('text-text-dim')
    }
  })

  it('ocioso: "Ocioso" em text-dim', () => {
    h.sessions.push(makeSession({ status: 'idle' }))
    setup()
    const state = within(cards()[0]).getByTestId('pista-card-state')
    expect(state).toHaveTextContent(/^Ocioso$/)
    expect(state).toHaveClass('text-text-dim')
  })

  it('virar "Sua vez" dá um pulso só, sem loop', () => {
    h.sessions.push(makeSession({ status: 'working' }))
    const { rerender } = setup()
    expect(screen.queryByTestId('pista-turn-pulse')).not.toBeInTheDocument()

    h.sessions = [makeSession({ status: 'waiting' })]
    rerender(<PistaDock context="other" onOpenSwitcher={() => {}} onNewSession={() => {}} />)
    expect(screen.getByTestId('pista-turn-pulse')).toHaveClass('pista-turn')
    const rule = /\.pista-turn \{\s*animation: ([^;]*);/.exec(readFileSync('src/index.css', 'utf8'))
    expect(rule?.[1]).toContain('var(--duration-slow)')
    expect(rule?.[1]).not.toMatch(/infinite|\d+m?s\b/)
  })

  it('2ª linha sem fala: o projeto, ou o repo quando o projeto repete o nome', () => {
    h.sessions.push(makeSession(), named('pitwall', { projectName: 'pitwall' }))
    setup()
    const [a, b] = cards()
    expect(within(a).getByTestId('pista-card-subtitle')).toHaveTextContent(/^pitwall$/)
    expect(within(b).getByTestId('pista-card-subtitle')).toHaveTextContent(/^claude-manager$/)
  })

  it('2ª linha: a última fala vem primeiro, numa linha só', () => {
    h.sessions.push(makeSession({ lastText: '- Rodando a suíte\nde testes' }))
    setup()
    expect(within(cards()[0]).getByTestId('pista-card-subtitle')).toHaveTextContent(
      /^Rodando a suíte$/,
    )
  })

  it('nada além do nome: o card fica com uma linha (o tempo segue no tooltip)', () => {
    h.sessions.push(
      named('demo-api', {
        projectName: 'demo-api',
        repo: { id: 'r2', label: 'demo-api', path: '/r2' },
      } as Partial<LiveSessionInfo>),
    )
    setup()
    const [card] = cards()
    expect(within(card).queryByTestId('pista-card-subtitle')).not.toBeInTheDocument()
    expect(within(card).queryByTestId('pista-card-time')).not.toBeInTheDocument()
    expect(card.title).toMatch(/^ocioso · /)
  })
})

// 7. Badges: filha recuada, coroa, "↳ mãe", provider, marca da feature.
describe('Pista — badges', () => {
  it('marca da feature navega sem focar a sessão', () => {
    h.sessions.push(makeSession())
    setup()
    const chip = screen.getByTestId('session-feature-chip')
    fireEvent.mouseDown(chip)
    fireEvent.click(chip)
    expect(h.navigateToFeature).toHaveBeenCalledWith('f-42')
    expect(openSession).not.toHaveBeenCalled()
  })

  it('sessão sem feature não ganha marca', () => {
    h.sessions.push(makeSession({ id: 's-solta' }))
    setup()
    expect(screen.queryByTestId('session-feature-chip')).not.toBeInTheDocument()
  })

  it('filha logo depois da mãe vem recuada, sem o "↳ mãe"; mãe marcada leva a coroa', () => {
    h.sessions.push(named('mae'), named('filha'))
    graph([node('mae', { title: 'mae' }), node('filha', { hierarchyMotherId: 'mae' })])
    useMotherPinsStore.setState({ keys: ['cc-mae'] })
    setup()
    const [mae, filha] = cards()
    expect(within(mae).getByLabelText('Mãe')).toBeInTheDocument()
    expect(within(filha).getByTestId('tab-child-nested')).toBeInTheDocument()
    expect(within(filha).queryByTestId('tab-mother-chip')).not.toBeInTheDocument()
  })

  it('filha com a mãe fora do Pista mostra "↳ mãe"', () => {
    h.sessions.push(named('filha'))
    graph([node('mae', { title: 'lider' }), node('filha', { hierarchyMotherId: 'mae' })])
    setup()
    expect(screen.getByTestId('tab-mother-chip')).toHaveTextContent('↳ lider')
  })

  it('sessão Codex ganha o badge do provider', () => {
    h.sessions.push(makeSession({ provider: 'codex' }))
    setup()
    expect(screen.getByTestId('provider-badge')).toHaveAttribute('data-provider', 'codex')
  })
})

// 8. Focado / aberto / fechado.
describe('Pista — aba focada, aberta e fechada', () => {
  it('distingue as três', () => {
    h.sessions.push(named('focada'), named('aberta'), named('fechada'))
    setup({
      panes: [
        { paneId: 'p1', id: 'focada', ccSessionId: 'cc-focada' },
        { paneId: 'p2', id: 'aberta', ccSessionId: 'cc-aberta' },
      ],
      activePaneId: 'p1',
    })
    const [focada, aberta, fechada] = cards()
    expect(focada.dataset.focused).toBe('true')
    expect(focada).toHaveClass('material-elevated', 'shadow-elevation-1')
    for (const card of [aberta, fechada]) expect(card).toHaveClass('border', 'border-hairline')
    expect(aberta.dataset.open).toBe('true')
    expect(aberta.dataset.focused).toBeUndefined()
    expect(fechada.dataset.open).toBeUndefined()
    expect(fechada.className).toContain('text-text-dim')
  })

  // No app o focusPaneId é um pedido de foco: o AppShell o consome e limpa no
  // mesmo tick (clearFocusPane). Quem diz qual aba está em foco é o painel ativo
  // do dockview; com o pedido sozinho, nenhum card fica destacado.
  it('segue o painel ativo do dockview, não o pedido de foco', () => {
    h.sessions.push(named('a'), named('b'))
    const panes = [
      { paneId: 'p1', id: 'a', ccSessionId: 'cc-a' },
      { paneId: 'p2', id: 'b', ccSessionId: 'cc-b' },
    ]
    const { rerender } = setup({ panes, focusPaneId: 'p1' })
    expect(cards().filter((c) => c.dataset.focused === 'true')).toHaveLength(0)
    const dock = (active: string) => (
      <PistaDock context="other" onOpenSwitcher={() => {}} onNewSession={() => {}} activePaneId={active} />
    )
    rerender(dock('p1'))
    expect(cards()[0].dataset.focused).toBe('true')
    rerender(dock('p2'))
    expect(cards()[0].dataset.focused).toBeUndefined()
    expect(cards()[1].dataset.focused).toBe('true')
  })

  // Produtor real: o dockview troca o painel ativo, o onDidActivePanelChange
  // passa por activePaneIdOf (o mesmo do AppShell) e o Pista acompanha.
  it('acompanha a troca de painel ativo do dockview de verdade', async () => {
    h.sessions.push(named('a'), named('b'))
    setup({
      panes: [
        { paneId: 'p1', id: 'a', ccSessionId: 'cc-a' },
        { paneId: 'p2', id: 'b', ccSessionId: 'cc-b' },
      ],
    })
    let api: DockviewApi | null = null
    function Harness() {
      const [active, setActive] = useState<string | null>(null)
      return (
        <>
          <div style={{ width: 800, height: 400 }}>
            <DockviewReact
              components={{ pane: () => <div /> }}
              onReady={(e) => {
                api = e.api
                e.api.onDidActivePanelChange(() => setActive(activePaneIdOf(e.api)))
                e.api.addPanel({ id: 'p1', component: 'pane' })
                e.api.addPanel({ id: 'p2', component: 'pane' })
              }}
            />
          </div>
          <PistaDock context="other" onOpenSwitcher={() => {}} onNewSession={() => {}} activePaneId={active} />
        </>
      )
    }
    cleanup() // setup() já montou um Pista; o do harness é o único que conta
    render(<Harness />)
    const focusedNames = () =>
      cards()
        .filter((c) => c.dataset.focused === 'true')
        .map((c) => c.querySelector('.truncate')?.textContent)
    // addPanel ativa o último painel criado.
    await waitFor(() => expect(focusedNames()).toEqual(['b']))
    act(() => api!.getPanel('p1')!.api.setActive())
    expect(focusedNames()).toEqual(['a'])
    act(() => api!.getPanel('p2')!.api.setActive())
    expect(focusedNames()).toEqual(['b'])
  })

  it('o AppShell passa ao Pista o painel ativo, lido por activePaneIdOf', () => {
    const src = readFileSync('src/app/AppShell.tsx', 'utf8')
    expect(src).toContain('const id = activePaneIdOf(event.api)')
    expect(src).toContain('activePaneId={activePanelId}')
  })
})

// 9. Mães marcadas antes do resto, fechadas por um divisor; filhas sob a mãe. O
// controle de "Mães" é um só, o filtro do menu "⋯"; a coroa fica só no nome.
describe('Pista — mães e filhas', () => {
  it('filha logo depois da mãe; mães marcadas antes do resto, com divisor e coroa só no nome', () => {
    h.sessions.push(named('filha'), named('outra'), named('mae'))
    graph([node('mae'), node('outra'), node('filha', { hierarchyMotherId: 'mae' })])
    useMotherPinsStore.setState({ keys: ['cc-mae'] })
    setup()
    expect(cardNames()).toEqual(['mae', 'filha', 'outra'])
    expect(cards()[1].dataset.depth).toBe('1')
    expect(cards()[0].dataset.pinnedMother).toBe('true')
    expect(screen.getAllByTestId('pista-mothers-divider')).toHaveLength(1)
    expect(screen.queryByTestId('strip-mothers-section')).not.toBeInTheDocument()
    const track = screen.getByTestId('session-strip-scroll')
    expect(within(track).queryByText('Mães')).not.toBeInTheDocument()
    expect(within(track).getAllByLabelText('Mãe')).toHaveLength(1)
    expect(within(cards()[0]).getByLabelText('Mãe')).toBeInTheDocument()
  })

  it('sem mãe marcada não há seção nem divisor', () => {
    h.sessions.push(named('a'))
    setup()
    expect(screen.queryByTestId('strip-mothers-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pista-mothers-divider')).not.toBeInTheDocument()
  })
})

// 9b. Ordem, montada pelo modelo real (usePistaModel → orderPista): quem pede
// ação, as fixadas, as mães marcadas e o resto. Quem pede ação só vai para o "+N"
// quando há mais pedidos do que cabem.
describe('Pista — ordem', () => {
  let restore = () => {}
  afterEach(() => restore())

  const order = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-strip-chip], [data-testid="strip-background-children"]',
      ),
    ].map((c) =>
      c.dataset.testid === 'strip-background-children'
        ? '2º plano'
        : (c.querySelector('.truncate')?.textContent ?? ''),
    )

  it('sua vez primeiro, depois fixadas, depois mães, depois o resto', () => {
    h.sessions.push(
      named('resto'),
      named('mae'),
      named('fixada'),
      named('espera', { status: 'waiting' }),
      named('filha'),
      named('filha-espera', { status: 'waiting' }),
    )
    graph([
      node('mae', { title: 'mae' }),
      node('filha', { hierarchyMotherId: 'mae' }),
      node('filha-espera', { hierarchyMotherId: 'mae' }),
    ])
    usePistaPinsStore.setState({ pinnedIds: ['fixada'], loaded: true })
    useMotherPinsStore.setState({ keys: ['cc-mae'] })
    setup()

    expect(cardNames()).toEqual(['espera', 'filha-espera', 'fixada', 'mae', 'filha', 'resto'])
    // A filha que pede ação sai de baixo da mãe e leva o "↳ mãe"; a quieta fica recuada.
    const byName = (name: string) => cards()[cardNames().indexOf(name)]
    expect(byName('filha-espera').dataset.depth).toBeUndefined()
    expect(within(byName('filha-espera')).getByTestId('tab-mother-chip')).toHaveTextContent('↳ mae')
    expect(byName('filha').dataset.depth).toBe('1')
    // O divisor fecha as mães marcadas, antes do resto.
    const divider = screen.getByTestId('pista-mothers-divider')
    expect(divider.nextElementSibling).toContainElement(byName('resto'))
  })

  it('ninguém pedindo ação: a ordem de chegada, sem pular', () => {
    h.sessions.push(named('a', { status: 'working' }), named('b'), named('c', { status: 'starting' }))
    setup()
    expect(cardNames()).toEqual(['a', 'b', 'c'])
  })

  it('quem pede ação fica na faixa enquanto houver lugar; o "+N" leva o resto, sem cor de atenção', () => {
    restore = stubLines({ chips: [0, 0, 1] })
    h.sessions.push(named('a'), named('b'), named('espera', { status: 'waiting' }))
    setup()
    const [first] = cards()
    expect(cardNames()[0]).toBe('espera')
    expect(first.dataset.clippedHidden).toBeUndefined()
    const more = screen.getByTestId('session-strip-more')
    expect(more).toHaveTextContent('+1')
    expect(more.dataset.waiting).toBeUndefined()
  })

  it('mãe com filha sem aba pedindo ação anda para a frente, com o chip agregado', () => {
    h.sessions.push(named('outra'), named('mae'))
    h.background.push(named('helena-auth', { status: 'waiting' }))
    graph([node('outra'), node('mae'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()
    expect(order()).toEqual(['mae', '2º plano', 'outra'])
  })

  it('órfã pedindo ação: o chip das órfãs vem no começo; quieta, no fim', () => {
    h.sessions.push(named('a'))
    h.background.push(named('helena-auth', { status: 'waiting' }))
    graph([node('a'), node('helena-auth', { hierarchyMotherId: 'sumida' })])
    const { unmount } = setup()
    expect(order()).toEqual(['2º plano', 'a'])
    unmount()

    h.background[0] = named('helena-auth')
    setup()
    expect(order()).toEqual(['a', '2º plano'])
  })
})

// 10. Filhas em segundo plano.
describe('Pista — filhas em segundo plano', () => {
  const order = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-strip-chip], [data-testid="strip-background-children"]',
      ),
    ].map((c) =>
      c.dataset.testid === 'strip-background-children'
        ? '2º plano'
        : (c.querySelector('.truncate')?.textContent ?? ''),
    )

  it('chip agregado logo depois da mãe; o item do menu abre a aba da filha', () => {
    h.sessions.push(named('mae'), named('outra'))
    h.background.push(named('helena-auth', { status: 'waiting' }))
    graph([node('mae'), node('outra'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()

    const chip = screen.getByTestId('strip-background-children')
    expect(chip).toHaveTextContent('↳ 1 em 2º plano')
    expect(chip.dataset.waiting).toBe('true')
    expect(screen.getByTestId('pista-count')).toHaveTextContent(/^02$/)
    expect(screen.getByTestId('pista-toggle')).toHaveAccessibleName(/2 sessões e 1 em segundo plano/)
    expect(order()).toEqual(['mae', '2º plano', 'outra'])

    fireEvent.click(chip)
    fireEvent.click(screen.getByText('helena-auth · aguardando você'))
    expect(openSession).toHaveBeenCalledWith(h.background[0])
  })

  it('filtro de foco ligado: o chip conta só as sem aba, o "+N" só as com aba', () => {
    h.sessions.push(named('mae'), named('com-aba'))
    h.background.push(named('helena-auth'))
    graph([
      node('mae'),
      node('com-aba', { hierarchyMotherId: 'mae' }),
      node('helena-auth', { hierarchyMotherId: 'mae' }),
    ])
    useFocusFilterStore.setState({ enabled: true })
    setup()

    expect(order()).toEqual(['mae', '2º plano'])
    const chip = screen.getByTestId('strip-background-children')
    expect(chip).toHaveTextContent('↳ 1 em 2º plano')
    expect(chip.dataset.waiting).toBeUndefined()
    openMenu()
    expect(screen.getByTestId('session-strip-focus-toggle')).toHaveTextContent('+1')
  })

  it('mãe fora do Pista: o grupo órfão fica no fim, mesmo sem nenhum card', () => {
    h.background.push(named('helena-auth'))
    graph([node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()
    expect(screen.getByTestId('strip-background-children')).toHaveTextContent('↳ 1 em 2º plano')
    expect(screen.queryByText(/Nenhuma sessão viva/)).not.toBeInTheDocument()
  })

  it('sem filha em segundo plano não há chip', () => {
    h.sessions.push(named('mae'))
    graph([node('mae')])
    setup()
    expect(screen.queryByTestId('strip-background-children')).not.toBeInTheDocument()
  })

  describe('não lida', () => {
    const family = () => {
      h.sessions.push(named('mae'))
      h.background.push(named('helena-auth'), named('caio-db'))
      graph([
        node('mae'),
        node('helena-auth', { hierarchyMotherId: 'mae' }),
        node('caio-db', { hierarchyMotherId: 'mae' }),
      ])
    }

    it('mensagem da mãe: ponto no chip agregado e no item daquela filha', () => {
      useChildActivityStore.setState({ unread: { 'caio-db': 'message' } })
      family()
      setup()

      const chip = screen.getByTestId('strip-background-children')
      expect(within(chip).getByTestId('strip-background-unread')).toBeInTheDocument()
      expect(chip.title).toContain('1 com novidade que você não viu')

      fireEvent.click(chip)
      const item = screen.getByText('● caio-db · ocioso')
      expect(item.closest('button')).toHaveAttribute(
        'title',
        'a mãe mandou mensagem e você ainda não abriu a aba',
      )
      expect(screen.getByText('helena-auth · ocioso')).toBeInTheDocument()
      fireEvent.click(item)
      expect(openSession).toHaveBeenCalledWith(h.background[1])
    })

    it('sem marca nas filhas deste chip não há ponto', () => {
      useChildActivityStore.setState({ unread: { 'filha-de-outra-mae': 'message' } })
      family()
      setup()
      const chip = screen.getByTestId('strip-background-children')
      expect(within(chip).queryByTestId('strip-background-unread')).not.toBeInTheDocument()
      expect(chip.title).not.toContain('novidade')
    })
  })
})

// jsdom não tem layout: o Pista mede pelos retângulos dados aqui. A faixa tem 64px
// de altura; cada item diz a linha em que caiu (0 = na faixa; 1 = desceu). Sem
// número (fora da lista), o item fica sem layout, como no jsdom puro.
function stubLines(lines: { chips: number[]; background?: number[] }) {
  const box = (top: number, bottom: number) =>
    ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top }) as DOMRect
  const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === 'session-strip-scroll') return box(0, 64)
    const at = (list: number[] | undefined, selector: string) =>
      list?.[[...document.querySelectorAll(selector)].indexOf(this)]
    const line =
      at(lines.chips, '[data-strip-chip]') ??
      at(lines.background, '[data-testid="strip-background-children"]')
    return line === undefined ? box(0, 0) : box(line * 128, line * 128 + 64)
  })
  return () => spy.mockRestore()
}

// 11 e 12. Transbordo: só itens inteiros na faixa; o que desceu de linha vira "+N".
describe('Pista — transbordando', () => {
  let restore = () => {}
  afterEach(() => restore())

  it('sem rolagem: a faixa quebra linha e recorta o que desceu', () => {
    h.sessions.push(named('a'))
    setup()
    const track = screen.getByTestId('session-strip-scroll')
    expect(track.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['flex-wrap', 'overflow-clip']),
    )
    expect(track.className).not.toMatch(/overflow-(x-)?(auto|scroll)/)
    expect(track.style.maskImage ?? '').toBe('')
  })

  it('"+N" conta os cards que desceram de linha e abre o seletor', () => {
    restore = stubLines({ chips: [0, 0, 1] })
    h.sessions.push(named('a'), named('b'), named('c'))
    const onOpenSwitcher = vi.fn()
    setup({ onOpenSwitcher })
    const more = screen.getByTestId('session-strip-more')
    expect(more).toHaveTextContent('+1')
    expect(more).toHaveClass('size-g8', 'rounded-control')
    fireEvent.click(more)
    expect(onOpenSwitcher).toHaveBeenCalledTimes(1)
  })

  it('tudo na faixa: sem "+N"', () => {
    restore = stubLines({ chips: [0, 0] })
    h.sessions.push(named('a'), named('b'))
    setup()
    expect(screen.queryByTestId('session-strip-more')).not.toBeInTheDocument()
  })

  // A medição (getBoundingClientRect na faixa) roda só no callback do observer ou
  // num rAF, quando muda a forma da faixa. Cada push de sessões traz objetos
  // novos: com os mesmos ids na mesma ordem, nada é medido de novo.
  it('re-render com a mesma lista (objetos novos, mesmos ids e ordem) não re-mede; lista nova, sim', async () => {
    let measures = 0
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.dataset.testid === 'session-strip-scroll') measures++
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } as DOMRect
    })
    restore = () => spy.mockRestore()
    h.sessions.push(named('a'), named('b'))
    const { rerender } = setup()
    // Montagem: a 1ª observação do observer mede; o rAF agendado mede uma vez.
    expect(measures).toBeGreaterThan(0)
    await act(nextFrame)
    const settled = measures
    const dock = () => <PistaDock context="other" onOpenSwitcher={() => {}} onNewSession={() => {}} />

    h.sessions = [named('a'), named('b')]
    rerender(dock())
    await act(nextFrame)
    expect(measures).toBe(settled)

    h.sessions = [named('a'), named('b'), named('c')]
    rerender(dock())
    await act(nextFrame)
    expect(measures).toBeGreaterThan(settled)
  })

  // O card de baixo continua no layout (é a quebra de linha que o tira da vista):
  // sem visibility: hidden, mas inerte, para o Tab e o clique não acharem ele.
  it('card fora da faixa: inerte e fora do leitor de tela, sem visibility: hidden', () => {
    restore = stubLines({ chips: [0, 1] })
    h.sessions.push(named('a'), named('b'))
    setup()
    const [shown, out] = cards()
    expect(shown.dataset.clippedHidden).toBeUndefined()
    expect(shown).not.toHaveAttribute('inert')
    expect(out.dataset.clippedHidden).toBe('true')
    expect(out).toHaveAttribute('inert')
    expect(out).toHaveAttribute('aria-hidden', 'true')
    expect(out.style.visibility).toBe('')
  })

  it('mãe fora da faixa: o chip agregado desce junto e as filhas entram no "+N"', () => {
    restore = stubLines({ chips: [0, 1], background: [1] })
    h.sessions.push(named('outra'), named('mae'))
    h.background.push(named('helena-auth'))
    graph([node('outra'), node('mae'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()

    const chip = screen.getByTestId('strip-background-children')
    expect(chip.dataset.clippedHidden).toBe('true')
    expect(chip.closest('[inert]')).not.toBeNull()
    // A mãe e a filha que desceu com o chip agregado.
    expect(screen.getByTestId('session-strip-more')).toHaveTextContent('+2')
  })

  it('chip agregado fora com a mãe na faixa: só as filhas entram no "+N"', () => {
    restore = stubLines({ chips: [0], background: [1] })
    h.sessions.push(named('mae'))
    h.background.push(named('helena-auth'), named('caio-db'))
    graph([
      node('mae'),
      node('helena-auth', { hierarchyMotherId: 'mae' }),
      node('caio-db', { hierarchyMotherId: 'mae' }),
    ])
    setup()
    expect(cards()[0].dataset.clippedHidden).toBeUndefined()
    expect(screen.getByTestId('session-strip-more')).toHaveTextContent('+2')
  })

  // Quem pede ação vem na frente: só desce de linha quando há mais pedidos do que
  // cabem, e aí o "+N" fica na cor de atenção.
  it('mais pedidos do que cabem: o "+N" avisa', () => {
    restore = stubLines({ chips: [0, 1] })
    h.sessions.push(named('a', { status: 'waiting' }), named('b', { status: 'waiting' }))
    setup()
    const more = screen.getByTestId('session-strip-more')
    expect(more.dataset.waiting).toBe('true')
    expect(more).toHaveClass('text-flag-attention')
    expect(more.getAttribute('aria-label')).toContain('aguardando você')
  })

  it('filha aguardando num chip agregado fora: o "+N" avisa', () => {
    restore = stubLines({ chips: [0], background: [1] })
    h.sessions.push(named('mae'))
    h.background.push(named('helena-auth', { status: 'waiting' }))
    graph([node('mae'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()
    expect(screen.getByTestId('session-strip-more').dataset.waiting).toBe('true')
  })

  it('aguardando na faixa: o "+N" não avisa', () => {
    restore = stubLines({ chips: [0, 1] })
    h.sessions.push(named('a', { status: 'waiting' }), named('b'))
    setup()
    const more = screen.getByTestId('session-strip-more')
    expect(more.dataset.waiting).toBeUndefined()
    expect(more).toHaveClass('text-text-dim')
  })

  it('o cluster da direita tem só "+N" e "+"', () => {
    restore = stubLines({ chips: [0, 1] })
    h.sessions.push(named('a'), named('b'))
    setup()
    const cluster = screen.getByTestId('pista-new-session').parentElement!
    expect([...cluster.children].map((c) => (c as HTMLElement).dataset.testid)).toEqual([
      'session-strip-more',
      'pista-new-session',
    ])
  })
})

// 13. Filtro "só mães + quem precisa de você" (no menu "⋯").
describe('Pista — filtro de foco', () => {
  function family() {
    h.sessions.push(named('mae'), named('quieta'), named('fixada'), named('pede'))
    graph([
      node('mae'),
      node('quieta', { hierarchyMotherId: 'mae' }),
      node('fixada', { hierarchyMotherId: 'mae' }),
      node('pede', { hierarchyMotherId: 'mae', attentionReason: 'question' }),
    ])
  }

  it('ligado: filha quieta sai e vira "+N"; fixada e quem pede ficam', () => {
    family()
    usePistaPinsStore.setState({ pinnedIds: ['fixada'], loaded: true })
    useFocusFilterStore.setState({ enabled: true })
    setup()
    expect(cardNames()).not.toContain('quieta')
    expect(cardNames()).toEqual(expect.arrayContaining(['mae', 'fixada', 'pede']))
    openMenu()
    const toggle = screen.getByTestId('session-strip-focus-toggle')
    expect(toggle).toHaveTextContent('+1')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
  })

  it('a filha com a aba focada fica mesmo quieta', () => {
    family()
    useFocusFilterStore.setState({ enabled: true })
    setup({ panes: [{ paneId: 'p1', id: 'quieta', ccSessionId: 'cc-quieta' }], focusPaneId: 'p1' })
    expect(cardNames()).toContain('quieta')
  })

  it('clicar alterna o filtro e fecha o menu', () => {
    const setEnabled = vi.fn().mockResolvedValue(undefined)
    useFocusFilterStore.setState({ enabled: true, setEnabled })
    h.sessions.push(named('a'))
    setup()
    expect(screen.queryByTestId('session-strip-focus-toggle')).not.toBeInTheDocument()
    openMenu()
    fireEvent.click(screen.getByTestId('session-strip-focus-toggle'))
    expect(setEnabled).toHaveBeenCalledWith(false)
    expect(screen.queryByTestId('session-strip-focus-toggle')).not.toBeInTheDocument()
  })
})

// 14. Seletor com a contagem de quem aguarda (no menu "⋯", que leva um ponto).
describe('Pista — botão do seletor', () => {
  it('mora no menu "⋯": mostra quantas aguardam, abre o seletor e fecha o menu', () => {
    h.waitingCount.value = 3
    h.sessions.push(named('a'))
    const onOpenSwitcher = vi.fn()
    setup({ onOpenSwitcher })
    expect(screen.queryByTestId('pista-open-switcher')).not.toBeInTheDocument()
    openMenu()
    const button = screen.getByTestId('pista-open-switcher')
    expect(within(button).getByTestId('pista-waiting-badge')).toHaveTextContent('3')
    expect(button.title).toBe('Abrir seletor de sessões · 3 aguardando você')
    fireEvent.click(button)
    expect(onOpenSwitcher).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('pista-open-switcher')).not.toBeInTheDocument()
  })

  it('alguém aguardando: o "⋯" leva um ponto', () => {
    h.waitingCount.value = 1
    h.sessions.push(named('a'))
    setup()
    const trigger = screen.getByTestId('pista-menu')
    expect(within(trigger).getByTestId('pista-menu-attention')).toBeInTheDocument()
    expect(trigger.title).toBe('Opções do Pista · 1 aguardando você')
  })

  it('ninguém aguardando: sem ponto nem badge', () => {
    h.sessions.push(named('a'))
    setup()
    expect(screen.queryByTestId('pista-menu-attention')).not.toBeInTheDocument()
    openMenu()
    expect(screen.queryByTestId('pista-waiting-badge')).not.toBeInTheDocument()
  })
})

// 15. Vazio; encerradas saem; pins de sessões mortas são podados.
describe('Pista — vazio e higiene', () => {
  it('sem sessão viva: o convite a abrir um repo', () => {
    setup()
    expect(screen.getByText('Nenhuma sessão viva — clique num repo.')).toBeInTheDocument()
    expect(screen.queryByTestId('session-strip-scroll')).not.toBeInTheDocument()
  })

  it('encerrada não ganha card', () => {
    h.sessions.push(named('viva'), named('morta', { status: 'ended' }))
    setup()
    expect(cardNames()).toEqual(['viva'])
  })

  it('poda os pins contra todas as vivas, inclusive as sem aba', () => {
    const prune = vi.fn().mockResolvedValue(undefined)
    usePistaPinsStore.setState({ pinnedIds: ['a', 'sumiu'], loaded: true, prune })
    h.sessions.push(named('a'))
    h.background.push(named('bg'))
    setup()
    expect(prune).toHaveBeenCalled()
    const [liveIds] = prune.mock.calls[0] as [ReadonlySet<string>]
    expect([...liveIds].sort()).toEqual(['a', 'bg'])
  })
})

// O dock em si: posição, cabeçalho, densidade por contexto, motion, Ctrl+J, "+".
describe('Pista — dock', () => {
  // O slot do AppShell mede só a reserva (a caixa do recolhido); o painel é
  // absoluto, ancorado embaixo, e expandido cresce por cima do conteúdo. O recuo
  // g3 é o mesmo do conteúdo da toolbar (pl-g3 no TitleBar).
  it('reserva só a altura do recolhido; o painel flutua por cima, ancorado embaixo, no recuo da toolbar', () => {
    h.sessions.push(named('a'))
    setup()
    const dock = screen.getByTestId('pista-dock')
    const reserve = dock.parentElement!
    expect(reserve).toHaveClass('relative', 'mx-g3', 'mb-g3', 'pt-g2')
    const sizer = reserve.firstElementChild!
    expect(sizer).toHaveAttribute('aria-hidden', 'true')
    expect(sizer).toHaveClass('invisible', 'box-content', 'h-g8', 'border', 'p-g2')
    expect(dock).toHaveClass('absolute', 'inset-x-0', 'bottom-0')

    const surface = dock.querySelector('[data-pista-surface]')!
    expect(surface).toHaveClass(
      'absolute',
      'inset-0',
      'origin-bottom',
      'rounded-panel',
      'material-floating',
      'shadow-elevation-3',
    )
    const content = dock.querySelector('[data-pista-content]')!
    expect(content).toHaveClass('relative', 'border', 'p-g2')
    expect(content).toContainElement(screen.getByTestId('session-strip-scroll'))

    expect(readFileSync('src/features/titlebar/TitleBar.tsx', 'utf8')).toMatch(
      /<header[^>]*className="[^"]*\bpl-g3\b/,
    )
  })

  it('na área de terminais nasce recolhido; fora dela, expandido', () => {
    h.sessions.push(named('a'))
    const { unmount } = setup({ context: 'projects' })
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
    expect(screen.getByTestId('pista-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('pista-toggle').title).toBe('Expandir o Pista (Ctrl+J)')
    unmount()

    setup({ context: 'other' })
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
    expect(screen.getByTestId('pista-toggle').title).toBe('Recolher o Pista (Ctrl+J)')
  })

  it('cabeçalho: "Pista" + contador numa linha, e é ele o botão de alternar', () => {
    h.sessions.push(named('a'), named('b'), named('c'), named('d'))
    setup()
    const header = screen.getByTestId('pista-toggle')
    expect(header).toHaveTextContent(/^Pista04$/)
    expect(header).toHaveAccessibleName('Recolher o Pista · 4 sessões')
    expect(within(header).getByText('Pista')).toHaveClass('text-label', 'font-semibold')
    expect(within(header).getByTestId('pista-count')).toHaveClass(
      'text-label',
      'numeric-tabular',
      'text-text-dim',
    )
    expect(header.title).toContain('Ctrl+J')
  })

  it('o menu "⋯" traz a dica do atalho e também alterna', () => {
    h.sessions.push(named('a'))
    setup({ context: 'projects' })
    openMenu()
    const row = screen.getByTestId('pista-menu-toggle')
    expect(row).toHaveTextContent('Expandir o Pista')
    expect(row).toHaveTextContent('Ctrl+J')
    // Itens em text-ui, numa linha de altura g8, encostados: o passo do menu é g8.
    for (const id of ['session-strip-focus-toggle', 'pista-open-switcher', 'pista-menu-toggle']) {
      expect(screen.getByTestId(id)).toHaveClass('h-g8', 'text-ui', 'hover:bg-fill-hover')
    }
    expect(row.parentElement!.className).not.toMatch(/\bgap-/)
    fireEvent.click(row)
    expect(usePistaStore.getState().expanded.projects).toBe(true)
  })

  it('o botão alterna e persiste o estado do contexto', () => {
    h.sessions.push(named('a'))
    setup({ context: 'projects' })
    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(usePistaStore.getState().expanded.projects).toBe(true)
    expect(h.prefsSet).toHaveBeenCalledWith('pista.expanded.projects', true)
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
  })

  it('"+" pede nova sessão, recolhido ou expandido', () => {
    const onNewSession = vi.fn()
    const { unmount } = setup({ onNewSession, context: 'projects' })
    fireEvent.click(screen.getByTestId('pista-new-session'))
    unmount()
    setup({ onNewSession })
    const plus = screen.getByTestId('pista-new-session')
    expect(plus).toHaveClass('size-g8', 'rounded-control')
    fireEvent.click(plus)
    expect(onNewSession).toHaveBeenCalledTimes(2)
  })

  it('recolhido: chips de uma linha, sem tempo e com o nome sempre à mostra', () => {
    h.sessions.push(makeSession({ name: 'pw', lastText: 'Rodando os testes' }))
    setup({ context: 'projects' })
    const [chip] = cards()
    expect(chip).toHaveClass('h-g8', 'rounded-control', 'px-g3')
    expect(within(chip).getByText('pw')).toBeInTheDocument()
    expect(within(chip).getByTestId('pista-card-state')).toHaveTextContent('Ocioso')
    expect(within(chip).queryByTestId('pista-card-time')).not.toBeInTheDocument()
    expect(within(chip).queryByTestId('pista-card-subtitle')).not.toBeInTheDocument()
  })

  it('expandido: cards com largura de flex entre min e max, gap-g3 entre eles', () => {
    h.sessions.push(named('a'))
    setup()
    const [card] = cards()
    const item = screen.getByTestId('session-strip-scroll').querySelector(':scope > div')!
    expect(item).toContainElement(card)
    expect(item).toHaveClass('flex-1', 'min-w-pista-card-min', 'max-w-pista-card-max')
    expect(screen.getByTestId('session-strip-scroll')).toHaveClass('gap-x-g3')
    expect(card).toHaveClass('h-g16', 'rounded-card', 'px-g3')
  })

  // jsdom não tem layout nem animação: trava o contrato. A faixa troca de altura
  // sem transição (o painel é absoluto, nada de fora re-mede); quem anima é o
  // painel, marcado em data-motion: expandir em slow + spring smooth, recolher em
  // base + exit, e os cards entram em cascata.
  it('expandir: o painel cresce (slow + spring smooth) e os cards entram em cascata; recolher, base + exit', () => {
    h.sessions.push(...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => named(id)))
    setup({ context: 'projects' })
    const dock = () => screen.getByTestId('pista-dock')
    const track = () => screen.getByTestId('session-strip-scroll')
    expect(track()).toHaveClass('h-g8')
    expect(track().className).not.toMatch(/transition|duration-|ease-/)
    expect(dock().dataset.motion).toBeUndefined()
    expect(cards()[0]).not.toHaveClass('pista-card-in')

    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(track()).toHaveClass('h-g16')
    expect(dock().dataset.motion).toBe('grow')
    expect(cards().map((c) => c.style.getPropertyValue('--pista-i'))).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '4',
    ])
    for (const card of cards()) expect(card).toHaveClass('pista-card-in')

    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(dock().dataset.motion).toBe('shrink')

    const css = readFileSync('src/index.css', 'utf8')
    const rule = (selector: string) =>
      new RegExp(`${selector.replace(/[[\]]/g, '\\$&')} \\{\\s*animation: ([^;]*);`).exec(css)?.[1]
    expect(rule("[data-pista-dock][data-motion='grow'] > [data-pista-surface]")).toBe(
      'pista-surface-grow var(--duration-slow) var(--ease-spring-smooth)',
    )
    expect(rule("[data-pista-dock][data-motion='grow'] > [data-pista-content]")).toBe(
      'pista-reveal var(--duration-slow) var(--ease-spring-smooth)',
    )
    expect(rule("[data-pista-dock][data-motion='shrink'] > [data-pista-surface]")).toBe(
      'pista-surface-shrink var(--duration-base) var(--ease-exit)',
    )
    // Só transform/clip-path animados, nunca height.
    const keyframes = [...css.matchAll(/@keyframes pista-(?:surface-grow|surface-shrink|reveal) \{([^@]*?)\n\}/g)]
    expect(keyframes).toHaveLength(3)
    for (const [, body] of keyframes) {
      expect(body).toMatch(/\b(scale|clip-path):/)
      expect(body).not.toMatch(/\b(height|top|bottom|margin)\b:/)
    }
  })

  // O CSS do Pista em src/index.css: só durações de token (o reduced-motion zera)
  // e nenhuma animação em loop.
  it('o CSS do Pista não tem ms fixo nem animação contínua', () => {
    const css = readFileSync('src/index.css', 'utf8')
    const at = css.indexOf('/* Pista (src/features/pista)')
    expect(at).toBeGreaterThan(-1)
    const block = css.slice(at)
    expect(block).not.toMatch(/\d+m?s\b|infinite/)
    expect(block).toMatch(/\.pista-card-in \{[^}]*var\(--duration-base\) var\(--ease-enter\)/)
    expect(block).toMatch(/calc\(var\(--pista-i, 0\) \* var\(--duration-stagger\)\)/)
  })

  it('Ctrl+J expande e leva o foco ao 1º card; de novo, recolhe e devolve o foco', async () => {
    h.sessions.push(named('a'), named('b'))
    const outside = document.createElement('textarea')
    document.body.appendChild(outside)
    outside.focus()
    setup({ context: 'projects' })

    act(() => togglePista('projects'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
    const firstMain = cards()[0].querySelector<HTMLElement>('[data-pista-card-main]')!
    await waitFor(() => expect(document.activeElement).toBe(firstMain))

    act(() => togglePista('projects'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  it('fora dos terminais (já expandido): Ctrl+J só foca o 1º card; de novo, recolhe', async () => {
    h.sessions.push(named('a'), named('b'))
    const outside = document.createElement('textarea')
    document.body.appendChild(outside)
    outside.focus()
    setup({ context: 'other' })

    act(() => togglePista('other'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
    const firstMain = cards()[0].querySelector<HTMLElement>('[data-pista-card-main]')!
    await waitFor(() => expect(document.activeElement).toBe(firstMain))
    expect(h.prefsSet).not.toHaveBeenCalledWith('pista.expanded.other', expect.anything())

    act(() => togglePista('other'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  // Sem card para focar, o foco vai ao botão: senão o atalho nunca recolheria.
  it('Pista vazio: Ctrl+J leva o foco ao botão de alternar, e o seguinte recolhe', async () => {
    setup({ context: 'other' })

    act(() => togglePista('other'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('pista-toggle')))

    act(() => togglePista('other'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
  })
})

// Expandido em repouso, o painel cobre o fim do conteúdo das áreas: o Pista publica
// a sobreposição (painel menos a reserva) como --pista-overlap na coluna do shell, e
// a linha do conteúdo do AppShell (data-content-row) a usa como padding de baixo.
describe('Pista — sobreposição no conteúdo', () => {
  // jsdom não tem layout: o painel mede 120 e a reserva 54, sobreposição de 66.
  const heights = { panel: 120, reserve: 54 }
  let restore = () => {}
  beforeEach(() => {
    heights.panel = 120
    const spy = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.matches('[data-pista-dock]')) return heights.panel
        if (this.nextElementSibling?.matches('[data-pista-dock]')) return heights.reserve
        return 0
      })
    restore = () => spy.mockRestore()
  })
  afterEach(() => restore())

  const column = () => screen.getByTestId('shell-column')
  const overlap = () => column().style.getPropertyValue('--pista-overlap')
  const surface = () =>
    screen.getByTestId('pista-dock').querySelector<HTMLElement>('[data-pista-surface]')!
  // Sem o index.css no jsdom, a duração da animação vem posta na superfície.
  const animateFor = (duration: string) =>
    surface().style.setProperty('animation-duration', duration)

  it('expandir: o painel cresce por cima e a sobreposição só entra no fim da animação; recolher a zera já no início', () => {
    h.sessions.push(named('a'))
    usePistaStore.setState({ expanded: { projects: false, other: false } })
    setup({ inShell: true })
    expect(overlap()).toBe('0px')

    animateFor('320ms')
    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(screen.getByTestId('pista-dock').dataset.motion).toBe('grow')
    expect(overlap()).toBe('0px')
    fireEvent.animationEnd(surface())
    expect(overlap()).toBe('66px')

    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(screen.getByTestId('pista-dock').dataset.motion).toBe('shrink')
    expect(overlap()).toBe('0px')
  })

  it('reduced-motion (duração zero): a sobreposição entra logo ao expandir', () => {
    usePistaStore.setState({ expanded: { projects: false, other: false } })
    setup({ inShell: true })
    animateFor('0s')
    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(overlap()).toBe('66px')
  })

  it('montado já expandido mede logo, e desmontar tira a variável; nos terminais fica zerada mesmo expandido', () => {
    const { unmount } = setup({ inShell: true })
    expect(overlap()).toBe('66px')
    const shell = column()
    unmount()
    expect(shell.style.getPropertyValue('--pista-overlap')).toBe('')

    usePistaStore.setState({ expanded: { projects: true, other: true } })
    setup({ context: 'projects', inShell: true })
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
    expect(overlap()).toBe('0px')
  })

  it('em repouso, a altura do expandido muda (cards entram e saem): re-mede', () => {
    type Observer = ResizeObserver & { callback: ResizeObserverCallback }
    const Base = globalThis.ResizeObserver as unknown as new (
      callback: ResizeObserverCallback,
    ) => Observer
    const panelObservers: Observer[] = []
    globalThis.ResizeObserver = class extends Base {
      observe(target: Element) {
        if (target.matches('[data-pista-dock]')) panelObservers.push(this)
        super.observe(target)
      }
    } as unknown as typeof ResizeObserver
    try {
      setup({ inShell: true })
      expect(overlap()).toBe('66px')
      heights.panel = 100
      for (const o of panelObservers) o.callback([], o)
      expect(overlap()).toBe('46px')
    } finally {
      globalThis.ResizeObserver = Base as unknown as typeof ResizeObserver
    }
  })
})

// Uma origem só para onde recolher devolve o foco (pista-store): todo recolher a
// esquece e o rastreador de focusin a atualiza, venha o recolher de Esc, atalho ou botão.
describe('Pista — origem do foco', () => {
  const field = () => document.body.appendChild(document.createElement('textarea'))
  const dock = () => screen.getByTestId('pista-dock')

  it('Ctrl+J no composer A, Esc, foco no B, expandir pelo botão e Ctrl+J: o foco volta ao B', async () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup({ context: 'projects' })
    const a = field()
    const b = field()
    try {
      a.focus()
      act(() => togglePista('projects'))
      await waitFor(() => expect(dock().contains(document.activeElement)).toBe(true))
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(usePistaStore.getState().expanded.projects).toBe(false)
      expect(document.activeElement).toBe(a)

      b.focus()
      const toggle = screen.getByTestId('pista-toggle')
      toggle.focus()
      fireEvent.click(toggle)
      expect(usePistaStore.getState().expanded.projects).toBe(true)
      act(() => togglePista('projects'))
      expect(usePistaStore.getState().expanded.projects).toBe(false)
      expect(document.activeElement).toBe(b)
    } finally {
      a.remove()
      b.remove()
    }
  })

  it('remontar com um pedido de foco já atendido não rouba o foco', async () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    usePistaStore.setState({ focusNonce: 3 })
    const outside = field()
    try {
      outside.focus()
      setup()
      await act(() => nextFrame())
      expect(document.activeElement).toBe(outside)

      act(() => togglePista('other'))
      await waitFor(() => expect(dock().contains(document.activeElement)).toBe(true))
    } finally {
      outside.remove()
    }
  })
})
