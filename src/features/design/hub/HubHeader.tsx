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

  // Hub estreito (<800px): uma linha só; a busca cede primeiro (até min-w-g24) e
  // o título só trunca acima de 1/4 da linha. No largo a linha ainda quebra: logo
  // acima de 800px, com o rótulo do "Pedir ao Claude", uma linha não cabe.
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-g4 gap-y-g3 border-b border-hairline px-g6 py-g4 @max-[800px]/hub:flex-nowrap @max-[800px]/hub:px-g4">
      <div className="flex min-w-0 items-baseline gap-g2 @max-[800px]/hub:max-w-1/4 @max-[800px]/hub:shrink-0">
        <h1 className="min-w-0 truncate text-title text-text">{title}</h1>
        <span
          className="shrink-0 text-label text-text-dim numeric-tabular"
          aria-label={`${count} designs`}
        >
          {count}
        </span>
      </div>

      <div className="ml-auto flex min-w-0 flex-wrap items-center gap-g2 @max-[800px]/hub:flex-nowrap">
        <div className="relative w-g48 min-w-g24 shrink">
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
            className="h-g8 w-full rounded-control border border-hairline bg-surface pl-g8 pr-g8 text-ui text-text placeholder:text-text-dim focus-ring"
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
          className="flex h-g8 shrink-0 items-center gap-g0h rounded-control border border-hairline p-g0h"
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

        {/* No estreito fica só o ícone, quadrado; o rótulo segue como nome acessível. */}
        <Button
          variant="secondary"
          title="Pedir ao Claude"
          onClick={() => setAskOpen(true)}
          className="shrink-0 @max-[800px]/hub:w-g8 @max-[800px]/hub:px-0"
        >
          <Icon as={Sparkles} size={14} />
          <span className="@max-[800px]/hub:sr-only">Pedir ao Claude</span>
        </Button>
        <Button variant="primary" loading={creating} onClick={onCreate} className="shrink-0">
          <Icon as={Plus} size={14} />
          Novo design
        </Button>
      </div>
    </header>
  )
}
