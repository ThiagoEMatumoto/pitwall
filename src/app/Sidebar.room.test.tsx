import Database from 'better-sqlite3'
import { computeAccessibleName } from 'dom-accessibility-api'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Item "Room" da navegação. O badge vem da projeção real (handoffStore sobre banco
// migrado + projectAttention) e é comparado com o "N sua vez" da toolbar montada
// sobre o MESMO estado — não com um número montado à mão.
let testDb: Database.Database
vi.mock('../../electron/main/services/db', () => ({ getDb: () => testDb }))
vi.mock('../../electron/main/services/transcript-path', () => ({
  PROJECTS_ROOT: '/nonexistent-projects-root',
  findTranscriptPath: () => null,
}))
vi.mock('@/lib/ipc', () => ({
  gpuApi: { status: () => new Promise(() => {}) },
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
  sessionsApi: {},
  prefsApi: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
  windowApi: {
    isMaximized: () => new Promise(() => {}),
    onMaximizeChange: () => () => {},
  },
}))
vi.mock('@/features/titlebar/UsageWidget', () => ({
  UsageWidget: () => null,
  useUsageStatus: () => null,
  usageText: () => '—',
}))

const store = await import('../../electron/main/services/handoff-store')
const { readRequestInput, readTransitions, toAttentionLive } =
  await import('../../electron/main/services/attention/attention-service')
const harness = await import('../../electron/main/services/attention/attention-test-harness')
const { projectAttention } = await import('../../shared/attention/project-attention')
const { Sidebar } = await import('./Sidebar')
const { useShellSidebarStore } = await import('./sidebar-store')
const { TitleBar } = await import('@/features/titlebar/TitleBar')
const { FeatureSwitcher, openFeatureSwitcher } =
  await import('@/features/session-canvas/FeatureSwitcher')
const { useFeatureMruStore } = await import('@/features/session-canvas/feature-mru-store')
const { useMapFocusStore } = await import('@/features/session-canvas/map-focus-store')
const { useFeatureRoomStore } = await import('@/features/feature-room/feature-room-store')
const { useSessionGraphStore } = await import('@/features/sessions/session-graph-store')
const { useAttentionListStore } = await import('@/store/attentionStore')
const { useHandoffsStore } = await import('@/store/handoffsStore')
const { useAppStore } = await import('@/store/appStore')

type SessionGraph = import('../../shared/types/session-graph').SessionGraph

const graph: SessionGraph = {
  edges: [],
  lanes: [
    {
      kind: 'feature',
      featureId: 'f1',
      projectId: 'p1',
      projectName: 'Proj',
      name: 'Feature f1',
      color: null,
      pulse: null,
      status: 'in_progress',
      pinned: false,
      repos: [{ repoId: 'r1', label: 'repo', sessionIds: ['s-f1'] }],
    },
  ],
  nodes: [
    {
      sessionId: 's-f1',
      ccSessionId: 'cc-s-f1',
      title: 's-f1',
      projectId: 'p1',
      repoId: 'r1',
      repoLabel: 'repo',
      provider: 'claude',
      status: 'idle',
      attentionReason: null,
      lastActivityAt: 1,
      purposeHint: null,
      purpose: null,
      purposeSource: null,
      groupId: null,
      lastSummary: null,
      lastSummaryAt: null,
      childOfHandoffId: null,
      featureId: 'f1',
    },
  ],
}

// Duas filhas falhadas (feature FX) com a mãe viva: dois itens na fila humana.
function seedFailures() {
  harness.seedFeature(testDb, 'FX')
  harness.seedSession(testDb, 'M', { repoId: 'r1' })
  for (const [child, task] of [
    ['K1', 'um'],
    ['K2', 'dois'],
  ] as const) {
    harness.seedSession(testDb, child, { repoId: 'r2', featureId: 'FX' })
    const h = store.create({
      targetRepoId: 'r2',
      motherSessionId: 'M',
      featureId: 'FX',
      task,
      composedPrompt: 'p',
    })
    store.fail(store.markRunning(h.id, child).id, 'boom')
  }
  const live = [
    toAttentionLive(
      { id: 'M', feature_id: null, repo_id: 'r1' },
      { status: 'idle', lastActivityAt: 1_000, name: null },
      null,
      null,
    ),
  ]
  const handoffs = store.list()
  return projectAttention({
    handoffs,
    transitions: readTransitions(testDb, handoffs),
    ...readRequestInput(),
    live,
  })
}

const titleBarCount = () =>
  screen.queryByTestId('titlebar-attention-badge')?.textContent?.match(/^(\d+)/)?.[1] ?? '0'
const railCount = () => screen.queryByTestId('rail-room-badge')?.textContent ?? '0'

describe('Sidebar → Room', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Element.prototype.scrollIntoView = vi.fn()
    localStorage.clear()
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    useSessionGraphStore.setState({ graph })
    useFeatureMruStore.setState({ order: [] })
    useMapFocusStore.setState({ featureId: null, frame: null })
    useAppStore.setState({ area: 'overview', liveSessions: [] })
    useFeatureRoomStore.setState({ level: 'all', featureId: null })
    useAttentionListStore.setState({ items: [] })
    useHandoffsStore.setState({ handoffs: [] })
  })
  afterEach(() => {
    testDb.close()
    vi.useRealTimers()
  })

  it('abre Todas as mães e guarda a última feature (o "Abrir sala" reabre rápido)', () => {
    useFeatureRoomStore.setState({ level: 'feature', featureId: 'f9' })
    render(<Sidebar onOpenSettings={() => {}} />)
    fireEvent.click(screen.getByTestId('rail-room'))
    expect(useAppStore.getState().area).toBe('room')
    expect(useFeatureRoomStore.getState().level).toBe('all')
    expect(useFeatureRoomStore.getState().featureId).toBe('f9')
  })

  it('sem nenhuma feature conhecida também abre Todas as mães; o seletor leva à sala', () => {
    render(
      <>
        <Sidebar onOpenSettings={() => {}} />
        <FeatureSwitcher />
      </>,
    )
    fireEvent.click(screen.getByTestId('rail-room'))
    expect(useAppStore.getState().area).toBe('room')
    expect(useFeatureRoomStore.getState().level).toBe('all')
    act(() => openFeatureSwitcher())
    const option = screen.getAllByRole('option').find((o) => o.dataset.key === 'f1')!
    fireEvent.click(option)
    expect(useFeatureRoomStore.getState().level).toBe('feature')
    expect(useFeatureRoomStore.getState().featureId).toBe('f1')
  })

  it('badge "precisa de você" é o mesmo número da toolbar, para o mesmo estado', () => {
    const items = seedFailures()
    render(
      <>
        <TitleBar onOpenPalette={() => {}} />
        <Sidebar onOpenSettings={() => {}} />
      </>,
    )
    expect(railCount()).toBe('0')

    // Projeção com as filhas já no renderer: ambos contam as duas.
    act(() => {
      useHandoffsStore.setState({ handoffs: store.list() })
      useAttentionListStore.setState({ items })
    })
    expect(titleBarCount()).toBe('2')
    expect(railCount()).toBe(titleBarCount())
    // O badge não pode virar o nome do botão: "Room" continua no nome acessível.
    const roomButton = screen.getByTestId('rail-room')
    expect(computeAccessibleName(roomButton)).toBe('Room · 2 precisa de você')

    // Corrida attention:changed antes do handoff:updated: a TitleBar some com o
    // item, e a Sidebar junto (mesma fonte, não uma regra própria).
    act(() => useHandoffsStore.setState({ handoffs: store.list().slice(0, 1) }))
    expect(titleBarCount()).toBe('1')
    expect(railCount()).toBe(titleBarCount())
  })

  it('recolhida, o badge fica dentro do botão (inset g1), sem escapar da lista', () => {
    const items = seedFailures()
    useShellSidebarStore.setState({ collapsed: true, loaded: true })
    act(() => {
      useHandoffsStore.setState({ handoffs: store.list() })
      useAttentionListStore.setState({ items })
    })
    render(<Sidebar onOpenSettings={() => {}} />)
    const badge = screen.getByTestId('rail-room-badge')
    expect(badge).toHaveTextContent('2')
    expect(badge).toHaveClass('absolute', 'right-g1', 'top-g1', 'numeric-tabular')
    expect(badge.className).not.toMatch(/-right-|-top-/)
    useShellSidebarStore.setState({ collapsed: false, loaded: false })
  })
})
