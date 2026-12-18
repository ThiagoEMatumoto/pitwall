import { Plus, Search, Sparkles, X } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Button, IconButton } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { useDesignStore, type HubSort } from '@/store/designStore'

const SORTS: Array<{ value: HubSort; label: string }> = [
  { value: 'recent', label: 'Recentes' },
  { value: 'name', label: 'Nome' },
]

export function HubHeader({
  title,
  count,
  creating,
  onCreate,
}: {
  title: string
  count: number
  creating: boolean
  onCreate: () => void
}) {
  const hubQuery = useDesignStore((s) => s.hubQuery)
  const hubSort = useDesignStore((s) => s.hubSort)
  const setHubQuery = useDesignStore((s) => s.setHubQuery)
  const setHubSort = useDesignStore((s) => s.setHubSort)
  const setAskOpen = useDesignStore((s) => s.setAskOpen)

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-g4 gap-y-g3 border-b border-hairline px-g6 py-g4">
      <div className="flex min-w-0 items-baseline gap-g2">
        <h1 className="truncate text-title text-text">{title}</h1>
        <span className="text-label text-text-dim numeric-tabular" aria-label={`${count} designs`}>
          {count}
        </span>
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-g2">
        <div className="relative">
          <Icon
            as={Search}
            size={14}
            aria-hidden
            className="pointer-events-none absolute left-[10px] top-1/2 -translate-y-1/2 text-text-dim"
          />
          <input
            type="text"
            role="searchbox"
            value={hubQuery}
            placeholder="Buscar designs"
            aria-label="Buscar designs"
            onChange={(e) => setHubQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setHubQuery('')}
            className="h-g8 w-g48 rounded-control border border-hairline bg-surface pl-g8 pr-g8 text-ui text-text placeholder:text-text-dim focus-ring"
          />
          {hubQuery && (
            <IconButton
              size="sm"
              label="Limpar busca"
              onClick={() => setHubQuery('')}
              icon={<Icon as={X} size={12} />}
              className="absolute right-g1 top-1/2 -translate-y-1/2"
            />
          )}
        </div>

        <div
          role="group"
          aria-label="Ordenar por"
          className="flex h-g8 items-center gap-g0h rounded-control border border-hairline p-g0h"
        >
          {SORTS.map((s) => (
            <button
              key={s.value}
              type="button"
              aria-pressed={hubSort === s.value}
              onClick={() => setHubSort(s.value)}
              className={cx(
                'h-full rounded-control px-g3 text-ui transition-colors duration-(--duration-fast) focus-ring',
                hubSort === s.value
                  ? 'bg-fill-active text-text'
                  : 'text-text-dim hover:bg-fill-hover hover:text-text active:bg-fill-active',
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        <Button variant="secondary" onClick={() => setAskOpen(true)}>
          <Icon as={Sparkles} size={14} />
          Pedir ao Claude
        </Button>
        <Button variant="primary" loading={creating} onClick={onCreate}>
          <Icon as={Plus} size={14} />
          Novo design
        </Button>
      </div>
    </header>
  )
}
