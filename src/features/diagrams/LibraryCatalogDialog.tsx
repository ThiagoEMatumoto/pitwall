import { useCallback, useEffect, useState } from 'react'
import { Check, ExternalLink } from 'lucide-react'
import type { DiagramLibraryItem } from '../../../shared/types/ipc'
import {
  DIAGRAM_LIBRARY_CATALOG_PAGE,
  DIAGRAM_LIBRARY_CATEGORY_LABELS,
  type DiagramLibraryCatalogEntry,
  type DiagramLibraryCategory,
} from '../../../shared/diagram-library-catalog'
import { diagramsApi } from '@/lib/ipc'
import { showToast } from '@/features/notifications/toast-store'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/primitives/Sheet'
import { Icon } from '@/components/ui/Icon'

const CATEGORY_ORDER: DiagramLibraryCategory[] = [
  'software',
  'ml-data',
  'cloud',
  'architecture',
  'uml-er',
  'flow',
]

// Estado por entrada só para o que é transitório; "instalada" vem do main
// (derivado da biblioteca), então sobrevive a install feito pelo MCP.
type Pending = { kind: 'installing' | 'removing' } | { kind: 'error'; message: string }

interface Props {
  open: boolean
  onClose: () => void
  // O editor aplica a biblioteca nova (updateLibrary) — o dialog não conhece o Excalidraw.
  // Fora do editor (lista de diagramas) é omitido: o install grava no store do
  // main e o editor carrega a biblioteca ao abrir.
  onLibraryChanged?: (items: DiagramLibraryItem[]) => void
}

function openCatalogPage() {
  // O main abre https em browser externo (setWindowOpenHandler).
  window.open(DIAGRAM_LIBRARY_CATALOG_PAGE)
}

export function LibraryCatalogDialog({ open, onClose, onLibraryChanged }: Props) {
  const [entries, setEntries] = useState<DiagramLibraryCatalogEntry[] | null>(null)
  const [installed, setInstalled] = useState<Set<string>>(new Set())
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pending, setPending] = useState<Record<string, Pending>>({})

  const refresh = useCallback(async () => {
    try {
      const state = await diagramsApi.library.catalog()
      setEntries(state.entries)
      setInstalled(new Set(state.installedIds))
      setLoadError(null)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
    return diagramsApi.library.onUpdated(() => void refresh())
  }, [open, refresh])

  const setEntryPending = (id: string, value: Pending | null) =>
    setPending((prev) => {
      const { [id]: _drop, ...rest } = prev
      return value ? { ...rest, [id]: value } : rest
    })

  const install = async (entry: DiagramLibraryCatalogEntry) => {
    setEntryPending(entry.id, { kind: 'installing' })
    try {
      const { added, items } = await diagramsApi.library.installCatalog(entry.id)
      setInstalled((prev) => new Set(prev).add(entry.id))
      setEntryPending(entry.id, null)
      onLibraryChanged?.(items)
      showToast({ title: `${entry.name}: ${added} shapes adicionados`, durationMs: 2500 })
    } catch (err) {
      setEntryPending(entry.id, {
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const remove = async (entry: DiagramLibraryCatalogEntry) => {
    setEntryPending(entry.id, { kind: 'removing' })
    try {
      const items = await diagramsApi.library.removeCatalog(entry.id)
      setInstalled((prev) => {
        const next = new Set(prev)
        next.delete(entry.id)
        return next
      })
      setEntryPending(entry.id, null)
      onLibraryChanged?.(items)
    } catch (err) {
      setEntryPending(entry.id, {
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Catálogo de bibliotecas"
      size="lg"
      footer={
        <button
          type="button"
          onClick={openCatalogPage}
          className="mr-auto inline-flex items-center gap-g1 text-label text-[var(--color-text-dim)] transition hover:text-[var(--color-text)]"
        >
          Mais bibliotecas em libraries.excalidraw.com
          <Icon as={ExternalLink} size={12} />
        </button>
      }
    >
      <p className="mb-g5 text-ui text-[var(--color-text-dim)]">
        Shapes prontos do repositório oficial do Excalidraw (licença MIT). A instalação baixa o
        arquivo na hora e vale para todos os diagramas.
      </p>

      {loadError && (
        <p role="alert" className="text-ui text-[var(--color-danger)]">
          Não deu para carregar o catálogo: {loadError}
        </p>
      )}

      {!entries && !loadError && (
        <div aria-busy="true" aria-label="Carregando catálogo" className="flex flex-col gap-g2">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[56px] animate-pulse rounded-card bg-[var(--color-surface-2)]" />
          ))}
        </div>
      )}

      {entries && (
        <div className="flex flex-col gap-g6">
          {CATEGORY_ORDER.map((category) => {
            const group = entries.filter((e) => e.category === category)
            if (group.length === 0) return null
            return (
              <section key={category} aria-label={DIAGRAM_LIBRARY_CATEGORY_LABELS[category]}>
                <h3 className="mb-g2 text-ui font-semibold text-[var(--color-text)]">
                  {DIAGRAM_LIBRARY_CATEGORY_LABELS[category]}
                </h3>
                <ul className="divide-y divide-[var(--color-border)] rounded-card border border-[var(--color-border)]">
                  {group.map((entry) => (
                    <CatalogRow
                      key={entry.id}
                      entry={entry}
                      installed={installed.has(entry.id)}
                      pending={pending[entry.id]}
                      onInstall={() => void install(entry)}
                      onRemove={() => void remove(entry)}
                    />
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      )}
    </Sheet>
  )
}

interface RowProps {
  entry: DiagramLibraryCatalogEntry
  installed: boolean
  pending: Pending | undefined
  onInstall: () => void
  onRemove: () => void
}

function CatalogRow({ entry, installed, pending, onInstall, onRemove }: RowProps) {
  const busy = pending?.kind === 'installing' || pending?.kind === 'removing'
  const error = pending?.kind === 'error' ? pending.message : null

  return (
    <li className="flex flex-col gap-g2 px-g3 py-[10px]" data-testid={`catalog-entry-${entry.id}`}>
      <div className="flex items-center gap-g3">
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui font-medium text-[var(--color-text)]">{entry.name}</div>
          <div className="truncate text-label text-[var(--color-text-dim)]">{entry.description}</div>
        </div>
        {installed && !busy ? (
          <div className="flex shrink-0 items-center gap-g2">
            <span className="inline-flex items-center gap-g1 text-label font-medium text-[var(--color-accent)]">
              <Icon as={Check} size={14} />
              Instalada
            </span>
            <Button
              variant="danger"
              className="px-g3 py-g1 text-label"
              onClick={onRemove}
              aria-label={`Remover ${entry.name}`}
            >
              Remover
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            className="px-g3 py-g1 shrink-0 text-label"
            loading={busy}
            onClick={onInstall}
            aria-label={`Instalar ${entry.name}`}
          >
            {pending?.kind === 'installing'
              ? 'Instalando…'
              : pending?.kind === 'removing'
                ? 'Removendo…'
                : error
                  ? 'Tentar de novo'
                  : 'Instalar'}
          </Button>
        )}
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-baseline gap-x-g2 text-label">
          <span className="text-[var(--color-danger)]">{error}</span>
          <button
            type="button"
            onClick={openCatalogPage}
            className="text-[var(--color-text-dim)] underline underline-offset-2 transition hover:text-[var(--color-text)]"
          >
            Abrir no catálogo
          </button>
        </div>
      )}
    </li>
  )
}
