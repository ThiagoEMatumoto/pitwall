import type { MetricsTotals } from '../../../shared/types/ipc'
import { fmtInt, fmtUsd } from './format'

function Card({
  label,
  value,
  hint,
  muted = false,
  className = '',
}: {
  label: string
  value: string
  hint?: string
  // Valor sem amostra na janela (ex.: taxa com denominador 0): vai em text-dim.
  muted?: boolean
  className?: string
}) {
  return (
    <div
      data-testid="totals-card"
      className={`flex flex-col gap-g1 rounded-panel border p-g4 ${className}`}
      style={{
        borderColor: 'var(--color-border)',
        background: 'var(--color-surface)',
      }}
    >
      <span className="text-caption" style={{ color: 'var(--color-text-dim)' }}>
        {label}
      </span>
      <span
        data-testid="totals-value"
        className="numeric-tabular text-title font-semibold"
        style={{ color: muted ? 'var(--color-text-dim)' : 'var(--color-text)' }}
      >
        {value}
      </span>
      {hint && (
        <span className="numeric-tabular text-caption" style={{ color: 'var(--color-text-dim)' }}>
          {hint}
        </span>
      )}
    </div>
  )
}

export function TotalsCards({ totals }: { totals: MetricsTotals }) {
  // Denominador do cache hit no produtor (metrics-totals.ts): cacheRead + input.
  const cacheSample = totals.cacheReadTokens + totals.inputTokens
  // 2 colunas abaixo de lg (900 px incluso), 3 em lg (ao lado do bloco Modelos) e
  // 5 em 2xl. O último card cobre o que sobra da linha em 2 e 3 colunas.
  return (
    <div
      data-testid="totals-grid"
      className="grid grid-cols-2 gap-g3 lg:grid-cols-3 2xl:grid-cols-5"
    >
      <Card label="Sessões" value={fmtInt(totals.sessions)} />
      <Card label="Turns" value={fmtInt(totals.turns)} />
      <Card label="Custo" value={fmtUsd(totals.costUsd)} hint="USD estimado" />
      <Card
        label="Cache hit"
        value={`${(totals.cacheHitRate * 100).toFixed(1)}%`}
        hint={`${fmtInt(totals.cacheReadTokens)} cache read`}
        muted={cacheSample === 0}
      />
      <Card
        label="Agent calls"
        value={fmtInt(totals.agentCalls)}
        hint={`${fmtInt(totals.skillCalls)} skill calls`}
        className="col-span-2 2xl:col-span-1"
      />
    </div>
  )
}
