import type { ReactNode } from 'react'
import { Button } from '@/components/ui/primitives'
import { STATUS_LABEL } from '@/features/handoffs/HandoffCard'
import { EXEC_LABEL } from './room-labels'
import type { RoomProgress, RoomRepo, RoomSessionRow } from './room-model'
import { Glyph, SectionHead, rowGlyph } from './room-ui'

interface Props {
  hasMother: boolean
  repos: RoomRepo[]
  progress: RoomProgress
  filter: string | null
  onFilter: (sessionId: string | null) => void
  onPeek: (row: RoomSessionRow) => void
  onSeeMap: () => void
}

// A lateral: só as filhas, por repo. A mãe está no centro (RoomMotherPane).
export function RoomSessions(props: Props) {
  const { repos, progress } = props
  const rows = repos.flatMap((r) => r.rows)
  const total = rows.length
  return (
    <section aria-labelledby="room-sessions-h" className="min-h-0 overflow-auto p-g4">
      <SectionHead id="room-sessions-h" title="Filhas por repo">
        <button
          type="button"
          onClick={props.onSeeMap}
          className="focus-ring ml-auto text-label text-text-dim underline transition-colors duration-(--duration-fast) hover:text-text"
        >
          Ver no mapa
        </button>
      </SectionHead>
      {total === 0 ? (
        <p data-testid="room-children-empty" className="m-0 text-ui text-[var(--color-text-dim)]">
          {props.hasMother
            ? 'A mãe ainda não abriu filhas.'
            : 'As filhas aparecem aqui quando a mãe delegar.'}
        </p>
      ) : (
        <>
          {progress.total > 0 && <Progress progress={progress} />}
          {repos.map((repo) => (
            <div key={repo.repoId ?? repo.label} className="mt-g3">
              <div className="mb-g1 flex items-baseline justify-between px-g1">
                <span className="font-mono text-label text-[var(--color-text)]">
                  {repo.label || 'sem repo'}
                </span>
                <span className="text-caption tabular-nums text-[var(--color-text-dim)]">
                  {repo.rows.length}
                </span>
              </div>
              <ul className="m-0 list-none overflow-hidden rounded-card border border-[var(--color-border)] bg-[var(--color-surface)] p-0">
                {repo.rows.map((row, i) => (
                  <ChildRow
                    key={row.handoffId ?? row.sessionId ?? i}
                    row={row}
                    first={i === 0}
                    pressed={!!row.sessionId && props.filter === row.sessionId}
                    onFilter={props.onFilter}
                    onPeek={props.onPeek}
                  />
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
    </section>
  )
}

// Neutra: a barra mede o que já concluiu; a contagem de cada estado vem na legenda.
// "esperando você" já é o contador da fila: na legenda fica só no title.
function Progress({ progress }: { progress: RoomProgress }) {
  const { total, done, running, needsYou, stopped } = progress
  const counts = `${done}/${total} concluídas · ${running} andando · ${needsYou} esperando você${
    stopped > 0 ? ` · ${stopped} ${stopped === 1 ? 'parada' : 'paradas'}` : ''
  }`
  return (
    <div className="mt-g2" data-testid="room-progress">
      <div
        role="img"
        aria-label={`${done} concluídas, ${running} andando, ${needsYou} esperando você, ${stopped} paradas`}
        className="flex h-g1 overflow-hidden rounded-full bg-hairline"
      >
        {done > 0 && <i className="bg-text-dim" style={{ width: `${(100 * done) / total}%` }} />}
      </div>
      <div
        title={counts}
        className="mt-g1 flex flex-wrap gap-g3 text-caption tabular-nums text-[var(--color-text-dim)]"
      >
        <Legend>
          {done}/{total} concluídas
        </Legend>
        <Legend>{running} andando</Legend>
        {stopped > 0 && (
          <Legend>
            {stopped} {stopped === 1 ? 'parada' : 'paradas'}
          </Legend>
        )}
      </div>
    </div>
  )
}

function Legend({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-g1">
      <span aria-hidden className="h-g2 w-g2 rounded-control bg-text-dim" />
      {children}
    </span>
  )
}

function workLabel(row: RoomSessionRow): string | null {
  const work = row.work
  if (!work) return null
  if (work.resultUnread) return 'Concluída · resultado não lido pela mãe'
  return work.status === 'interrupted' && work.resumable ? 'Pausada' : STATUS_LABEL[work.status]
}

// O que sai da linha (status, modo, execução, última fala, mãe) vai junto para o title.
function rowDetails(row: RoomSessionRow): string {
  return [
    workLabel(row),
    row.readOnly ? 'leitura' : null,
    EXEC_LABEL[row.exec],
    row.lastText,
    row.motherTitle ? `de ${row.motherTitle}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export const READ_ONLY_HINT =
  'Não conta para a trava do diretório. Se você aprovar o plano dela, ela pode escrever pelo shell.'

function ReadOnlyTag() {
  return (
    <span
      data-testid="room-readonly"
      title={READ_ONLY_HINT}
      aria-label={`leitura: ${READ_ONLY_HINT}`}
    >
      leitura
    </span>
  )
}

function ChildRow({
  row,
  first,
  pressed,
  onFilter,
  onPeek,
}: {
  row: RoomSessionRow
  first: boolean
  pressed: boolean
  onFilter: (sessionId: string | null) => void
  onPeek: (row: RoomSessionRow) => void
}) {
  const ended = row.exec === 'ended' || row.exec === 'gone'
  const waitsOnYou = row.work?.status === 'needs_input' || row.exec === 'waiting'
  const work = workLabel(row)
  const details = rowDetails(row)
  return (
    <li
      data-testid="room-child-row"
      title={details}
      className={`flex items-center ${first ? '' : 'border-t border-[var(--color-border)]'}`}
    >
      <button
        type="button"
        aria-pressed={pressed}
        disabled={!row.sessionId}
        onClick={() => onFilter(pressed ? null : row.sessionId)}
        title={`${details}\nFiltrar a linha do tempo por ${row.title}`}
        className={`focus-ring flex min-w-0 flex-1 items-center gap-g2 py-g2 pr-g2 text-left transition-colors duration-(--duration-fast) ${
          row.depth === 2 ? 'pl-g6' : 'pl-g2'
        } ${
          pressed
            ? 'bg-[var(--color-surface-2)] shadow-[inset_2px_0_0_var(--color-accent)]'
            : 'hover:bg-fill-hover active:bg-fill-active'
        }`}
      >
        {/* Encerrada esmaece só o glifo: opacidade no texto derrubava o contraste a ~3,6:1. */}
        <span className={`inline-flex ${ended ? 'opacity-[0.62]' : ''}`}>
          <Glyph
            shape={rowGlyph(row)}
            color={waitsOnYou ? 'var(--color-flag-attention-fill)' : 'var(--color-text-dim)'}
          />
        </span>
        <span className="min-w-0 flex-1 truncate text-ui">
          {row.depth === 2 ? '↳ ' : ''}
          {row.title}
        </span>
        {/* Fora da vista, mas no nome acessível: o title não chega a quem usa leitor de tela. */}
        <span className="sr-only">
          {work && <>, {work}</>}
          {row.readOnly && (
            <>
              , <ReadOnlyTag />
            </>
          )}
          , <span data-testid="room-exec">{EXEC_LABEL[row.exec]}</span>
          {row.lastText && (
            <>
              , <span data-testid="room-last-text">{row.lastText}</span>
            </>
          )}
          {row.motherTitle && (
            <>
              , <span data-testid="room-child-mother">de {row.motherTitle}</span>
            </>
          )}
        </span>
      </button>
      <Button
        variant="secondary"
        size="sm"
        className="mr-g2 shrink-0"
        aria-label={`Peek em ${row.title}`}
        disabled={!row.handoffId && !row.sessionId}
        onClick={() => onPeek(row)}
      >
        Peek
      </Button>
    </li>
  )
}
