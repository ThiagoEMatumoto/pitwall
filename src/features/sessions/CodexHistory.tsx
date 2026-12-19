import { History } from 'lucide-react'
import { useState } from 'react'
import { Dialog } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { sessionsApi } from '@/lib/ipc'
import { useAppStore } from '@/store/appStore'
import type { CodexHistoryItem } from '../../../shared/types/ipc'

export function CodexHistory() {
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<CodexHistoryItem[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function show() {
    setOpen(true)
    setError(null)
    setHistory(null)
    try {
      setHistory(await sessionsApi.codexHistory())
    } catch {
      setError('Não foi possível consultar o histórico local do Codex.')
    }
  }

  async function resume(id: string) {
    setBusy(id)
    setError(null)
    try {
      const session = await sessionsApi.resumeCodex(id)
      const store = useAppStore.getState()
      await store.refreshLiveSessions()
      const item = useAppStore.getState().liveSessions.find((s) => s.id === session.id)
      if (!item) throw new Error('Confira se o Codex iniciou na lista de sessões.')
      await store.focusOrOpenSession(item)
      setOpen(false)
    } catch (e) {
      setError(
        String(e instanceof Error ? e.message : e)
          .split('Error: ')
          .at(-1) || 'Falha ao retomar.',
      )
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <button
        className="flex items-center gap-g2 border-b border-border px-g3 py-g2 text-label text-text-dim hover:bg-surface-2 hover:text-text"
        type="button"
        onClick={() => void show()}
      >
        <Icon as={History} size={14} />
        Retomar Codex
      </button>
      <Dialog title="Retomar Codex" open={open} onClose={() => !busy && setOpen(false)}>
        {error && (
          <p role="alert" className="mb-g2 text-body text-danger">
            {error}
          </p>
        )}
        {!history && !error && <p role="status">Lendo histórico local…</p>}
        {history?.length === 0 && (
          <p className="text-body text-text-dim">
            Nenhuma sessão Codex encerrada. Envie uma mensagem pelo terminal do Pitwall para iniciar
            uma conversa.
          </p>
        )}
        {!!history?.length && (
          <>
            <p className="mb-g3 text-caption text-text-dim">
              Últimas 50 sessões encerradas. A retomada usa a pasta e a conversa originais. Sessões
              antigas ou sem histórico identificado ficam indisponíveis.
            </p>
            <ul className="max-h-[50vh] overflow-y-auto">
              {history.map((row) => (
                <li key={row.sessionId}>
                  <button
                    className="flex w-full items-center gap-g3 rounded-control p-g2 text-left enabled:hover:bg-surface-2 disabled:opacity-60"
                    type="button"
                    disabled={!!busy || !row.available}
                    onClick={() => void resume(row.sessionId)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body text-text">{row.title}</span>
                      <span className="block truncate text-caption text-text-dim">
                        {row.project ?? 'Sem projeto'} ·{' '}
                        {new Date(row.startedAt).toLocaleString('pt-BR')}
                      </span>
                    </span>
                    <span className="text-label text-text-dim">
                      {!row.available
                        ? 'Indisponível'
                        : busy === row.sessionId
                          ? 'Abrindo…'
                          : 'Retomar'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Dialog>
    </>
  )
}
