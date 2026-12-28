import { useCallback, useState } from 'react'
import { Dialog } from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { sessionsApi } from '@/lib/ipc'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { matchesQuery } from '@/lib/text-match'
import { relativeTime } from '@/lib/time'
import { useAppStore } from '@/store/appStore'
import { HistoryFilters, HistoryIdentity, historyIdentityText } from './HistoryFilters'
import { useHistoryList } from './useHistoryList'
import { SessionFeatureChip } from './SessionFeatureChip'
import { SpawnSessionDialog } from './SpawnSessionDialog'
import type { Repo, SessionSummary } from '../../../shared/types/ipc'

interface Props {
  repo: Repo
  projectName: string
  projectIcon: string | null
  projectColor: string | null
  open: boolean
  onClose: () => void
}

type StatusFilter = 'all' | 'live' | 'ended'

const STATUS_DOT: Record<SessionSummary['status'], string> = {
  working: 'bg-success',
  waiting: 'bg-warning',
  idle: 'bg-accent',
  ended: 'bg-text-dim',
}

const STATUS_LABEL: Record<SessionSummary['status'], string> = {
  working: 'trabalhando',
  waiting: 'aguardando',
  idle: 'ocioso',
  ended: 'encerrada',
}

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'Todas' },
  { id: 'live', label: 'Ao vivo' },
  { id: 'ended', label: 'Encerradas' },
]

export function SessionsModal(props: Props) {
  return props.open ? <RepoSessions key={props.repo.id} {...props} /> : null
}

function RepoSessions({ repo, projectName, projectIcon, projectColor, onClose }: Props) {
  const [status, setStatus] = useState<StatusFilter>('all')
  const load = useCallback(() => sessionsApi.listByRepo(repo.id), [repo.id])
  const matches = useCallback(
    (s: SessionSummary, q: string) => {
      if (status === 'live' && !s.isLive) return false
      if (status === 'ended' && s.isLive) return false
      return !q || matchesQuery(q, s.name, s.title, historyIdentityText(s), repo.label)
    },
    [status, repo.label],
  )
  const list = useHistoryList(load, matches)
  const [spawnOpen, setSpawnOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const openSession = useAppStore((s) => s.openSession)

  async function openItem(item: SessionSummary) {
    setBusy(item.id)
    setError(null)
    try {
      const store = useAppStore.getState()
      if (item.isLive) {
        const findLive = () =>
          useAppStore
            .getState()
            .liveSessions.find((s) =>
              item.provider === 'codex' ? s.id === item.id : s.ccSessionId === item.ccSessionId,
            )
        let live = findLive()
        if (!live) {
          await store.refreshLiveSessions()
          live = findLive()
        }
        if (!live)
          throw new Error('A sessão saiu da lista ao vivo. Reabra o histórico para atualizar.')
        await store.focusOrOpenSession(live)
      } else if (item.provider === 'codex') {
        await store.resumeCodexFromHistory(item.id)
      } else {
        await store.resumeSession(repo, projectName, projectIcon, projectColor, item.ccSessionId)
      }
      onClose()
    } catch (err) {
      setError(ipcErrorMessage(err) || 'Não foi possível abrir a sessão.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      title={`Sessões · ${repo.label}`}
      widthClassName="w-[40rem]"
    >
      <div className="mb-g3 flex items-center gap-g2">
        <Input
          aria-label="Buscar sessões"
          placeholder="Buscar por nome…"
          value={list.query}
          onChange={(e) => list.setQuery(e.target.value)}
        />
        <Button
          variant="primary"
          className="shrink-0"
          disabled={!!busy}
          onClick={() => setSpawnOpen(true)}
        >
          + Nova
        </Button>
      </div>

      <SpawnSessionDialog
        open={spawnOpen}
        onClose={() => setSpawnOpen(false)}
        repo={repo}
        onConfirm={(options) => {
          void openSession(repo, projectName, projectIcon, projectColor, undefined, options)
          setSpawnOpen(false)
          onClose()
        }}
      />

      <div className="mb-g3 flex flex-wrap items-center justify-between gap-g2">
        <div className="flex items-center gap-g1">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={status === f.id}
              onClick={() => setStatus(f.id)}
              className={`rounded-control px-g2 py-g1 text-caption transition ${
                status === f.id
                  ? 'bg-surface-2 text-text'
                  : 'text-text-dim hover:bg-surface-2/60 hover:text-text'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <HistoryFilters value={list.filter} onChange={list.setFilter} />
      </div>

      {list.failed && (
        <div role="alert" className="mb-g2 text-body text-danger">
          Não foi possível carregar as sessões deste repositório.{' '}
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

      <div ref={list.listRef} className="max-h-[24rem] overflow-y-auto">
        {list.loading && (
          <div role="status" className="py-g7 text-center text-caption text-text-dim">
            Carregando…
          </div>
        )}

        {!list.failed && !list.loading && list.total === 0 && (
          <div className="py-g8 text-center text-label text-text-dim">
            {list.count === 0
              ? 'Nenhuma sessão neste repo ainda.'
              : 'Nenhuma sessão corresponde ao filtro.'}
          </div>
        )}

        <ul className="flex flex-col gap-px">
          {list.rows.map((s) => (
            <li
              key={s.id}
              className="flex items-center justify-between gap-g3 rounded-control px-g2 py-g2 transition hover:bg-surface-2/60"
            >
              <div className="flex min-w-0 flex-1 items-center gap-g2">
                <span
                  className={`size-g2 shrink-0 rounded-full ${STATUS_DOT[s.status]} ${
                    s.isLive ? '' : 'opacity-40'
                  }`}
                  title={STATUS_LABEL[s.status]}
                />
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-g2">
                    <span className="truncate text-label text-text">
                      {s.name || s.title || '(sem nome)'}
                    </span>
                    <SessionFeatureChip sessionId={s.id} featureId={s.featureId} density="chip" />
                  </div>
                  <div className="flex min-w-0 items-center gap-g2 text-caption text-text-dim">
                    <HistoryIdentity item={s} />
                    <span className="shrink-0">
                      {s.isLive ? STATUS_LABEL[s.status] : 'encerrada'} ·{' '}
                      {s.isLive ? 'ao vivo' : relativeTime(s.lastActivityAt)}
                    </span>
                  </div>
                </div>
              </div>
              <Button
                variant="ghost"
                className="shrink-0"
                loading={busy === s.id}
                disabled={!!busy || (!s.isLive && s.isResumable === false)}
                onClick={() => void openItem(s)}
              >
                {s.isLive ? 'Focar' : s.isResumable === false ? 'Indisponível' : 'Retomar'}
              </Button>
            </li>
          ))}
        </ul>
        {list.total > list.rows.length && (
          <Button variant="ghost" className="mt-g2 w-full" onClick={list.showMore}>
            Mostrar mais ({list.rows.length} de {list.total})
          </Button>
        )}
      </div>
    </Dialog>
  )
}
