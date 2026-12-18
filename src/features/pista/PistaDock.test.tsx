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
  return render(
    <PistaDock
      context={opts.context ?? 'other'}
      onOpenSwitcher={opts.onOpenSwitcher ?? (() => {})}
      onNewSession={opts.onNewSession ?? (() => {})}
      activePaneId={opts.activePaneId ?? null}
    />,
  )
}

const cards = () => [...document.querySelectorAll<HTMLElement>('[data-strip-chip]')]
const cardNames = () => cards().map((c) => c.querySelector('.truncate')?.textContent ?? '')

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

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

    for (const target of [actions, card, screen.getByText('pw')]) {
      openSession.mockClear()
      fireEvent.click(target)
      expect(openSession).toHaveBeenCalledTimes(1)
      expect(openSession).toHaveBeenCalledWith(h.sessions[0])
    }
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
  // aparecem no hover/foco, dividindo a célula do grid com o tempo (não flutuam
  // por cima do nome nem empurram os vizinhos).
  it('as ações aparecem só no hover/foco e dividem a célula com o tempo', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const [card] = cards()
    const actions = within(card).getByTestId('strip-chip-actions')
    const time = within(card).getByTestId('pista-card-time')
    const classes = actions.className.split(/\s+/)

    expect(card.className.split(/\s+/)).toContain('group')
    expect(classes).toEqual(expect.arrayContaining(['invisible', 'group-hover:visible']))
    expect(classes).toContain('group-focus-within:visible')
    expect(classes).not.toContain('absolute')
    expect(actions.parentElement).toBe(time.parentElement)
    expect(actions.parentElement!.className.split(/\s+/)).toContain('grid')
    for (const el of [actions, time]) {
      expect(el.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['col-start-1', 'row-start-1']),
      )
    }
    expect(time.className.split(/\s+/)).toContain('group-hover:invisible')
  })

  // jsdom não mede: trava o contrato. "agora" → "há 12min" não pode mudar a
  // largura do card, senão o "+N" e os cortados (medidos pelo container) envelhecem.
  it('a célula de tempo tem largura mínima fixa e dígitos tabulares', () => {
    h.sessions.push(makeSession({ name: 'pw' }))
    setup()
    const time = within(cards()[0]).getByTestId('pista-card-time')
    expect(time.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['min-w-g16', 'tabular-nums', 'text-right']),
    )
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

// 6. Glifo e rótulo de estado (nunca só cor).
describe('Pista — estado do card', () => {
  it('aguardando: Ápice pulsante e SUA VEZ', () => {
    h.sessions.push(makeSession({ status: 'waiting' }))
    setup()
    const [card] = cards()
    expect(card.dataset.waiting).toBe('true')
    expect(card.querySelector('.pw-pulse')).not.toBeNull()
    expect(within(card).getByTestId('pista-card-state')).toHaveTextContent('SUA VEZ')
    expect(within(card).getByTestId('pista-card-state')).toHaveClass('text-flag-attention')
  })

  it('trabalhando e iniciando: spinner e ANDANDO; com cor de projeto, o ponto à parte', () => {
    h.sessions.push(
      named('w', { status: 'working', projectColor: 'var(--color-info)' }),
      named('s', { status: 'starting' }),
    )
    setup()
    for (const card of cards()) {
      expect(card.querySelector('.animate-spin')).not.toBeNull()
      expect(within(card).getByTestId('pista-card-state')).toHaveTextContent('ANDANDO')
    }
    expect(within(cards()[0]).getByTestId('tab-project-dot')).toBeInTheDocument()
    expect(within(cards()[1]).queryByTestId('tab-project-dot')).not.toBeInTheDocument()
  })

  it('ocioso: sem spinner e OCIOSO', () => {
    h.sessions.push(makeSession({ status: 'idle' }))
    setup()
    const [card] = cards()
    expect(card.querySelector('.animate-spin')).toBeNull()
    expect(card.querySelector('.pw-pulse')).toBeNull()
    expect(within(card).getByTestId('pista-card-state')).toHaveTextContent('OCIOSO')
  })

  it('subtítulo é o repo: sem modelo na sessão viva, nada inventado', () => {
    h.sessions.push(makeSession())
    setup()
    expect(within(cards()[0]).getByTestId('pista-card-subtitle')).toHaveTextContent(
      /^claude-manager$/,
    )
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

// 9. Seção "Mães" com divisor; filhas agrupadas sob a mãe.
describe('Pista — mães e filhas', () => {
  it('filha logo depois da mãe; mãe marcada abre a seção "Mães" com divisor', () => {
    h.sessions.push(named('filha'), named('outra'), named('mae'))
    graph([node('mae'), node('outra'), node('filha', { hierarchyMotherId: 'mae' })])
    useMotherPinsStore.setState({ keys: ['cc-mae'] })
    setup()
    expect(cardNames()).toEqual(['mae', 'filha', 'outra'])
    expect(cards()[1].dataset.depth).toBe('1')
    expect(cards()[0].dataset.pinnedMother).toBe('true')
    expect(screen.getByTestId('strip-mothers-section')).toHaveTextContent('Mães')
    expect(screen.getAllByTestId('pista-mothers-divider')).toHaveLength(1)
  })

  it('sem mãe marcada não há seção nem divisor', () => {
    h.sessions.push(named('a'))
    setup()
    expect(screen.queryByTestId('strip-mothers-section')).not.toBeInTheDocument()
    expect(screen.queryByTestId('pista-mothers-divider')).not.toBeInTheDocument()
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

// jsdom não tem layout: o Pista mede pelos retângulos [left, right] dados aqui,
// na ordem do DOM (cards de sessão e chips agregados).
function stubRects(rects: {
  bar: [number, number]
  chips: [number, number][]
  background: [number, number][]
}) {
  const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const at = (list: [number, number][], selector: string) =>
      list[[...document.querySelectorAll(selector)].indexOf(this)]
    const [left, right] =
      this.dataset.testid === 'session-strip-scroll'
        ? rects.bar
        : (at(rects.chips, '[data-strip-chip]') ??
          at(rects.background, '[data-testid="strip-background-children"]') ?? [0, 0])
    return { left, right, width: right - left } as DOMRect
  })
  return () => spy.mockRestore()
}

// O Chromium ignora focus() em elemento com visibility: hidden, herdada do card
// cortado; o jsdom foca assim mesmo. Sem emular isso, o teste do Ctrl+J com a
// faixa rolada passaria com o defeito do app real.
function focusLikeChromium() {
  const focus = HTMLElement.prototype.focus
  const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    for (let el: HTMLElement | null = this; el; el = el.parentElement) {
      if (el.style.visibility === 'hidden') return
    }
    focus.call(this, options)
  })
  return () => spy.mockRestore()
}

// 11 e 12. Overflow: "+N" que abre o seletor, cards cortados e o aguardando fora.
describe('Pista — transbordando', () => {
  let restore = () => {}
  afterEach(() => restore())

  it('"+N" conta os cortados e abre o seletor', () => {
    restore = stubRects({
      bar: [0, 500],
      chips: [
        [0, 244],
        [252, 496],
        [504, 748],
      ],
      background: [],
    })
    h.sessions.push(named('a'), named('b'), named('c'))
    const onOpenSwitcher = vi.fn()
    setup({ onOpenSwitcher })
    const more = screen.getByTestId('session-strip-more')
    expect(more).toHaveTextContent('+1')
    fireEvent.click(more)
    expect(onOpenSwitcher).toHaveBeenCalledTimes(1)
  })

  it('sem nada cortado não há "+N"', () => {
    restore = stubRects({ bar: [0, 500], chips: [[0, 244]], background: [] })
    h.sessions.push(named('a'))
    setup()
    expect(screen.queryByTestId('session-strip-more')).not.toBeInTheDocument()
  })

  it('mãe cortada some inteira: o chip agregado some junto', () => {
    restore = stubRects({
      bar: [100, 600],
      chips: [
        [60, 150],
        [260, 380],
      ],
      background: [[154, 250]],
    })
    h.sessions.push(named('mae'), named('outra'))
    h.background.push(named('helena-auth'))
    graph([node('mae'), node('outra'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()

    const [mae] = cards()
    expect(mae.dataset.clippedHidden).toBe('true')
    const chip = screen.getByTestId('strip-background-children')
    expect(chip.dataset.clippedHidden).toBe('true')
    expect(chip).not.toBeVisible()
    // A mãe e a filha que sumiu com o chip agregado.
    expect(screen.getByTestId('session-strip-more')).toHaveTextContent('+2')
  })

  // `visibility: visible` num descendente vence o `hidden` herdado do card: com o
  // ponteiro parado em cima na hora do corte, as ações (Encerrar inclusive)
  // reapareceriam soltas e clicáveis, de uma sessão que não está à vista.
  it('card cortado não revela as ações do hover', () => {
    restore = stubRects({
      bar: [100, 600],
      chips: [
        [60, 150],
        [260, 380],
      ],
      background: [],
    })
    h.sessions.push(named('mae'), named('outra'))
    setup()

    const [cut, shown] = cards().map((card) => ({
      card,
      classes: within(card).getByTestId('strip-chip-actions').className.split(/\s+/),
    }))
    expect(cut.card.dataset.clippedHidden).toBe('true')
    expect(cut.card).not.toBeVisible()
    expect(cut.classes).toContain('invisible')
    expect(cut.classes).not.toContain('group-hover:visible')
    expect(cut.classes).not.toContain('group-focus-within:visible')

    expect(shown.card.dataset.clippedHidden).toBeUndefined()
    expect(shown.classes).toContain('group-hover:visible')
  })

  it('mãe cortada some, mas o chip agregado com filha aguardando fica', () => {
    restore = stubRects({
      bar: [100, 600],
      chips: [
        [60, 150],
        [260, 380],
      ],
      background: [[154, 250]],
    })
    h.sessions.push(named('mae'), named('outra'))
    h.background.push(named('helena-auth', { status: 'waiting' }))
    graph([node('mae'), node('outra'), node('helena-auth', { hierarchyMotherId: 'mae' })])
    setup()

    const chip = screen.getByTestId('strip-background-children')
    expect(chip.dataset.clippedHidden).toBeUndefined()
    expect(chip).toBeVisible()
    // Só a mãe: a filha continua à vista no chip agregado.
    expect(screen.getByTestId('session-strip-more')).toHaveTextContent('+1')
  })

  it('chip agregado cortado com a mãe inteira: as filhas entram no "+N"', () => {
    restore = stubRects({ bar: [0, 500], chips: [[300, 420]], background: [[424, 520]] })
    h.sessions.push(named('mae'))
    h.background.push(named('helena-auth'), named('caio-db'))
    graph([
      node('mae'),
      node('helena-auth', { hierarchyMotherId: 'mae' }),
      node('caio-db', { hierarchyMotherId: 'mae' }),
    ])
    setup()
    expect(screen.getByTestId('session-strip-more')).toHaveTextContent('+2')
  })

  it('card aguardando fora da vista: o botão rola até ele', () => {
    restore = stubRects({
      bar: [0, 300],
      chips: [
        [0, 244],
        [252, 496],
      ],
      background: [],
    })
    h.sessions.push(named('a'), named('b', { status: 'waiting' }))
    setup()
    const target = cards()[1]
    target.scrollIntoView = vi.fn()
    fireEvent.click(screen.getByLabelText('Sessão aguardando fora da vista — rolar até ela'))
    expect(target.scrollIntoView).toHaveBeenCalledWith({ inline: 'nearest', behavior: 'smooth' })
  })

  it('aguardando à vista: sem o botão de rolar', () => {
    restore = stubRects({
      bar: [0, 600],
      chips: [
        [0, 244],
        [252, 496],
      ],
      background: [],
    })
    h.sessions.push(named('a'), named('b', { status: 'waiting' }))
    setup()
    expect(
      screen.queryByLabelText('Sessão aguardando fora da vista — rolar até ela'),
    ).not.toBeInTheDocument()
  })

  // Faixa rolada para a direita: os dois primeiros cards ficaram cortados pela
  // esquerda (sobra < 64px) e somem com visibility: hidden. O 3º é o 1º à vista.
  it('rolado: Ctrl+J pousa o foco no 1º card à vista; de novo, recolhe', async () => {
    const restoreRects = stubRects({
      bar: [100, 600],
      chips: [
        [-200, 44],
        [52, 150],
        [158, 402],
        [410, 654],
      ],
      background: [],
    })
    const restoreFocus = focusLikeChromium()
    restore = () => {
      restoreFocus()
      restoreRects()
    }
    h.sessions.push(named('a'), named('b'), named('c'), named('d'))
    const outside = document.createElement('textarea')
    document.body.appendChild(outside)
    outside.focus()
    setup({ context: 'other' })
    const [first, second, firstShown] = cards()
    expect([first.dataset.clippedHidden, second.dataset.clippedHidden]).toEqual(['true', 'true'])
    expect(firstShown.dataset.clippedHidden).toBeUndefined()

    act(() => togglePista('other'))
    const main = firstShown.querySelector<HTMLElement>('[data-pista-card-main]')!
    await waitFor(() => expect(document.activeElement).toBe(main))

    act(() => togglePista('other'))
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })
})

// 13. Filtro "só mães + quem precisa de você".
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

  it('clicar alterna o filtro', () => {
    const setEnabled = vi.fn().mockResolvedValue(undefined)
    useFocusFilterStore.setState({ enabled: true, setEnabled })
    h.sessions.push(named('a'))
    setup()
    fireEvent.click(screen.getByTestId('session-strip-focus-toggle'))
    expect(setEnabled).toHaveBeenCalledWith(false)
  })
})

// 14. Botão do seletor com o badge de quem aguarda.
describe('Pista — botão do seletor', () => {
  it('mostra quantas aguardam e abre o seletor', () => {
    h.waitingCount.value = 3
    h.sessions.push(named('a'))
    const onOpenSwitcher = vi.fn()
    setup({ onOpenSwitcher })
    const button = screen.getByTestId('pista-open-switcher')
    expect(within(button).getByTestId('pista-waiting-badge')).toHaveTextContent('3')
    expect(button.title).toBe('Abrir seletor de sessões · 3 aguardando você')
    fireEvent.click(button)
    expect(onOpenSwitcher).toHaveBeenCalledTimes(1)
  })

  it('ninguém aguardando: sem badge', () => {
    h.sessions.push(named('a'))
    setup()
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

// O dock em si: densidade por contexto, contagem, Ctrl+J, nova sessão.
describe('Pista — dock', () => {
  it('na área de terminais nasce recolhido; fora dela, expandido', () => {
    h.sessions.push(named('a'))
    const { unmount } = setup({ context: 'projects' })
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'false')
    expect(screen.getByTestId('pista-toggle')).toHaveTextContent('expandir')
    expect(screen.queryByTestId('pista-new-session')).not.toBeInTheDocument()
    unmount()

    setup({ context: 'other' })
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
    expect(screen.getByTestId('pista-toggle')).not.toHaveTextContent('expandir')
  })

  it('contagem com dois dígitos e o atalho de verdade no botão', () => {
    h.sessions.push(named('a'), named('b'), named('c'), named('d'))
    setup()
    expect(screen.getByTestId('pista-count')).toHaveTextContent('04')
    expect(screen.getByTestId('pista-toggle')).toHaveTextContent('Ctrl+J')
  })

  it('o botão alterna e persiste o estado do contexto', () => {
    h.sessions.push(named('a'))
    setup({ context: 'projects' })
    fireEvent.click(screen.getByTestId('pista-toggle'))
    expect(usePistaStore.getState().expanded.projects).toBe(true)
    expect(h.prefsSet).toHaveBeenCalledWith('pista.expanded.projects', true)
    expect(screen.getByTestId('pista-dock')).toHaveAttribute('data-expanded', 'true')
  })

  it('"+" (só expandido) pede nova sessão', () => {
    const onNewSession = vi.fn()
    setup({ onNewSession })
    fireEvent.click(screen.getByTestId('pista-new-session'))
    expect(onNewSession).toHaveBeenCalledTimes(1)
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
