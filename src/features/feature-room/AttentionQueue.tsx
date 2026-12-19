import type { Ref } from 'react'
import { Kbd } from '@/components/ui/ShortcutHints'
import { CollapsedItem, OpenItem, type QueueSubject } from './QueueItem'
import type { RoomQueueRow, RoomState } from './room-model'

interface Props {
  queue: RoomQueueRow[]
  state: RoomState
  openKey: string | null
  subjectOf: (row: RoomQueueRow) => QueueSubject
  now: number
  onOpen: (subjectKey: string) => void
  onStep: (dir: 1 | -1) => void
  openHeadRef: Ref<HTMLDivElement>
}

// "Precisa de você": um item aberto por vez, os outros numa linha.
export function AttentionQueue({
  queue,
  state,
  openKey,
  subjectOf,
  now,
  onOpen,
  onStep,
  openHeadRef,
}: Props) {
  const n = queue.length
  return (
    <section aria-labelledby="room-queue-h" className="min-h-0 overflow-auto px-g4 pt-g4">
      <div className="mb-g2 flex flex-col gap-g1">
        <div className="flex items-baseline gap-g2">
          <h2 id="room-queue-h" className="m-0 text-label font-medium text-text-dim">
            Precisa de você
          </h2>
          <span
            data-testid="room-needs-count"
            aria-hidden
            className="text-label font-semibold tabular-nums text-text"
          >
            {n}
          </span>
          <span className="sr-only">{`${n} precisa de você`}</span>
        </div>
        <p className="m-0 text-caption text-text-dim">
          mais bloqueante, depois mais antigo · <Kbd>J</Kbd> <Kbd>K</Kbd> navega
        </p>
      </div>
      <ul aria-labelledby="room-queue-h" className="m-0 flex list-none flex-col gap-g2 p-0 pb-g3">
        {n === 0 ? (
          <QueueEmpty empty={state === 'empty'} />
        ) : (
          queue.map((row) =>
            row.subjectKey === openKey ? (
              <OpenItem
                key={row.subjectKey}
                ref={openHeadRef}
                row={row}
                subject={subjectOf(row)}
                now={now}
                hasNext={n > 1}
                onNext={() => onStep(1)}
              />
            ) : (
              <CollapsedItem
                key={row.subjectKey}
                row={row}
                subject={subjectOf(row)}
                now={now}
                onOpen={() => onOpen(row.subjectKey)}
              />
            ),
          )
        )}
      </ul>
    </section>
  )
}

function QueueEmpty({ empty }: { empty: boolean }) {
  return (
    <li
      data-testid="room-queue-empty"
      className="rounded-card border border-dashed border-[var(--color-border)] px-g4 py-g6 text-center"
    >
      {!empty && (
        <div
          aria-hidden
          className="mx-auto mb-g2 flex h-g7 w-g7 items-center justify-center rounded-full border-2 text-ui font-bold"
          style={{ borderColor: 'var(--color-success)', color: 'var(--color-success)' }}
        >
          ✓
        </div>
      )}
      <h3 className="m-0 text-body font-semibold">
        {empty ? 'Nada para decidir ainda' : 'Nada precisa de você'}
      </h3>
      <p className="mb-0 mt-g2 text-ui text-[var(--color-text-dim)]">
        {empty
          ? 'Perguntas, menus e falhas das sessões desta feature aparecem aqui.'
          : 'As sessões seguem; a fila acende se algo parar.'}
      </p>
    </li>
  )
}
