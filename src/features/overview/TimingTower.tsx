import { useMemo, type CSSProperties, type KeyboardEvent } from 'react'
import { Button, Surface } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { reasonMeta } from '@/features/session-switcher/AttentionPopover'
import { openAttentionItem, useAttentionQueue } from '@/features/session-switcher/useAttentionQueue'
import { useVisibleLiveSessionsCore } from '@/features/session-switcher/useGlobalSessions'
import { openSessionById } from '@/features/sessions/open-session'
import { useSessionGraphStore } from '@/features/sessions/session-graph-store'
import { useAppStore } from '@/store/appStore'
import { ActivityElapsed, ElapsedText, useSessionLastText } from './home-live'
import { SectionLabel } from './home-ui'
import {
  attentionActionLabel,
  attentionKindLabel,
  buildTowerRows,
  speechLines,
  TOWER_LIMIT,
  TOWER_STATE_LABEL,
  type TowerRow,
  type TowerState,
} from './tower-model'

// Com pouca largura (container /tower) sai primeiro Última ação (< 32rem) e depois
// Tempo (< 24rem). Pos, Sessão e Estado ficam sempre, e o estado sempre escrito.
// Célula escondida sai do grid, por isso o template muda junto com ela. Larguras
// fixas em tokens: pos 28, tempo 64, estado 128 (cabe o "Revisar plano").
const COLS = cx(
  'grid items-center gap-x-g2',
  'grid-cols-[var(--spacing-g7)_minmax(0,1fr)_var(--spacing-g32)]',
  '@min-[24rem]/tower:grid-cols-[var(--spacing-g7)_minmax(0,1fr)_var(--spacing-g16)_var(--spacing-g32)]',
  '@min-[32rem]/tower:grid-cols-[var(--spacing-g7)_minmax(0,1.4fr)_minmax(0,1.3fr)_var(--spacing-g16)_var(--spacing-g32)]',
)
const LAST_ACTION_CELL = 'hidden truncate @min-[32rem]/tower:block'
const TIME_CELL = 'hidden @min-[24rem]/tower:block'

const STATE_DOT: Record<TowerState, string> = {
  'your-turn': 'bg-flag-attention-fill',
  error: 'bg-flag-error',
  running: 'bg-flag-running shadow-[0_0_10px_var(--color-flag-running)]',
  idle: 'bg-[var(--color-text-dim)]',
}

// Texto de "sua vez" (posição, tempo, estado): amarelo nos escuros; no Claro a
// cor de texto, com o âmbar só na barra e no ponto, como no shell (a bandeira de
// texto do Claro é ouro escuro e fazia dois tons ao lado da barra âmbar).
const YOUR_TURN_TEXT = 'text-flag-attention in-data-[scheme=light]:text-text'

const STATE_TEXT: Record<TowerState, string> = {
  'your-turn': YOUR_TURN_TEXT,
  error: 'text-flag-error',
  running: 'text-flag-running',
  idle: 'text-[var(--color-text-dim)]',
}

// Linha neutra: a atenção fica só na barra (e no ponto/rótulo do estado). O degradê
// de atenção no fundo ficava bege/oliva no tema Claro. Barra e ponto são marcas:
// flag-attention-fill (o âmbar no Claro), como no shell.
const YOUR_TURN_ROW: CSSProperties = { boxShadow: 'inset 3px 0 0 var(--color-flag-attention-fill)' }

const ERROR_ROW: CSSProperties = { boxShadow: 'inset 3px 0 0 var(--color-flag-error)' }

// Torre de tempos: todas as sessões que o usuário vê, quem precisa dele primeiro.
// Assina só o "core" das sessões (sem os campos que andam a cada tick); última
// ação e tempo vêm de folhas que leem a própria sessão.
export function TimingTower() {
  const queue = useAttentionQueue()
  const sessions = useVisibleLiveSessionsCore()
  const nodes = useSessionGraphStore((s) => s.graph.nodes)
  const setArea = useAppStore((s) => s.setArea)
  const rows = useMemo(() => buildTowerRows({ queue, sessions, nodes }), [queue, sessions, nodes])
  const shown = rows.slice(0, TOWER_LIMIT)
  const hidden = rows.length - shown.length

  return (
    <Surface
      material="base"
      elevation={2}
      radius="sheet"
      data-testid="timing-tower"
      className="@container/tower flex flex-col overflow-hidden border border-[var(--color-hairline)]"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-g3 gap-y-g1 px-g5 pb-g4 pt-g5">
        <SectionLabel className="uppercase tracking-caps">Torre de tempos</SectionLabel>
        <span className="text-ui text-[var(--color-text-dim)]">
          Ordenado por quem precisa de você
        </span>
      </header>
      <div
        aria-hidden
        className={cx(
          COLS,
          'px-g5 pb-g2 text-caption font-semibold uppercase tracking-caps text-[var(--color-text-dim)]',
        )}
      >
        <span>Pos</span>
        <span>Sessão</span>
        <span className={LAST_ACTION_CELL}>Última ação</span>
        <span className={TIME_CELL}>Tempo</span>
        <span className="text-right">Estado</span>
      </div>
      {shown.length === 0 ? (
        <p className="border-t border-[var(--color-hairline)] px-g5 py-g8 text-center text-ui text-[var(--color-text-dim)]">
          Nenhuma sessão viva.
        </p>
      ) : (
        <ol>
          {shown.map((row, i) => (
            <TowerRowView key={row.key} row={row} pos={i + 1} />
          ))}
        </ol>
      )}
      <footer className="mt-auto flex flex-wrap items-center gap-x-g4 gap-y-g2 border-t border-[var(--color-hairline)] px-g5 py-g3 text-caption text-[var(--color-text-dim)]">
        {(['running', 'your-turn', 'error', 'idle'] as const).map((state) => (
          <span key={state} className="flex items-center gap-g1">
            <span aria-hidden className={cx('size-g2 rounded-full', STATE_DOT[state])} />
            {TOWER_STATE_LABEL[state].toLowerCase()}
          </span>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setArea('projects')}
          className="focus-ring text-ui numeric-tabular text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
        >
          {hidden > 0 && `+${hidden} · `}Todas as sessões em Projetos →
        </button>
      </footer>
    </Surface>
  )
}

function openRow(row: TowerRow): void {
  if (row.attention) openAttentionItem(row.attention)
  else if (row.sessionId) openSessionById(row.sessionId)
}

function TowerRowView({ row, pos }: { row: TowerRow; pos: number }) {
  const open = () => openRow(row)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      open()
    }
  }
  const sub = [row.projectName, row.role].filter(Boolean).join(' · ')

  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        data-testid="tower-row"
        data-state={row.state}
        aria-label={`${row.title} — ${TOWER_STATE_LABEL[row.state].toLowerCase()}`}
        onClick={open}
        onKeyDown={onKeyDown}
        style={
          row.state === 'your-turn' ? YOUR_TURN_ROW : row.state === 'error' ? ERROR_ROW : undefined
        }
        className={cx(
          COLS,
          'focus-ring h-g16 cursor-pointer border-t border-[var(--color-hairline)] px-g5 transition-colors hover:bg-[var(--color-fill-hover)]',
        )}
      >
        <span
          className={cx(
            'text-ui font-semibold numeric-tabular',
            row.state === 'your-turn' ? YOUR_TURN_TEXT : 'text-[var(--color-text-dim)]',
          )}
        >
          {String(pos).padStart(2, '0')}
        </span>
        <span className="flex min-w-0 flex-col gap-g0h">
          <span
            className={cx(
              'truncate text-ui font-semibold',
              row.state === 'idle' ? 'text-[var(--color-text-dim)]' : 'text-[var(--color-text)]',
            )}
          >
            {row.nested && (
              <span data-testid="tower-row-nested" className="text-[var(--color-text-dim)]">
                ↳{' '}
              </span>
            )}
            {row.title}
          </span>
          <span className="truncate text-caption text-[var(--color-text-dim)]">{sub || '—'}</span>
        </span>
        <LastAction row={row} />
        <span data-testid="tower-row-time" className={TIME_CELL}>
          {row.attention ? (
            <ElapsedText
              since={row.attention.since}
              className={cx('text-ui numeric-tabular', STATE_TEXT[row.state])}
            />
          ) : (
            <ActivityElapsed
              sessionId={row.sessionId}
              className={cx(
                'text-ui numeric-tabular',
                row.state === 'idle' ? 'text-[var(--color-text-dim)]' : 'text-[var(--color-text)]',
              )}
            />
          )}
        </span>
        <span className="flex justify-end">
          <StateCell row={row} onOpen={open} />
        </span>
      </div>
    </li>
  )
}

// Na fila, o porquê da espera; fora dela, a última fala da sessão (folha que
// assina só o lastText dela).
function LastAction({ row }: { row: TowerRow }) {
  if (row.attention) {
    const item = row.attention
    return (
      <span
        data-testid="tower-last-action"
        className={cx(LAST_ACTION_CELL, 'text-ui text-[var(--color-text)]')}
      >
        {item.detail ? reasonMeta(item.detail).label : attentionKindLabel(item)}
      </span>
    )
  }
  return <LastSpeech sessionId={row.sessionId} dim={row.state === 'idle'} />
}

function LastSpeech({ sessionId, dim }: { sessionId: string | null; dim: boolean }) {
  const line = speechLines(useSessionLastText(sessionId), 1)[0]
  return (
    <span
      data-testid="tower-last-action"
      title={line}
      className={cx(
        LAST_ACTION_CELL,
        'text-ui',
        dim ? 'text-[var(--color-text-dim)]' : 'text-[var(--color-text)]',
      )}
    >
      {line ?? '—'}
    </span>
  )
}

function StateCell({ row, onOpen }: { row: TowerRow; onOpen: () => void }) {
  if (row.state === 'your-turn' && row.attention) {
    return (
      <Button
        variant="primary"
        size="sm"
        data-testid="tower-row-action"
        onClick={(e) => {
          e.stopPropagation()
          onOpen()
        }}
      >
        {attentionActionLabel(row.attention)}
      </Button>
    )
  }
  return (
    <span
      data-testid="tower-row-state"
      className={cx(
        'flex items-center gap-g2 text-caption font-semibold',
        STATE_TEXT[row.state],
      )}
    >
      <span aria-hidden className={cx('size-g2 rounded-full', STATE_DOT[row.state])} />
      {TOWER_STATE_LABEL[row.state]}
    </span>
  )
}
