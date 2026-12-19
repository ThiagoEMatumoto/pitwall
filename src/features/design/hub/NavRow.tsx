import type { ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { cx } from '@/features/brand'

// One sidebar entry. With `dropId` it accepts a dragged card; `label` is what
// the drag announcements read out.
//
// Abaixo de 800px de hub (@container/hub) a sidebar vira trilho: só o ícone ou
// o ponto, centrado; rótulo e contagem ficam sr-only (o nome acessível não muda)
// e o `title` mostra o rótulo.
export function NavRow({
  dropId,
  active,
  onSelect,
  leading,
  label,
  count,
  trailing,
}: {
  dropId?: string
  active: boolean
  onSelect: () => void
  leading: ReactNode
  label: string
  count?: number
  trailing?: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: dropId ?? `nav:${label}`,
    disabled: !dropId,
    data: { label },
  })
  return (
    <div
      ref={setNodeRef}
      data-drop-over={isOver || undefined}
      className={cx(
        'group relative flex items-center rounded-control transition-colors duration-(--duration-fast)',
        isOver
          ? 'bg-accent/15 text-text ring-1 ring-inset ring-accent/70'
          : active
            ? 'bg-fill-active text-text'
            : 'text-text-dim hover:bg-fill-hover hover:text-text active:bg-fill-active',
      )}
    >
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        title={label}
        onClick={onSelect}
        className="flex h-g8 min-w-0 flex-1 items-center gap-g2 rounded-control px-g2 text-left text-ui focus-ring @max-[800px]/hub:justify-center"
      >
        {/* Caixa fixa: ícone de seção e ponto de pasta alinham o rótulo na mesma
            coluna. O ícone ativo herda o accent; o ponto tem cor própria. */}
        <span
          className={cx(
            'flex size-g4 shrink-0 items-center justify-center',
            active && 'text-accent',
          )}
        >
          {leading}
        </span>
        <span className="min-w-0 flex-1 truncate @max-[800px]/hub:sr-only">{label}</span>
        {count !== undefined && (
          // A contagem fica sempre na borda direita do botão. Com `trailing`, o
          // "…" cobre essa coluna e a contagem some nos mesmos estados em que ele
          // aparece (hover, foco dentro, menu aberto).
          <span
            className={cx(
              'shrink-0 text-caption text-text-dim numeric-tabular @max-[800px]/hub:sr-only',
              Boolean(trailing) &&
                'transition-opacity duration-(--duration-fast) group-focus-within:opacity-0 group-hover:opacity-0 group-has-[[aria-expanded=true]]:opacity-0',
            )}
          >
            {count}
          </span>
        )}
      </button>
      {trailing && (
        <div className="absolute inset-y-0 right-g1 flex items-center @max-[800px]/hub:hidden">
          {trailing}
        </div>
      )}
    </div>
  )
}
