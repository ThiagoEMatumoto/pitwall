import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo, SessionSummary } from '../../../shared/types/ipc'

// O diálogo de spawn tem IPC/prefs próprios e não é o alvo aqui.
vi.mock('./SpawnSessionDialog', () => ({ SpawnSessionDialog: () => null }))
vi.mock('@/lib/nav', () => ({
  navigateToFeature: vi.fn(),
  navigateToObjective: vi.fn(),
  navigateToTask: vi.fn(),
  navigateToProject: vi.fn(),
  navigateToDiagram: vi.fn(),
}))
const store = {
  openSession: vi.fn(),
  resumeSession: vi.fn(),
  resumeCodexFromHistory: vi.fn(),
  focusOrOpenSession: vi.fn(),
  refreshLiveSessions: vi.fn(),
  liveSessions: [] as Array<{ id: string; ccSessionId: string }>,
}
vi.mock('@/store/appStore', () => ({
  useAppStore: Object.assign((sel: (s: typeof store) => unknown) => sel(store), {
    getState: () => store,
  }),
}))

const listByRepo = vi.fn()
vi.mock('@/lib/ipc', () => ({
  sessionsApi: {
    listByRepo: (id: string) => listByRepo(id),
    listFeatureIndex: vi.fn().mockResolvedValue([]),
  },
  featuresApi: { get: vi.fn(), listWithStats: vi.fn().mockResolvedValue([]) },
}))

const { SessionsModal } = await import('./SessionsModal')
const { useSessionFeatureStore } = await import('@/store/sessionFeatureStore')

const repo: Repo = {
  id: 'r1',
  projectId: 'p1',
  label: 'claude-manager',
  path: '/repo',
  role: null,
  linkKind: 'local',
  source: null,
} as Repo

function makeSummary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's-1',
    ccSessionId: 'cc-1',
    featureId: null,
    name: 'sessão antiga',
    title: null,
    status: 'ended',
    lastActivityAt: Date.now(),
    isLive: false,
    ...over,
  }
}

const props = {
  repo,
  projectName: 'pitwall',
  projectIcon: null,
  projectColor: null,
  open: true,
  onClose: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  store.liveSessions = []
  useSessionFeatureStore.setState({
    bySessionId: {},
    featureTitles: { 'f-42': 'Extração TRF4' },
    hydrated: true,
    hydrate: vi.fn().mockResolvedValue(undefined),
  })
})

describe('SessionsModal — marca da feature', () => {
  it('mostra o chip da feature que veio no SessionSummary', async () => {
    listByRepo.mockResolvedValue([makeSummary({ featureId: 'f-42' })])
    render(<SessionsModal {...props} />)
    expect(await screen.findByTestId('session-feature-chip')).toHaveTextContent('Extração TRF4')
  })

  it('resolve pelo índice reverso quando o summary não traz o vínculo', async () => {
    useSessionFeatureStore.setState({ bySessionId: { 's-1': 'f-42' } })
    listByRepo.mockResolvedValue([makeSummary()])
    render(<SessionsModal {...props} />)
    expect(await screen.findByTestId('session-feature-chip')).toHaveTextContent('Extração TRF4')
  })

  it('sessão sem feature não ganha marca nenhuma', async () => {
    listByRepo.mockResolvedValue([makeSummary()])
    render(<SessionsModal {...props} />)
    expect(await screen.findByText('sessão antiga')).toBeInTheDocument()
    expect(screen.queryByTestId('session-feature-chip')).not.toBeInTheDocument()
  })
})

describe('SessionsModal — histórico', () => {
  it('combina provedor, papel e estado e retoma a conversa certa do Codex', async () => {
    listByRepo.mockResolvedValue([
      makeSummary({ name: 'Claude', isChild: true }),
      makeSummary({ name: 'Mãe Codex', id: 'mom', provider: 'codex', isMother: true }),
      makeSummary({
        name: 'Filha Codex',
        id: 'kid',
        provider: 'codex',
        isChild: true,
        motherTitle: 'Projeto',
      }),
      makeSummary({
        name: 'Ativa',
        id: 'active',
        provider: 'codex',
        isChild: true,
        isLive: true,
        status: 'idle',
      }),
    ])
    render(<SessionsModal {...props} />)
    expect(await screen.findByText('Filha Codex')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Provedor'), { target: { value: 'codex' } })
    fireEvent.change(screen.getByLabelText('Papel'), { target: { value: 'child' } })
    fireEvent.click(screen.getByRole('button', { name: 'Encerradas' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('Filha Codex')).toBeInTheDocument()
    expect(screen.getByText(/Filha de Projeto/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retomar' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
    expect(store.resumeCodexFromHistory).toHaveBeenCalledWith('kid')
    expect(store.resumeSession).not.toHaveBeenCalled()
  })

  it('foca uma sessão viva sem iniciar outro processo', async () => {
    const live = { id: 'a', ccSessionId: 'a' }
    store.liveSessions = [live]
    listByRepo.mockResolvedValue([
      makeSummary({
        ...live,
        provider: 'codex',
        isLive: true,
        isResumable: false,
        status: 'working',
      }),
    ])
    render(<SessionsModal {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Focar' }))
    await waitFor(() => expect(store.focusOrOpenSession).toHaveBeenCalledWith(live))
    expect(store.resumeCodexFromHistory).not.toHaveBeenCalled()
    expect(store.resumeSession).not.toHaveBeenCalled()
    expect(store.refreshLiveSessions).not.toHaveBeenCalled()
  })

  it('não inicia outro processo se a sessão saiu da lista ao vivo', async () => {
    listByRepo.mockResolvedValue([makeSummary({ isLive: true, status: 'idle' })])
    render(<SessionsModal {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Focar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('saiu da lista ao vivo')
    expect(store.refreshLiveSessions).toHaveBeenCalledTimes(1)
    expect(store.resumeSession).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('respeita a indisponibilidade e mostra erros de retomada sem fechar', async () => {
    listByRepo.mockResolvedValue([
      makeSummary({ provider: 'codex', id: 'unavailable', isResumable: false }),
      makeSummary(),
    ])
    store.resumeSession.mockRejectedValueOnce(new Error('Conversa ausente'))
    render(<SessionsModal {...props} />)
    expect(await screen.findByRole('button', { name: 'Indisponível' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Retomar' }))
    expect(store.resumeSession).toHaveBeenCalledWith(repo, 'pitwall', null, null, 'cc-1')
    expect(await screen.findByRole('alert')).toHaveTextContent('Conversa ausente')
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('busca no histórico completo e só monta as primeiras 50 linhas', async () => {
    listByRepo.mockResolvedValue(
      Array.from({ length: 51 }, (_, i) =>
        makeSummary({
          id: String(i),
          name: 'Sessão ' + i,
          title: i === 50 ? 'Revisão rara' : null,
        }),
      ),
    )
    render(<SessionsModal {...props} />)
    expect(await screen.findAllByRole('listitem')).toHaveLength(50)
    expect(screen.queryByText('Sessão 50')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Buscar sessões'), { target: { value: 'revisao' } })
    expect(screen.getByText('Sessão 50')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(listByRepo).toHaveBeenCalledTimes(1)
  })

  it('uma resposta antiga não substitui a falha do novo repositório', async () => {
    let finish!: (rows: SessionSummary[]) => void
    listByRepo.mockReturnValueOnce(
      new Promise<SessionSummary[]>((resolve) => {
        finish = resolve
      }),
    )
    listByRepo.mockRejectedValueOnce(new Error('IPC'))
    const { rerender } = render(<SessionsModal {...props} />)
    await waitFor(() => expect(listByRepo).toHaveBeenCalledWith('r1'))
    rerender(<SessionsModal {...props} repo={{ ...repo, id: 'r2' }} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar')
    await act(async () => finish([makeSummary()]))
    expect(screen.queryByText('sessão antiga')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
