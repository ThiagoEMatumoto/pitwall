import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { MetricsTotals } from '../../../shared/types/ipc'
import { ORCH_KPI } from '../../../shared/metrics-targets'
import {
  bandFor,
  computeDelta,
  formatDelta,
  formatPct,
  kpiStatus,
  orchestrationSamples,
} from './orchestration-kpi'
import type { BandTone } from './orchestration-kpi'

const AXIS_COLOR = 'var(--color-text-dim)'

const BAND_COLOR: Record<BandTone, string> = {
  good: 'var(--color-success)',
  watch: 'var(--color-warning)',
  bad: 'var(--color-danger)',
}

function KpiCard({
  label,
  value,
  target,
  baseline,
  previous,
  sample,
  banded,
  className = '',
}: {
  label: string
  value: number
  target: number
  baseline: number
  previous?: number
  // Denominador do KPI na janela. Sem amostra o 0.0% não é resultado ruim: fica
  // em text-dim e sem delta, e a cor semântica só entra quando há amostra.
  sample: number
  // Quando true, a cor do valor vem das health bands (good/watch/bad) em vez
  // do binário above/below de kpiStatus.
  banded?: boolean
  className?: string
}) {
  const hasSample = sample > 0
  const status = kpiStatus(value, target)
  const valueColor = !hasSample
    ? 'var(--color-text-dim)'
    : banded
      ? BAND_COLOR[bandFor(value).tone]
      : status === 'above'
        ? 'var(--color-success)'
        : 'var(--color-danger)'
  const delta = hasSample ? computeDelta(value, previous) : null

  const deltaColor =
    delta == null
      ? undefined
      : delta.dir === 'up'
        ? 'var(--color-success)'
        : delta.dir === 'down'
          ? 'var(--color-danger)'
          : 'var(--color-text-dim)'
  const deltaArrow = delta == null ? '' : delta.dir === 'up' ? '▲' : delta.dir === 'down' ? '▼' : '—'

  const scale = Math.max(target * 1.5, value, 0.001)
  const fillPct = Math.min(value / scale, 1) * 100
  const targetPct = Math.min(target / scale, 1) * 100
  const baselinePct = Math.min(baseline / scale, 1) * 100

  return (
    <div
      className={`flex flex-col gap-g2 rounded-panel border p-g4 ${className}`}
      style={{
        borderColor: 'var(--color-border)',
        background: 'var(--color-surface)',
      }}
    >
      <span className="text-caption" style={{ color: 'var(--color-text-dim)' }}>
        {label}
      </span>

      <div className="flex items-baseline gap-g2">
        <span
          data-testid="kpi-value"
          className="numeric-tabular text-title font-semibold"
          style={{ color: valueColor }}
        >
          {formatPct(value)}
        </span>
        {delta && (
          <span
            data-testid="kpi-delta"
            className="numeric-tabular text-caption font-medium"
            style={{ color: deltaColor }}
          >
            {deltaArrow} {formatDelta(delta)}
          </span>
        )}
      </div>

      <div
        className="relative h-g1 w-full overflow-hidden rounded-full"
        style={{ background: 'var(--color-surface-2)' }}
      >
        <div
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: `${fillPct}%`, background: valueColor }}
        />
        <div
          data-testid="kpi-baseline-marker"
          className="absolute inset-y-0 w-px"
          style={{ left: `${baselinePct}%`, background: 'var(--color-text-dim)' }}
        />
        <div
          data-testid="kpi-target-marker"
          className="absolute inset-y-0 w-px"
          style={{ left: `${targetPct}%`, background: 'var(--color-text)' }}
        />
      </div>

      <span
        data-testid="kpi-target"
        className="numeric-tabular text-caption"
        style={{ color: 'var(--color-text-dim)' }}
      >
        Meta &gt; {formatPct(target)}
      </span>
    </div>
  )
}

export function AgentOrchestrationMetrics({
  totals,
  previousTotals,
  subagentTypeDistribution,
}: {
  totals: MetricsTotals
  previousTotals?: MetricsTotals
  subagentTypeDistribution: { type: string; count: number }[]
}) {
  const hasData = subagentTypeDistribution.length > 0
  const samples = orchestrationSamples(totals)

  return (
    <div className="flex flex-col gap-g4">
      {/* 2 colunas abaixo de lg (900 px incluso): o 3º KPI ocupa a linha inteira. */}
      <div data-testid="orchestration-kpi-grid" className="grid grid-cols-2 gap-g3 lg:grid-cols-3">
        <KpiCard
          label={ORCH_KPI.parallelization.label}
          value={totals.parallelizationRatio}
          target={ORCH_KPI.parallelization.target}
          baseline={ORCH_KPI.parallelization.baseline}
          previous={previousTotals?.parallelizationRatio}
          sample={samples.parallelization}
        />
        <KpiCard
          label={ORCH_KPI.delegation.label}
          value={totals.inlineDelegationRatio}
          target={ORCH_KPI.delegation.target}
          baseline={ORCH_KPI.delegation.baseline}
          previous={previousTotals?.inlineDelegationRatio}
          sample={samples.delegation}
        />
        <KpiCard
          label={ORCH_KPI.managerMode.label}
          value={totals.managerModeScore}
          target={ORCH_KPI.managerMode.target}
          baseline={ORCH_KPI.managerMode.baseline}
          previous={previousTotals?.managerModeScore}
          sample={samples.managerMode}
          banded
          className="col-span-2 lg:col-span-1"
        />
      </div>

      {hasData ? (
        <div className="numeric-tabular" style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <BarChart
              data={subagentTypeDistribution}
              margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
              <XAxis
                dataKey="type"
                tick={{ fontSize: 11, fill: AXIS_COLOR }}
                stroke="var(--color-border)"
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 11, fill: AXIS_COLOR }}
                stroke="var(--color-border)"
              />
              <Tooltip
                cursor={{ fill: 'var(--color-surface-2)', opacity: 0.4 }}
                contentStyle={{
                  background: 'var(--color-surface-2)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 8,
                  fontSize: 12,
                  color: 'var(--color-text)',
                }}
                itemStyle={{ color: 'var(--color-text)' }}
                labelStyle={{ color: 'var(--color-text-dim)' }}
                formatter={(value) => [Number(value).toLocaleString('pt-BR'), 'Invocações']}
              />
              <Bar dataKey="count" radius={[4, 4, 0, 0]} fill="var(--color-accent-solid)" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="text-label" style={{ color: 'var(--color-text-dim)' }}>
          Sem invocações de subagente na janela.
        </p>
      )}
    </div>
  )
}
