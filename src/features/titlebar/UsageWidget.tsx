import { useEffect, useState, type CSSProperties } from 'react'
import { usageApi } from '@/lib/ipc'
import type { UsageStatus, UsageWindow } from '../../../shared/types/ipc'

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

function formatCountdown(resetsAt: string): string {
  const ms = new Date(resetsAt).getTime() - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return 'agora'
  const mins = Math.floor(ms / 60_000)
  const days = Math.floor(mins / (60 * 24))
  const hours = Math.floor((mins % (60 * 24)) / 60)
  const rem = mins % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${rem}m`
  return `${rem}m`
}

function Indicator({
  label,
  window,
  stale,
}: {
  label: string
  window: UsageWindow
  stale?: boolean
}) {
  const util = Math.max(0, Math.min(100, window.utilization))
  const reset = formatCountdown(window.resetsAt)
  return (
    <span
      data-testid={`usage-${label}`}
      className={stale ? 'opacity-55' : undefined}
      title={`${label}: ${util.toFixed(0)}% • reseta em ${reset}${stale ? ' • desatualizado' : ''}`}
    >
      <span className="text-[var(--color-text-dim)]">{label}</span>{' '}
      <span className="text-[var(--color-text)]">{util.toFixed(0)}%</span>
    </span>
  )
}

// Sem números para mostrar: o aviso no lugar deles.
function noteFor(status: UsageStatus): string | null {
  if (status.state === 'no-token' || status.state === 'unauthorized') return 'Entre no Claude Code'
  if (!status.fiveHour && !status.sevenDay) return 'Indisponível'
  return null
}

function windowText(label: string, window: UsageWindow): string {
  return `${label} ${Math.max(0, Math.min(100, window.utilization)).toFixed(0)}%`
}

function usageSummary(status: UsageStatus): string {
  const parts = [
    status.fiveHour && windowText('5h', status.fiveHour),
    status.sevenDay && windowText('7d', status.sevenDay),
  ].filter(Boolean)
  return `${parts.join(' · ')}${status.stale ? ' (desatualizado)' : ''}`
}

// O texto do medidor: os números ou o aviso. A largura muda com ele, então a
// toolbar mede de novo quando ele muda.
export function usageText(status: UsageStatus | null): string {
  if (!status) return '—'
  return noteFor(status) ?? usageSummary(status)
}

export function useUsageStatus(): UsageStatus | null {
  const [status, setStatus] = useState<UsageStatus | null>(null)
  useEffect(() => {
    const unsub = usageApi.onStatus(setStatus)
    // get() reusa o cache do main (que já faz poll de 60s). No foco confiamos no
    // poll do main em vez de forçar fetch — forçar a cada foco estourava o rate
    // limit do endpoint.
    void usageApi.get().then(setStatus)
    return unsub
  }, [])
  return status
}

// Inteiro ou fora: sem modo só-ícone, porque o uso também está em Métricas. Quem
// decide é a TitleBar, pela sobra medida (o medidor é o primeiro a sair).
export function UsageWidget({
  status,
  hidden = false,
}: {
  status: UsageStatus | null
  hidden?: boolean
}) {
  // Tick puramente pra re-renderizar e manter o countdown de reset vivo entre os
  // polls do status (que só chegam a cada ~60s). 30s = granularidade de minutos ok.
  const [, setTick] = useState(0)
  useEffect(() => {
    const tick = setInterval(() => setTick((t) => t + 1), 30_000)
    return () => clearInterval(tick)
  }, [])

  const note = status ? noteFor(status) : '—'
  return (
    <div
      data-testid="usage-widget"
      role="group"
      aria-label="Uso do Claude"
      hidden={hidden}
      title={usageText(status)}
      style={noDrag}
      className="flex shrink-0 items-center whitespace-nowrap text-label"
    >
      {note !== null || !status ? (
        <span className="text-[var(--color-text-dim)]">{note}</span>
      ) : (
        <div className="flex items-center gap-g2 numeric-tabular">
          {status.fiveHour && (
            <Indicator label="5h" window={status.fiveHour} stale={status.stale} />
          )}
          {status.fiveHour && status.sevenDay && (
            <span aria-hidden="true" className="text-[var(--color-text-dim)]">
              ·
            </span>
          )}
          {status.sevenDay && (
            <Indicator label="7d" window={status.sevenDay} stale={status.stale} />
          )}
        </div>
      )}
    </div>
  )
}
