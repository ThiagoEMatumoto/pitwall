import type { CSSProperties } from 'react'
import { useAppStore, type Area } from '@/store/appStore'
import { useOverviewStore } from '@/store/overviewStore'
import { FlagsCard } from './FlagsCard'
import { HomeHero } from './HomeHero'
import { TimingTower } from './TimingTower'
import { YourTurnCard } from './YourTurnCard'
import { useHomeMetrics } from './useHomeMetrics'
import { useOverview } from './useOverview'

// O que saiu da Home mora na área própria; a Home deixa só o caminho até lá.
// Tarefas ficam no "Ver tudo" das Bandeiras, e sessões no rodapé da Torre.
const SEE_ALL: ReadonlyArray<{ area: Area; label: string }> = [
  { area: 'metrics', label: 'Uso e custo' },
  { area: 'features', label: 'Features em foco' },
  { area: 'objectives', label: 'Objetivos' },
]

// Home (área default no boot), enxuta: hero com KPIs → torre de tempos ao lado de
// "sua vez" e bandeiras. Este componente não assina sessões vivas: cada bloco lê
// o seu recorte, senão o tick do stream re-renderizaria a Home inteira.
export function OverviewArea() {
  useOverview()
  const data = useOverviewStore((s) => s.data)
  const loading = useOverviewStore((s) => s.loading)
  const error = useOverviewStore((s) => s.error)
  const refresh = useOverviewStore((s) => s.refresh)
  const { snapshot, loading: metricsLoading } = useHomeMetrics()

  // Os breakpoints da Home são do container (/home), não da janela: Sidebar e
  // Equipe comem largura, e a 900px com a Equipe aberta sobram uns 480px.
  // O padding de baixo soma o quanto o Pista expandido cobre (--pista-overlap,
  // publicado pelo PistaDock): o fim da página fica alcançável sob o painel.
  return (
    <main className="@container/home flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto px-g5 pt-g10 pb-[calc(var(--spacing-g10)_+_var(--pista-overlap,0px))] @xl/home:px-g10">
        {error && (
          <div className="mx-auto mb-g4 max-w-6xl rounded-card border border-[var(--color-danger)] px-g3 py-g2 text-ui text-[var(--color-danger)]">
            {error}
          </div>
        )}
        {loading && !data && (
          <div className="py-g12 text-center text-ui text-[var(--color-text-dim)]">Carregando…</div>
        )}
        {data && (
          <div className="mx-auto flex max-w-6xl flex-col gap-g10">
            <div className="home-rise" style={{ '--i': 0 } as CSSProperties}>
              <HomeHero
                counts={data.counts}
                onRefresh={() => void refresh()}
                snapshot={snapshot}
                metricsLoading={metricsLoading}
              />
            </div>

            {/* grid-cols-1 explícito: na coluna implícita (auto) o texto nowrap do
                "Sua vez" alargava a trilha e a torre saía cortada, com rolagem. */}
            <div
              className="home-rise grid grid-cols-1 items-stretch gap-x-g6 gap-y-g10 @min-[60rem]/home:grid-cols-[minmax(0,1fr)_var(--spacing-g80)]"
              style={{ '--i': 1 } as CSSProperties}
            >
              <TimingTower />
              <div className="grid min-w-0 content-start gap-g6">
                <YourTurnCard />
                <FlagsCard pending={data.pending} />
              </div>
            </div>

            <SeeAllLinks />
          </div>
        )}
      </div>
    </main>
  )
}

function SeeAllLinks() {
  const setArea = useAppStore((s) => s.setArea)
  return (
    <nav
      aria-label="Ver tudo"
      data-testid="home-see-all"
      className="home-rise flex flex-wrap gap-x-g8 gap-y-g3 border-t border-[var(--color-hairline)] pt-g6"
      style={{ '--i': 2 } as CSSProperties}
    >
      {SEE_ALL.map(({ area, label }) => (
        <button
          key={area}
          type="button"
          data-area={area}
          onClick={() => setArea(area)}
          className="focus-ring group flex items-baseline gap-g2 text-ui"
        >
          <span className="text-[var(--color-text)]">{label}</span>{' '}
          <span className="text-[var(--color-text-dim)] transition group-hover:text-[var(--color-text)]">
            Ver tudo →
          </span>
        </button>
      ))}
    </nav>
  )
}
