import { History } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { Input } from '@/components/ui/Input'
import { sessionsApi } from '@/lib/ipc'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { matchesQuery } from '@/lib/text-match'
import { useAppStore } from '@/store/appStore'
import { HistoryFilters, HistoryIdentity, historyIdentityText } from './HistoryFilters'
import { useHistoryList } from './useHistoryList'
import type { CodexHistoryItem } from '../../../shared/types/ipc'

export function CodexHistory() {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        className="flex items-center gap-g2 border-b border-border px-g3 py-g2 text-label text-text-dim hover:bg-surface-2 hover:text-text"
        type="button"
        onClick={() => setOpen(true)}
      >
        <Icon as={History} size={14} />
        Retomar Codex
      </button>
      {open && <CodexHistoryDialog onClose={() => setOpen(false)} />}
    </>
  )
}

function matchesCodexItem(row: CodexHistoryItem, query: string) {
  return !query || matchesQuery(query, row.title, row.project, historyIdentityText(row, true))
}

function CodexHistoryDialog({ onClose }: { onClose: () => void }) {
  const list = useHistoryList(sessionsApi.codexHistory, matchesCodexItem)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function resume(id: string) {
    setBusy(id)
    setError(null)
    try {
      await useAppStore.getState().resumeCodexFromHistory(id)
      onClose()
    } catch (err) {
      setError(ipcErrorMessage(err) || 'Falha ao retomar.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      title="Retomar Codex"
      open
      onClose={() => !busy && onClose()}
      widthClassName="w-[36rem]"
    >
      {list.failed && (
        <div role="alert" className="mb-g2 text-body text-danger">
          Não foi possível consultar o histórico local do Codex.{' '}
          <button type="button" className="text-accent" onClick={list.retry}>
            Tentar novamente
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mb-g2 text-body text-danger">
          {error}
        </p>
      )}
      {list.loading && <p role="status">Lendo histórico local…</p>}
      {!list.failed && !list.loading && list.count === 0 && (
        <p className="text-body text-text-dim">
          Nenhuma sessão encerrada. Inicie uma conversa com o Codex no Chat ou no Terminal.
        </p>
      )}
      {list.count > 0 && (
        <>
          <p className="mb-g3 text-caption text-text-dim">
            A retomada usa a pasta e a conversa originais. Sessões sem histórico identificado ficam
            indisponíveis.
          </p>
          <div className="mb-g3 flex items-center gap-g2">
            <Input
              aria-label="Buscar sessões do Codex"
              placeholder="Buscar por título ou projeto…"
              value={list.query}
              onChange={(e) => list.setQuery(e.target.value)}
            />
            <HistoryFilters value={list.filter} onChange={list.setFilter} hideProvider />
          </div>
          <div ref={list.listRef} className="max-h-[50vh] overflow-y-auto">
            {list.total === 0 && (
              <p className="py-g8 text-center text-label text-text-dim">
                Nenhuma sessão corresponde ao filtro.
              </p>
            )}
            <ul>
              {list.rows.map((row) => (
                <li key={row.sessionId}>
                  <button
                    className="flex w-full items-center gap-g3 rounded-control p-g2 text-left enabled:hover:bg-surface-2 disabled:opacity-60"
                    type="button"
                    disabled={!!busy || !row.available}
                    onClick={() => void resume(row.sessionId)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body text-text">{row.title}</span>
                      <span className="flex items-center gap-g2 text-caption text-text-dim">
                        <HistoryIdentity item={row} hideProvider />
                        <span className="truncate">{row.project ?? 'Sem projeto'}</span>
                        <span className="shrink-0">
                          {new Date(row.startedAt).toLocaleString('pt-BR')}
                        </span>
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
            {list.total > list.rows.length && (
              <Button variant="ghost" className="mt-g2 w-full" onClick={list.showMore}>
                Mostrar mais ({list.rows.length} de {list.total})
              </Button>
            )}
          </div>
        </>
      )}
    </Dialog>
  )
}
