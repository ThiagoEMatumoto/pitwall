import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OverviewData } from '../../../shared/types/ipc'

// Composição da Home. Hero, Torre e "Sua vez" têm teste próprio sobre a fila real
// (HomeHero.test.tsx); aqui viram marcadores para medir o que a Home monta.
vi.mock('./useOverview', () => ({ useOverview: () => undefined }))
vi.mock('./useHomeMetrics', () => ({ useHomeMetrics: () => ({ snapshot: null, loading: false }) }))
vi.mock('./HomeHero', () => ({ HomeHero: () => 'stub-hero' }))
vi.mock('./TimingTower', () => ({ TimingTower: () => 'stub-tower' }))
vi.mock('./YourTurnCard', () => ({ YourTurnCard: () => 'stub-your-turn' }))
vi.stubGlobal(
  'window',
  Object.assign(window, {
    api: new Proxy({}, { get: () => new Proxy({}, { get: () => () => undefined }) }),
  }),
)

const { OverviewArea } = await import('./OverviewArea')
const { useAppStore } = await import('@/store/appStore')
const { useOverviewStore } = await import('@/store/overviewStore')

// Só counts e pending chegam aos blocos que ficaram; o resto do agregado não é lido.
const DATA = {
  objectives: [],
  pending: [],
  features: [],
  counts: { activeObjectives: 0, pendingTasks: 0, dueToday: 0, overdue: 0 },
} as unknown as OverviewData

describe('Home enxuta', () => {
  beforeEach(() => {
    useOverviewStore.setState({ data: DATA, loading: false, error: null })
    useAppStore.setState({ area: 'overview' })
  })
  afterEach(cleanup)

  it('mostra só hero, Torre, "Sua vez" e Bandeiras, mais os atalhos "Ver tudo"', () => {
    const { container } = render(<OverviewArea />)
    for (const stub of ['stub-hero', 'stub-tower', 'stub-your-turn']) {
      expect(screen.getByText(stub)).toBeInTheDocument()
    }
    expect(screen.getByTestId('flags-card')).toBeInTheDocument()
    expect(screen.getByTestId('home-see-all')).toBeInTheDocument()
    // Três blocos no ritmo g10: hero, Torre + coluna lateral, atalhos.
    const column = container.querySelector('main .gap-g10')
    expect(column?.children).toHaveLength(3)
    for (const gone of ['Sessões agora', 'Tasks urgentes', 'Custo 7d', 'Árvore de objetivos']) {
      expect(screen.queryByText(gone)).toBeNull()
    }
  })

  it('Bandeiras com align-self start: não esticam até a altura da Torre', () => {
    render(<OverviewArea />)
    const flags = screen.getByTestId('flags-card')
    expect(flags).toHaveClass('self-start')
    expect(flags).not.toHaveClass('flex-1')
    expect(within(flags).getByRole('heading', { name: 'Bandeiras' })).toBeInTheDocument()
  })

  it.each([
    ['Uso e custo', 'metrics'],
    ['Features em foco', 'features'],
    ['Objetivos', 'objectives'],
  ])('"%s · Ver tudo →" leva à área %s', (label, area) => {
    render(<OverviewArea />)
    const nav = screen.getByTestId('home-see-all')
    fireEvent.click(within(nav).getByRole('button', { name: `${label} Ver tudo →` }))
    expect(useAppStore.getState().area).toBe(area)
  })

  // O Pista expandido em repouso publica --pista-overlap na coluna do shell
  // (PistaDock.test.tsx); a Home soma isso ao respiro de baixo do container que rola.
  it('o container que rola soma ao padding de baixo o quanto o Pista cobre', () => {
    const { container } = render(<OverviewArea />)
    const scroll = container.querySelector('main > .overflow-y-auto')
    expect(scroll).toHaveClass('pt-g10', 'pb-[calc(var(--spacing-g10)_+_var(--pista-overlap,0px))]')
    expect(scroll).not.toHaveClass('py-g10')
  })

  it('"Ver tudo →" das Bandeiras leva a Tarefas', () => {
    render(<OverviewArea />)
    fireEvent.click(screen.getByTestId('flags-see-all'))
    expect(useAppStore.getState().area).toBe('tasks')
  })
})
