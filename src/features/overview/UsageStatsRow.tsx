import type { CSSProperties, ReactNode } from 'react'
import { selectRecentUsage, selectTodayUsage } from '../../../shared/home-selectors'
import type { MetricsSnapshot } from '../../../shared/types/ipc'
import { fmtInt, fmtTokens, fmtUsd } from './usage-format'

// Faixa de 4 tiles de uso do Claude: custo hoje · custo 7d (delta vs 7d
// anteriores) · tokens 7d · sessões/turnos 7d. Skeleton no loading inicial.
export function UsageStatsRow({
  snapshot,
  loading,
}: {
  snapshot: MetricsSnapshot | null
  loading: boolean
}) {
  if (loading && !snapshot) {
    return (
      <div className="grid grid-cols-2 gap-g4 @3xl/home:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="material-base rounded-sheet border border-[var(--color-hairline)] shadow-elevation-1 animate-pulse px-g5 py-g4">
            <div className="h-3 w-20 rounded-control bg-[var(--color-surface-2)]" />
            <div className="mt-g3 h-8 w-24 rounded-control bg-[var(--color-surface-2)]" />
          </div>
        ))}
      </div>
    )
  }
  if (!snapshot) return null

  const now = Date.now()
  const today = selectTodayUsage(snapshot.perDay, now)
  const { current, costDeltaPct } = selectRecentUsage(snapshot.perDay, now)
  // cacheHitRate é do snapshot 30d (não há breakdown de cache por dia no
  // perDay) — taxa estável o suficiente pra servir de sub-métrica do tile.
  const cachePct = Math.round(snapshot.totals.cacheHitRate * 100)

  return (
    <div className="grid grid-cols-2 gap-g4 @3xl/home:grid-cols-4">
      <StatTile index={1} label="Custo hoje" value={fmtUsd(today.costUsd)} sub={`${fmtTokens(today.tokens)} tokens`} />
      <StatTile
        index={2}
        label="Custo 7d"
        value={fmtUsd(current.costUsd)}
        chip={costDeltaPct !== null ? <DeltaChip pct={costDeltaPct} /> : undefined}
        sub="vs 7d anteriores"
      />
      <StatTile index={3} label="Tokens 7d" value={fmtTokens(current.tokens)} sub={`cache hit ${cachePct}%`} />
      <StatTile
        index={4}
        label="Sessões 7d"
        value={fmtInt(current.sessions)}
        sub={`${fmtInt(current.turns)} turnos`}
      />
    </div>
  )
}

function StatTile({
  index,
  label,
  value,
  sub,
  chip,
}: {
  index: number
  label: string
  value: string
  sub?: string
  chip?: ReactNode
}) {
  return (
    <div
      className="home-rise rounded-panel border border-[var(--color-border)] px-g4 py-3.5 transition hover:-translate-y-0.5 hover:border-[var(--color-accent-dim)]/45"
      style={{
        '--i': index,
        background:
          'linear-gradient(180deg, color-mix(in srgb, var(--color-surface-2) 60%, transparent), color-mix(in srgb, var(--color-surface) 35%, transparent))',
      } as CSSProperties}
    >
      <div className="flex items-center justify-between gap-g2">
        <span className="text-caption font-medium text-[var(--color-text-dim)]">{label}</span>
        {chip}
      </div>
      <div className="mt-1.5 text-display font-bold leading-none tabular-nums tracking-[-0.03em] text-[var(--color-text)]">
        {value}
      </div>
      {sub && (
        <div className="mt-1.5 font-mono text-caption text-[var(--color-text-dim)]">{sub}</div>
      )}
    </div>
  )
}

// Custo subindo = vermelho, caindo = verde.
function DeltaChip({ pct }: { pct: number }) {
  const up = pct >= 0
  const color = up ? 'var(--color-danger)' : 'var(--color-success)'
  return (
    <span
      className="rounded-full px-g2 py-0.5 font-mono text-caption font-medium tabular-nums"
      style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      {up ? '+' : ''}
      {pct.toFixed(0)}%
    </span>
  )
}
