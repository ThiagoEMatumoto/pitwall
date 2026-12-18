import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Gauge } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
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

function Note({ text }: { text: string }) {
  return <span className="text-label text-[var(--color-text-dim)]">{text}</span>
}

// Sem números para mostrar: o aviso no lugar deles.
function noteFor(status: UsageStatus | null): string | null {
  if (!status) return '—'
  if (status.state === 'no-token' || status.state === 'unauthorized') return 'entre no Claude Code'
  if (!status.fiveHour && !status.sevenDay) return 'indisponível'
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

// Item da toolbar que encolhe: é um container próprio (folha, sem popover dentro).
// Abaixo de 8rem o texto sai e fica o ícone, com o mesmo texto no title/aria-label.
function UsageSlot({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <div
      data-testid="usage-widget"
      title={summary}
      style={noDrag}
      className="@container/usage flex min-w-g6 shrink basis-[8.5rem] items-center justify-end"
    >
      <span
        role="img"
        aria-label={`Uso do Claude: ${summary}`}
        className="hidden text-[var(--color-text-dim)] @max-[8rem]/usage:flex"
      >
        <Icon as={Gauge} size={14} aria-hidden />
      </span>
      <div className="min-w-0 overflow-hidden whitespace-nowrap @max-[8rem]/usage:hidden">
        {children}
      </div>
    </div>
  )
}

export function UsageWidget() {
  const [status, setStatus] = useState<UsageStatus | null>(null)
  // Tick puramente pra re-renderizar e manter o countdown de reset vivo entre os
  // polls do status (que só chegam a cada ~60s). 30s = granularidade de minutos ok.
  const [, setTick] = useState(0)

  useEffect(() => {
    const unsub = usageApi.onStatus(setStatus)
    // get() reusa o cache do main (que já faz poll de 60s). No foco confiamos no
    // poll do main em vez de forçar fetch — forçar a cada foco estourava o rate
    // limit do endpoint.
    void usageApi.get().then(setStatus)
    const tick = setInterval(() => setTick((t) => t + 1), 30_000)
    return () => {
      unsub()
      clearInterval(tick)
    }
  }, [])

  const note = noteFor(status)
  if (!status || note !== null) {
    const text = note ?? '—'
    return (
      <UsageSlot summary={text}>
        <Note text={text} />
      </UsageSlot>
    )
  }

  return (
    <UsageSlot summary={usageSummary(status)}>
      <div className="flex items-center gap-g2 font-mono text-label tabular-nums">
        {status.fiveHour && <Indicator label="5h" window={status.fiveHour} stale={status.stale} />}
        {status.fiveHour && status.sevenDay && (
          <span aria-hidden="true" className="text-[var(--color-text-dim)]">
            ·
          </span>
        )}
        {status.sevenDay && <Indicator label="7d" window={status.sevenDay} stale={status.stale} />}
      </div>
    </UsageSlot>
  )
}
