import type { ReactNode } from 'react'
import type { MetricsSnapshot } from '../../../shared/types/ipc'
import { heroKpis, sparkPath } from './home-model'
import { fmtInt, fmtTokens, fmtUsd } from './usage-format'

const SPARK_W = 96
const SPARK_H = 14

// Três números à direita do hero (janela do useHomeMetrics). Sem snapshot, "—":
// zero seria afirmar que não houve uso. Sparkline só com algum token na semana:
// uma linha reta no zero desenha um dado que não existe.
export function HeroKpis({
  snapshot,
  loading,
}: {
  snapshot: MetricsSnapshot | null
  loading: boolean
}) {
  const kpis = snapshot ? heroKpis(snapshot.perDay, Date.now()) : null
  const pending = loading && !snapshot
  const hasTokens = kpis?.tokensPerDay.some((v) => v > 0) ?? false

  return (
    <div
      data-testid="home-kpis"
      aria-busy={pending || undefined}
      className="grid grid-cols-3 gap-g8 pb-g1 @max-lg/home:grid-cols-2 @max-lg/home:gap-y-g3"
    >
      <Kpi
        label="Custo hoje"
        value={kpis ? fmtUsd(kpis.costToday) : '—'}
        sub={kpis?.costVsAvgPct != null ? <CostDelta pct={kpis.costVsAvgPct} /> : null}
      />
      <Kpi
        label="Tokens 7d"
        value={kpis ? fmtTokens(kpis.tokens7d) : '—'}
        sub={kpis && hasTokens ? <Sparkline values={kpis.tokensPerDay} /> : null}
      />
      <Kpi
        label="Sessões 7d"
        value={kpis ? fmtInt(kpis.sessions7d) : '—'}
        sub={kpis ? `${fmtInt(kpis.sessionsPerDay)} por dia` : null}
      />
    </div>
  )
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: ReactNode }) {
  return (
    <div className="flex flex-col gap-g1">
      <span className="text-caption text-[var(--color-text-dim)]">{label}</span>
      <span className="text-title font-medium numeric-tabular text-[var(--color-text)]">{value}</span>
      <span className="flex h-g4 items-center text-caption numeric-tabular text-[var(--color-text-dim)]">
        {sub}
      </span>
    </div>
  )
}

// Custo caindo é bom (verde), subindo é alerta; a seta e o texto dizem o mesmo.
function CostDelta({ pct }: { pct: number }) {
  const down = pct < 0
  return (
    <span
      data-testid="home-kpi-cost-delta"
      className={down ? 'text-[var(--color-success)]' : 'text-[var(--color-danger)]'}
    >
      {down ? '▼' : '▲'} {Math.abs(Math.round(pct))}% vs média 7d
    </span>
  )
}

function Sparkline({ values }: { values: number[] }) {
  return (
    <svg
      width={SPARK_W}
      height={SPARK_H}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      aria-label="Tokens por dia nos últimos 7 dias"
      role="img"
    >
      <path d={sparkPath(values, SPARK_W, SPARK_H)} />
    </svg>
  )
}
