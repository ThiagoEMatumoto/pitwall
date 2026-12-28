import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { Download, RefreshCw, X } from 'lucide-react'
import { updatesApi } from '@/lib/ipc'
import { Icon } from '@/components/ui/Icon'
import { Button } from '@/components/ui/Button'
import type { UpdateCheckResult, UpdateFormat, UpdateStatus } from '../../../shared/types/ipc'

// Fora do componente: a pilha de toasts precisa saber se o card existe para
// contá-lo no teto e no "+N" (UpdateToast é um card dela, não um vizinho solto).
const useUpdateToastStore = create<{
  status: UpdateStatus | null
  dismissed: boolean
  // Só o estado 'available' carrega o format; guardamos pra exibir a nota de
  // Gatekeeper (mac) também no estado 'awaiting-install', que não tem format.
  format: UpdateFormat | undefined
}>(() => ({ status: null, dismissed: false, format: undefined }))

function receiveStatus(status: UpdateStatus) {
  useUpdateToastStore.setState((prev) => {
    const sameVersion =
      status.state === 'available' &&
      prev.status?.state === 'available' &&
      prev.status.version === status.version
    const progress = status.state === 'downloading' && prev.status?.state === 'downloading'
    return {
      status,
      dismissed: prev.dismissed && (sameVersion || progress),
      format: status.state === 'available' ? status.format : prev.format,
    }
  })
}

// The boot check can finish before AppShell mounts. Live events take precedence
// over the snapshot, even when the IPC reply arrives later.
export function useUpdateStatusFeed(): void {
  useEffect(() => {
    let acceptSnapshot = true
    const unsubscribe = updatesApi.onStatus((status) => {
      acceptSnapshot = false
      receiveStatus(status)
    })
    void updatesApi
      .getStatus()
      .then((status) => {
        if (acceptSnapshot && status) receiveStatus(status)
      })
      .catch(() => {})
    return () => {
      acceptSnapshot = false
      unsubscribe()
    }
  }, [])
}

export function useUpdateToastShown(): boolean {
  return useUpdateToastStore((s) => !!s.status && !s.dismissed)
}

export function UpdateSettings() {
  const status = useUpdateToastStore((s) => s.status)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<UpdateCheckResult | null>(null)

  async function check() {
    setChecking(true)
    setResult(null)
    try {
      setResult(await updatesApi.check())
    } catch {
      setResult('error')
    } finally {
      setChecking(false)
    }
  }

  if (status) return <UpdateToast inline />
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" loading={checking} onClick={() => void check()}>
        {checking ? 'Verificando…' : 'Verificar atualizações'}
      </Button>
      <span role="status" className="text-xs text-text-dim">
        {result === 'current' && 'O Pitwall está atualizado.'}
        {result === 'error' && 'Não foi possível verificar. Tente novamente.'}
        {result === 'disabled' && 'Disponível apenas no app instalado.'}
      </span>
    </div>
  )
}

export function UpdateToast({ inline = false }: { inline?: boolean }) {
  const { status, dismissed, format } = useUpdateToastStore()
  const setDismissed = (dismissed: boolean) => useUpdateToastStore.setState({ dismissed })

  if (!status || (dismissed && !inline)) return null

  const showGatekeeperNote =
    format === 'dmg' && (status.state === 'available' || status.state === 'awaiting-install')

  return (
    <div
      className={
        inline
          ? 'flex items-center gap-3 rounded-md border px-3 py-2 text-sm'
          : 'pointer-events-auto flex max-w-xs items-center gap-3 rounded-lg border px-3 py-2 text-sm shadow-lg'
      }
      style={{
        borderColor: 'var(--color-border)',
        background: 'var(--color-bg-elevated, var(--color-surface))',
        color: 'var(--color-text)',
      }}
    >
      <Icon
        as={
          status.state === 'downloaded' ||
          status.state === 'awaiting-install' ||
          status.state === 'installed'
            ? RefreshCw
            : Download
        }
        className="shrink-0 text-[var(--color-accent)]"
      />
      <div role="status" className="min-w-0 flex-1 break-words">
        {renderBody(status)}
        {showGatekeeperNote && (
          <span className="mt-1 block text-xs" style={{ color: 'var(--color-text-dim)' }}>
            no mac: clique com o botão direito no app → Abrir, na 1ª vez.
          </span>
        )}
      </div>
      {status.state === 'available' && (
        <button
          onClick={() => void updatesApi.apply()}
          className="shrink-0 rounded px-2 py-1 text-xs font-medium"
          style={{ background: 'var(--color-accent)', color: 'var(--color-bg)' }}
        >
          Atualizar
        </button>
      )}
      {status.state === 'downloaded' && (
        <button
          onClick={() => void updatesApi.install()}
          className="shrink-0 rounded px-2 py-1 text-xs font-medium"
          style={{ background: 'var(--color-accent)', color: 'var(--color-bg)' }}
        >
          Reiniciar e instalar
        </button>
      )}
      {status.state === 'installed' && (
        <button
          onClick={() => void updatesApi.install()}
          className="shrink-0 rounded px-2 py-1 text-xs font-medium"
          style={{ background: 'var(--color-accent)', color: 'var(--color-bg)' }}
        >
          Reiniciar agora
        </button>
      )}
      {status.state === 'awaiting-install' && (
        <button
          onClick={() => void updatesApi.openDownloads()}
          className="shrink-0 text-xs underline"
        >
          Abrir pasta
        </button>
      )}
      {status.state === 'error' && (
        <div className="flex shrink-0 flex-col items-end gap-1">
          <button
            onClick={() => void updatesApi.apply()}
            className="rounded px-2 py-1 text-xs font-medium"
            style={{ background: 'var(--color-accent)', color: 'var(--color-bg)' }}
          >
            Tentar novamente
          </button>
          <button
            onClick={() => void updatesApi.openDownloads()}
            className="text-[11px] underline"
            style={{ color: 'var(--color-text-dim)' }}
          >
            Abrir pasta do download
          </button>
        </div>
      )}
      {!inline && (
        <button
          onClick={() => setDismissed(true)}
          aria-label="Dispensar"
          className="flex shrink-0 items-center px-1"
          style={{ color: 'var(--color-text-dim)' }}
        >
          <Icon as={X} size={14} />
        </button>
      )}
    </div>
  )
}

function renderBody(status: UpdateStatus) {
  switch (status.state) {
    case 'available':
      return <span>Pitwall v{status.version} disponível</span>
    case 'downloading':
      return <span>Baixando atualização… ({status.percent}%)</span>
    case 'downloaded':
      return <span>Pitwall v{status.version} pronto para instalar</span>
    case 'installing':
      return <span>Instalando Pitwall v{status.version}…</span>
    case 'installed':
      return <span>Pitwall v{status.version} instalado. Reinicie para concluir.</span>
    case 'awaiting-install':
      return <span>Conclua a instalação e reabra o Pitwall.</span>
    case 'error':
      return (
        <span style={{ color: 'var(--color-text-dim)' }}>Falha ao atualizar. {status.message}</span>
      )
    default:
      return null
  }
}
