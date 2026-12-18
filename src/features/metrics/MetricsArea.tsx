import { useEffect } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { useMetricsStore } from '@/store/metricsStore'
import type { MetricsWindow } from '../../../shared/types/ipc'
import { AgentOrchestrationMetrics } from './AgentOrchestrationMetrics'
import { ModelDistribution } from './ModelDistribution'
import { PerSessionTable } from './PerSessionTable'
import { ProjectBreakdown } from './ProjectBreakdown'
import { SessionTypeHistogram } from './SessionTypeHistogram'
import { TopToolsList } from './TopToolsList'
import { TotalsCards } from './TotalsCards'
import { TrendChart } from './TrendChart'

const WINDOWS: { id: MetricsWindow; label: string }[] = [
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'all', label: 'Tudo' },
]

// Aviso da página: cartão elevado com o ícone na cor do tom; o texto fica na cor
// normal para não pintar uma faixa colorida de ponta a ponta.
function Notice({ tone, children }: { tone: 'warning' | 'danger'; children: React.ReactNode }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className="material-elevated flex items-start gap-g2 rounded-card px-g3 py-g2 text-label"
      style={{ color: 'var(--color-text)' }}
    >
      <Icon
        as={AlertTriangle}
        size={16}
        className="mt-g0h shrink-0"
        style={{ color: `var(--color-${tone})` }}
      />
      <span>{children}</span>
    </div>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section
      className="flex flex-col gap-g3 rounded-panel border p-g4"
      style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
    >
      <h2 className="text-label font-medium" style={{ color: 'var(--color-text)' }}>
        {title}
      </h2>
      {children}
    </section>
  )
}

export function MetricsArea() {
  const window = useMetricsStore((s) => s.window)
  const snapshot = useMetricsStore((s) => s.snapshot)
  const loading = useMetricsStore((s) => s.loading)
  const progress = useMetricsStore((s) => s.progress)
  const error = useMetricsStore((s) => s.error)
  const load = useMetricsStore((s) => s.load)
  const refresh = useMetricsStore((s) => s.refresh)
  const startProgressWatch = useMetricsStore((s) => s.startProgressWatch)
  const stopProgressWatch = useMetricsStore((s) => s.stopProgressWatch)

  useEffect(() => {
    startProgressWatch()
    return stopProgressWatch
  }, [startProgressWatch, stopProgressWatch])

  useEffect(() => {
    void load(window)
  }, [load, window])

  const progressPct =
    progress && progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0

  // O breadcrumb da toolbar já nomeia a área; o cabeçalho guarda só os controles.
  return (
    <main aria-label="Métricas" className="flex flex-1 flex-col overflow-hidden">
      <header
        className="flex items-center justify-end border-b px-g4 py-g3"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <div className="flex items-center gap-g3">
          <div
            className="flex items-center gap-g1 rounded-control p-g0h"
            style={{ background: 'var(--color-surface-2)' }}
          >
            {WINDOWS.map((w) => {
              const active = w.id === window
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => void load(w.id)}
                  className={`rounded-control px-g3 py-g1 text-caption font-medium transition ${
                    active ? '' : 'hover:opacity-80'
                  }`}
                  style={{
                    background: active ? 'var(--color-surface)' : 'transparent',
                    color: active ? 'var(--color-accent)' : 'var(--color-text-dim)',
                  }}
                >
                  {w.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={loading}
            title="Re-escanear transcripts"
            className="flex items-center gap-g1 rounded-control border px-g3 py-g1 text-caption font-medium transition hover:opacity-80 disabled:opacity-50"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
          >
            <Icon as={RefreshCw} size={14} className={loading ? 'animate-spin' : undefined} />
            Atualizar
          </button>
        </div>
      </header>

      {progress && (
        <div className="px-g4 pt-g3">
          <div
            className="flex items-center justify-between text-caption"
            style={{ color: 'var(--color-text-dim)' }}
          >
            <span>
              Escaneando transcripts…{' '}
              <span className="numeric-tabular">
                {progress.processed}/{progress.total}
              </span>
            </span>
            <span className="numeric-tabular">{progressPct}%</span>
          </div>
          <span
            className="mt-g1 block h-g1 w-full overflow-hidden rounded-full"
            style={{ background: 'var(--color-surface-2)' }}
          >
            <span
              className="block h-full rounded-full transition-all"
              style={{ width: `${progressPct}%`, background: 'var(--color-accent-solid)' }}
            />
          </span>
        </div>
      )}

      {/* O padding de baixo soma o quanto o Pista expandido cobre (--pista-overlap). */}
      <div className="flex-1 overflow-y-auto px-g4 pt-g4 pb-[calc(var(--spacing-g4)_+_var(--pista-overlap,0px))]">
        {error && (
          <div className="mb-g4">
            <Notice tone="danger">Falha ao carregar métricas: {error}</Notice>
          </div>
        )}

        {!snapshot && loading && (
          <p className="text-label" style={{ color: 'var(--color-text-dim)' }}>
            Carregando métricas…
          </p>
        )}

        {snapshot && (
          <div className="flex flex-col gap-g4">
            {snapshot.unknownModels.length > 0 && (
              <Notice tone="warning">
                Custo parcial: {snapshot.unknownModels.length} modelo(s) sem preço (
                {snapshot.unknownModels.join(', ')}). O custo exibido pode estar subestimado.
              </Notice>
            )}

            <div className="flex flex-col gap-g3 lg:flex-row">
              <div className="min-w-0 flex-1">
                <TotalsCards totals={snapshot.totals} />
              </div>
              <ModelDistribution
                models={snapshot.modelDistribution}
                totalSessions={snapshot.totals.sessions}
              />
            </div>

            <Panel title="Tendência diária (tokens + custo)">
              <TrendChart perDay={snapshot.perDay} />
            </Panel>

            <div className="grid grid-cols-1 gap-g4 lg:grid-cols-2">
              <Panel title="Tipos de sessão">
                <SessionTypeHistogram buckets={snapshot.sessionTypeDistribution} />
              </Panel>
              <Panel title="Top ferramentas">
                <TopToolsList tools={snapshot.topTools} />
              </Panel>
            </div>

            <Panel title="Orquestração de agentes">
              <AgentOrchestrationMetrics
                totals={snapshot.totals}
                previousTotals={snapshot.previousTotals}
                subagentTypeDistribution={snapshot.subagentTypeDistribution}
              />
            </Panel>

            <Panel title="Sessões">
              <PerSessionTable rows={snapshot.perSession} />
            </Panel>

            <Panel title="Por projeto">
              <ProjectBreakdown rows={snapshot.perProject} />
            </Panel>
          </div>
        )}
      </div>
    </main>
  )
}
