import Database from 'better-sqlite3'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverviewCounts } from '../../../shared/types/ipc'

// O "N no box" da Home é o mesmo da TitleBar: a fila única, produzida pelo caminho
// real (handoffStore sobre banco migrado + projectAttention). Nada montado à mão.
let testDb: Database.Database
vi.mock('../../../electron/main/services/db', () => ({ getDb: () => testDb }))
let transcriptPath: string | null = null
vi.mock('../../../electron/main/services/transcript-path', () => ({
  PROJECTS_ROOT: '/nonexistent-projects-root',
  findTranscriptPath: () => transcriptPath,
}))
vi.mock('../../../electron/main/services/session-activity', () => ({
  buildSessionsFileIndex: () => new Map(),
}))
vi.mock('../../../electron/main/services/live-session-states', () => ({
  liveSessionStates: () => new Map(),
}))
vi.stubGlobal(
  'window',
  Object.assign(window, {
    api: new Proxy({}, { get: () => new Proxy({}, { get: () => () => undefined }) }),
  }),
)

const store = await import('../../../electron/main/services/handoff-store')
const { readRequestInput, readTransitions, toAttentionLive } =
  await import('../../../electron/main/services/attention/attention-service')
const harness = await import('../../../electron/main/services/attention/attention-test-harness')
const { projectAttention } = await import('../../../shared/attention/project-attention')
const { attentionCount } = await import('@/features/session-switcher/attention-queue')
const { getAttentionQueue } = await import('@/features/session-switcher/useAttentionQueue')
const { HomeHero } = await import('./HomeHero')
const { TimingTower } = await import('./TimingTower')
const { YourTurnCard } = await import('./YourTurnCard')
const { useAppStore } = await import('@/store/appStore')
const { useHandoffsStore } = await import('@/store/handoffsStore')
const { useAttentionListStore } = await import('@/store/attentionStore')

type LiveStatus = import('../../../shared/tui/attention-reason').LiveStatus
type ScreenScan = import('../../../shared/tui/attention-reason').ScreenScan

function child(repo: string, sid: string) {
  harness.seedSession(testDb, sid, { repoId: repo, featureId: 'F' })
  const h = store.create({
    targetRepoId: repo,
    motherSessionId: 'M',
    featureId: 'F',
    task: `task ${sid}`,
    composedPrompt: 'p',
  })
  return store.markRunning(h.id, sid)
}

// Publica nos stores do renderer o que o main publicaria (attention:list etc.).
function publish(lives: Array<{ id: string; status: LiveStatus; scan: ScreenScan | null }>) {
  const live = lives.map((l) => {
    const row = testDb
      .prepare('SELECT id, feature_id, repo_id FROM sessions WHERE id = ?')
      .get(l.id) as { id: string; feature_id: string | null; repo_id: string | null }
    return toAttentionLive(
      row,
      { status: l.status, lastActivityAt: 1_000, name: null },
      l.scan,
      l.scan?.menu ? 1 : null,
    )
  })
  const handoffs = store.list()
  const items = projectAttention({
    handoffs,
    transitions: readTransitions(testDb, handoffs),
    live,
    ...readRequestInput(),
  })
  useAppStore.setState({ liveSessions: live.map((s) => harness.toLiveInfo(testDb, s)), panes: [] })
  useHandoffsStore.setState({ handoffs })
  useAttentionListStore.setState({ items })
}

const COUNTS: OverviewCounts = { activeObjectives: 1, pendingTasks: 2, dueToday: 0, overdue: 0 }
const hero = () => render(<HomeHero counts={COUNTS} onRefresh={() => {}} />)
const inBox = () => screen.getByTestId('home-in-box').textContent

describe('Home — "espera você" é a fila única (o número da TitleBar)', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedFeature(testDb, 'F')
    harness.seedSession(testDb, 'M', { repoId: 'r6', featureId: 'F' })
    transcriptPath = null
  })
  afterEach(() => {
    cleanup()
    testDb.close()
  })

  it('filha interrupted-retomável sem PTY conta (antes: "0 no box" com a TitleBar em 1)', () => {
    const h = child('r1', 'A')
    store.failIfRunning(h.id, 'PTY morreu')
    transcriptPath = '/tmp/a.jsonl'
    publish([])
    hero()
    expect(attentionCount(getAttentionQueue())).toBe(1)
    expect(inBox()).toBe('1 espera você.')
    expect(screen.getByTestId('home-in-box')).toHaveAttribute('data-highlight', 'true')
    // Escuros: texto em flag-attention. Claro: cor de texto + sublinhado de atenção.
    expect(screen.getByTestId('home-in-box-you')).toHaveClass(
      'text-flag-attention',
      'in-data-[scheme=light]:text-[var(--color-text)]',
      'in-data-[scheme=light]:underline',
      'in-data-[scheme=light]:decoration-flag-attention-fill',
    )
  })

  it('filha com menu de permissão na tela conta; fim de turno não', async () => {
    child('r1', 'A')
    child('r2', 'B')
    const permission = await harness.scanFixture('permission-bash')
    const idle = await harness.scanFixture('idle-prompt')
    publish([
      { id: 'A', status: 'waiting', scan: permission },
      { id: 'B', status: 'waiting', scan: idle },
    ])
    hero()
    expect(attentionCount(getAttentionQueue())).toBe(1)
    expect(inBox()).toBe('1 espera você.')
  })

  it('fila vazia: sem destaque e "nada espera você"', () => {
    child('r1', 'A')
    publish([{ id: 'A', status: 'working', scan: null }])
    hero()
    expect(inBox()).toBe('Nada espera você.')
    expect(screen.getByTestId('home-on-track')).toHaveTextContent('1 em pista.')
    expect(screen.getByTestId('home-in-box')).not.toHaveAttribute('data-highlight')
    expect(screen.getByTestId('home-in-box-you')).not.toHaveClass('text-flag-attention')
  })

  it('KPIs sem snapshot de métricas mostram "—", nunca zero', () => {
    publish([])
    hero()
    const kpis = screen.getByTestId('home-kpis')
    expect(within(kpis).getAllByText('—')).toHaveLength(3)
  })

  it('data/hora e contadores do hero são estáticos: algarismos proporcionais', () => {
    publish([])
    hero()
    expect(screen.getByTestId('home-stamp')).not.toHaveClass('numeric-tabular')
    expect(screen.getByText('1 objetivo ativo').parentElement).not.toHaveClass('numeric-tabular')
  })

  it('com pouca largura (container /home) o título desce um degrau e os KPIs vão a 2 colunas', () => {
    publish([])
    hero()
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass(
      'text-hero',
      '@max-lg/home:text-display',
    )
    expect(screen.getByTestId('home-kpis')).toHaveClass('grid-cols-3', '@max-lg/home:grid-cols-2')
  })
})

describe('Home — torre de tempos e "sua vez" sobre a fila real', () => {
  beforeEach(() => {
    testDb = new Database(':memory:')
    testDb.pragma('foreign_keys = ON')
    harness.applyAllMigrations(testDb)
    harness.seedRepos(testDb)
    harness.seedFeature(testDb, 'F')
    harness.seedSession(testDb, 'M', { repoId: 'r6', featureId: 'F' })
    transcriptPath = null
  })
  afterEach(() => {
    cleanup()
    testDb.close()
  })

  it('quem precisa de você vem primeiro, depois quem anda e por fim as paradas', async () => {
    child('r1', 'A')
    harness.seedSession(testDb, 'C', { repoId: 'r2', featureId: 'F' })
    const permission = await harness.scanFixture('permission-bash')
    publish([
      { id: 'C', status: 'idle', scan: null },
      { id: 'M', status: 'working', scan: null },
      { id: 'A', status: 'waiting', scan: permission },
    ])
    render(<TimingTower />)

    const rows = screen.getAllByTestId('tower-row')
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['your-turn', 'running', 'idle'])
    // Sua vez: botão primário; filha da equipe marcada com ↳ e "filha".
    expect(within(rows[0]).getByTestId('tower-row-action')).toBeInTheDocument()
    expect(within(rows[0]).getByTestId('tower-row-nested')).toBeInTheDocument()
    expect(within(rows[0]).getByText(/filha/)).toBeInTheDocument()
    // Claro: o texto da linha "sua vez" (posição e tempo) vai na cor de texto; o
    // âmbar fica só na barra e no ponto. Nenhum texto em flag-attention escapa disso.
    const attentionText = rows[0].querySelectorAll('.text-flag-attention')
    expect(attentionText.length).toBeGreaterThan(0)
    for (const el of attentionText) {
      expect(el).toHaveClass('in-data-[scheme=light]:text-text')
    }
    expect(within(rows[0]).getByText('01')).toHaveClass('in-data-[scheme=light]:text-text')
    // Estado com rótulo escrito, não só cor.
    expect(within(rows[1]).getByTestId('tower-row-state')).toHaveTextContent('Andando')
    expect(within(rows[2]).getByTestId('tower-row-state')).toHaveTextContent('Ocioso')
    // Sem fala registrada, a última ação é "—".
    expect(within(rows[1]).getByTestId('tower-last-action')).toHaveTextContent('—')
  })

  it('com pouca largura sai Última ação, depois Tempo; Pos, Sessão e Estado (escrito) ficam', async () => {
    child('r1', 'A')
    const permission = await harness.scanFixture('permission-bash')
    publish([
      { id: 'M', status: 'working', scan: null },
      { id: 'A', status: 'waiting', scan: permission },
    ])
    render(<TimingTower />)

    expect(screen.getByTestId('timing-tower')).toHaveClass('@container/tower')
    // Cabeçalho e células somem nos mesmos limites, senão as colunas desalinham.
    const lastAction = [
      screen.getByText('Última ação'),
      ...screen.getAllByTestId('tower-last-action'),
    ]
    expect(lastAction).toHaveLength(3)
    for (const el of lastAction) expect(el).toHaveClass('hidden', '@min-[32rem]/tower:block')
    const time = [screen.getByText('Tempo'), ...screen.getAllByTestId('tower-row-time')]
    expect(time).toHaveLength(3)
    for (const el of time) expect(el).toHaveClass('hidden', '@min-[24rem]/tower:block')
    for (const label of ['Pos', 'Sessão', 'Estado']) {
      expect(screen.getByText(label)).not.toHaveClass('hidden')
    }
    const [, running] = screen.getAllByTestId('tower-row')
    const state = within(running).getByTestId('tower-row-state')
    expect(state).toHaveTextContent('Andando')
    expect(state).not.toHaveClass('hidden')
  })

  it('maiúsculas espaçadas só no título e nas colunas; estado e tempo sem caps nem mono', async () => {
    publish([{ id: 'M', status: 'working', scan: null }])
    render(<TimingTower />)

    const tower = screen.getByTestId('timing-tower')
    expect(within(tower).getByRole('heading', { name: 'Torre de tempos' })).toHaveClass(
      'uppercase',
      'tracking-caps',
    )
    expect(screen.getByText('Sessão').parentElement).toHaveClass('uppercase', 'tracking-caps')
    const [row] = screen.getAllByTestId('tower-row')
    const state = within(row).getByTestId('tower-row-state')
    expect(state).not.toHaveClass('uppercase')
    expect(state.className).not.toMatch(/tracking-/)
    const time = within(row).getByTestId('tower-row-time').firstElementChild
    expect(time).toHaveClass('numeric-tabular')
    expect(time).not.toHaveClass('font-mono')
  })

  it('fim de turno não é "sua vez": waiting fora da fila cai em ocioso', async () => {
    const idle = await harness.scanFixture('idle-prompt')
    publish([{ id: 'M', status: 'waiting', scan: idle }])
    render(<TimingTower />)
    const [row] = screen.getAllByTestId('tower-row')
    expect(row).toHaveAttribute('data-state', 'idle')
  })

  it('"sua vez" mostra o topo da fila; com a fila vazia, diz que ninguém espera', async () => {
    child('r1', 'A')
    const permission = await harness.scanFixture('permission-bash')
    publish([{ id: 'A', status: 'waiting', scan: permission }])
    const { unmount } = render(<YourTurnCard />)
    expect(screen.getByTestId('your-turn-card')).toHaveTextContent('task A')
    // Sentence case: "Sua vez · <projeto>", sem caixa alta forçada.
    expect(screen.getByTestId('your-turn-card')).toHaveTextContent(/Sua vez/)
    expect(screen.getByTestId('your-turn-card')).not.toHaveTextContent(/SUA VEZ/)
    expect(screen.getByRole('button', { name: 'Abrir sessão' })).toBeInTheDocument()
    // Material elevado + sombra 2; a atenção só no ponto, nunca no fundo nem na borda.
    const card = screen.getByTestId('your-turn-card')
    expect(card).toHaveClass('material-elevated', 'shadow-elevation-2')
    expect(card).not.toHaveAttribute('style')
    expect(card.innerHTML).not.toMatch(/text-flag-attention/)
    expect(screen.getByTestId('your-turn-dot')).toHaveClass('bg-flag-attention-fill')
    unmount()

    publish([{ id: 'M', status: 'working', scan: null }])
    render(<YourTurnCard />)
    expect(screen.getByTestId('your-turn-card')).toHaveTextContent('Ninguém espera você agora.')
  })
})
