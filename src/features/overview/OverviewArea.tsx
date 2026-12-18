import type { CSSProperties } from 'react'
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { useOverviewStore } from '@/store/overviewStore'
import { FeaturesFocus } from './FeaturesFocus'
import { FlagsCard } from './FlagsCard'
import { HomeGrid } from './HomeGrid'
import { HomeHero } from './HomeHero'
import { ObjectiveTree } from './ObjectiveTree'
import { TimingTower } from './TimingTower'
import { UsageChartCard } from './UsageChartCard'
import { UsageSideStats } from './UsageSideStats'
import { UsageStatsRow } from './UsageStatsRow'
import { YourTurnCard } from './YourTurnCard'
import { useHomeMetrics } from './useHomeMetrics'
import { useOverview } from './useOverview'

// Home (área default no boot). Em cima, o que o mockup "Híbrida" desenha: hero
// com KPIs → torre de tempos + "sua vez" e bandeiras → features em foco. Embaixo,
// tudo o que a Home já tinha: tiles e gráfico de uso, grid 2×2 e a árvore de
// objetivos. Este componente não assina sessões vivas: cada bloco lê o seu
// recorte, senão o tick do stream re-renderizaria a Home inteira.
export function OverviewArea() {
  useOverview()
  const data = useOverviewStore((s) => s.data)
  const loading = useOverviewStore((s) => s.loading)
  const error = useOverviewStore((s) => s.error)
  const refresh = useOverviewStore((s) => s.refresh)
  const { snapshot, loading: metricsLoading } = useHomeMetrics()
  const [treeOpen, setTreeOpen] = useState(false)

  // Os breakpoints da Home são do container (/home), não da janela: Sidebar e
  // Equipe comem largura, e a 900px com a Equipe aberta sobram uns 480px.
  return (
    <main className="@container/home flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto px-g5 py-g7 @xl/home:px-g10">
        {error && (
          <div className="mx-auto mb-g4 max-w-6xl rounded-card border border-[var(--color-danger)] px-g3 py-g2 text-ui text-[var(--color-danger)]">
            {error}
          </div>
        )}
        {loading && !data && (
          <div className="py-g12 text-center text-ui text-[var(--color-text-dim)]">Carregando…</div>
        )}
        {data && (
          <div className="mx-auto flex max-w-6xl flex-col gap-g6">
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
              className="home-rise grid grid-cols-1 items-stretch gap-g5 @min-[60rem]/home:grid-cols-[minmax(0,1fr)_22rem]"
              style={{ '--i': 1 } as CSSProperties}
            >
              <TimingTower />
              <div className="flex min-w-0 flex-col gap-g4">
                <YourTurnCard />
                <FlagsCard pending={data.pending} />
              </div>
            </div>

            <div className="home-rise" style={{ '--i': 2 } as CSSProperties}>
              <FeaturesFocus features={data.features} />
            </div>

            <UsageStatsRow snapshot={snapshot} loading={metricsLoading} />

            <div
              className="home-rise grid grid-cols-1 gap-g4 @3xl/home:grid-cols-3"
              style={{ '--i': 5 } as CSSProperties}
            >
              <UsageChartCard snapshot={snapshot} loading={metricsLoading} />
              <UsageSideStats snapshot={snapshot} loading={metricsLoading} />
            </div>

            <HomeGrid data={data} />

            <section className="home-rise" style={{ '--i': 10 } as CSSProperties}>
              <button
                type="button"
                onClick={() => setTreeOpen((open) => !open)}
                className="focus-ring flex items-center gap-g1 text-label font-semibold uppercase tracking-wider text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
              >
                <Icon
                  as={ChevronRight}
                  size={13}
                  className={`transition-transform ${treeOpen ? 'rotate-90' : ''}`}
                />
                Árvore de objetivos
              </button>
              {treeOpen && (
                <div className="mt-g2">
                  <ObjectiveTree nodes={data.objectives} />
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
