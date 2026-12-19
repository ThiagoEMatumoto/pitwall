import { useEffect, useState, type CSSProperties } from 'react'
import { usageApi } from '@/lib/ipc'
import type { UsageStatus, UsageWindow } from '../../../shared/types/ipc'

const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties
type Provider = 'Claude' | 'Codex'
type Usage = Record<Provider, UsageStatus | null>
const providers = ['Claude', 'Codex'] as const

function formatCountdown(resetsAt: string): string {
  const ms = new Date(resetsAt).getTime() - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return 'agora'
  const mins = Math.ceil(ms / 60_000)
  const days = Math.floor(mins / (60 * 24))
  const hours = Math.floor((mins % (60 * 24)) / 60)
  const rem = mins % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${rem}m`
  return `${rem}m`
}

function percent(window: UsageWindow): string {
  return `${Math.max(0, Math.min(100, window.utilization)).toFixed(0)}%`
}

function Indicator({
  provider,
  label,
  window,
  stale,
}: {
  provider: Provider
  label: '5h' | '7d'
  window: UsageWindow
  stale?: boolean
}) {
  const reset = formatCountdown(window.resetsAt)
  const hint = `${provider} · ${label} · ${percent(window)} usado · renova em ${reset}${stale ? ' · desatualizado' : ''}`
  return (
    <span
      data-testid={provider === 'Claude' ? `usage-${label}` : `usage-codex-${label}`}
      className={label === '7d' ? 'col-start-3' : 'col-start-2'}
      title={hint}
    >
      <span className="text-[var(--color-text-dim)]">{label}</span>{' '}
      <span className="font-medium text-[var(--color-text)]">{percent(window)}</span>
      {stale && <span aria-label="desatualizado"> *</span>}
    </span>
  )
}

function noteFor(provider: Provider, status: UsageStatus | null): string | null {
  if (!status) return '—'
  if (provider === 'Claude' && (status.state === 'no-token' || status.state === 'unauthorized'))
    return 'Entre no Claude Code'
  if (!status.fiveHour && !status.sevenDay) return 'Sem dados'
  return null
}

function summary(provider: Provider, status: UsageStatus | null): string {
  const note = noteFor(provider, status)
  if (note || !status) return `${provider} ${note}`
  const parts = [
    status.fiveHour && `5h ${percent(status.fiveHour)}`,
    status.sevenDay && `7d ${percent(status.sevenDay)}`,
  ].filter(Boolean)
  return `${provider} ${parts.join(' · ')}${status.stale ? ' (desatualizado)' : ''}`
}

// As duas linhas entram na chave de medição da toolbar.
export function usageText(usage: Usage): string {
  return providers.map((provider) => summary(provider, usage[provider])).join('\n')
}

export function useUsageStatus(): Usage {
  const [claude, setClaude] = useState<UsageStatus | null>(null)
  const [codex, setCodex] = useState<UsageStatus | null>(null)
  useEffect(() => {
    let active = true
    let received = false
    let timer: ReturnType<typeof setTimeout>
    const unavailable = (): UsageStatus => ({ state: 'error', fetchedAt: Date.now() })
    const unsub = usageApi.onStatus((status) => {
      received = true
      setClaude(status)
    })
    void usageApi.get().catch(unavailable).then((status) => {
      if (active && !received) setClaude(status)
    })
    // O Codex lê só os arquivos locais. Não acione o endpoint do Claude nesse intervalo.
    async function updateCodex() {
      const status = await usageApi.getCodex().catch(unavailable)
      if (!active) return
      setCodex(status)
      timer = setTimeout(updateCodex, 60_000)
    }
    void updateCodex()
    return () => {
      active = false
      clearTimeout(timer)
      unsub()
    }
  }, [])
  return { Claude: claude, Codex: codex }
}

export function UsageWidget({ status, hidden = false }: { status: Usage; hidden?: boolean }) {
  return (
    <div
      data-testid="usage-widget"
      role="group"
      aria-label="Uso por provedor"
      hidden={hidden}
      title={usageText(status)}
      style={noDrag}
      className="grid shrink-0 grid-cols-[auto_auto_auto] items-center gap-x-g2 whitespace-nowrap text-label leading-g4 numeric-tabular"
    >
      {providers.map((provider) => {
        const usage = status[provider]
        const note = noteFor(provider, usage)
        return (
          <div
            key={provider}
            className="col-span-full grid grid-cols-subgrid items-center"
            role="group"
            aria-label={`Uso do ${provider}`}
          >
            <span className="font-medium text-[var(--color-text)]">{provider}</span>
            {note ? (
              <span
                className="col-span-2 text-[var(--color-text-dim)]"
                title={provider === 'Codex' && usage ? 'Sem limite informado nas sessões locais do Codex' : undefined}
              >
                {note}
              </span>
            ) : (
              <>
                {usage?.fiveHour && (
                  <Indicator provider={provider} label="5h" window={usage.fiveHour} stale={usage.stale} />
                )}
                {usage?.sevenDay && (
                  <Indicator provider={provider} label="7d" window={usage.sevenDay} stale={usage.stale} />
                )}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
