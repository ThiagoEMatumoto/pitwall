import { useState, type CSSProperties } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { MoreHorizontal } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Menu } from '@/components/ui/Menu'
import { IconButton } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { relativeTime } from '@/lib/time'
import { useDesignStore } from '@/store/designStore'
import type { DesignDocumentMeta, DesignFolder } from '@shared/types/design'
import { useFreshActivity } from '../AgentActivityBadge'
import { AgentWorkingDot } from '../AgentWorkingDot'
import { InlineInput } from '../InlineInput'
import { moveSection } from './doc-menu'
import { DocThumb } from './DocThumb'
import { folderDotStyle } from './folder-colors'

// Entrance stagger stops growing after a dozen cards: a long grid would
// otherwise keep the last rows invisible for seconds.
const MAX_STAGGER = 12

// Hover: o card sobe 2px e ganha sombra (spring suave). Sem overflow-hidden: o
// anel de foco do ::after fica fora da borda.
const CARD_CLASS =
  'relative flex h-full flex-col gap-g3 rounded-panel border border-hairline bg-surface p-g3 transition-[translate,scale,box-shadow,background-color] duration-(--duration-base) ease-spring-smooth hover:-translate-y-[2px] hover:shadow-elevation-2 motion-reduce:transition-none motion-reduce:hover:translate-y-0'

// Press: afunda (spring rápida), menos quando o aperto é no menu do card. Só
// com movimento permitido: o seletor arbitrário venceria um motion-reduce:scale-100.
const CARD_PRESS_CLASS =
  'active:duration-(--duration-fast) active:ease-spring-snappy motion-safe:[&:active:not(:has([data-card-action]:active))]:scale-[0.98]'

function WorkingPill({ docId }: { docId: string }) {
  const fresh = useFreshActivity(useDesignStore((s) => s.activityByDoc[docId]))
  if (fresh.length === 0) return null
  return (
    <span className="flex items-center gap-g1 rounded-full bg-bg/80 px-g2 py-g0h text-caption font-medium text-text">
      <AgentWorkingDot docId={docId} />
      <span aria-hidden>Claude</span>
    </span>
  )
}

export function FolderChip({ folder }: { folder: DesignFolder }) {
  return (
    <span className="flex min-w-0 items-center gap-g1">
      <span
        aria-hidden
        className="size-g2 shrink-0 rounded-full"
        style={folderDotStyle(folder.color)}
      />
      <span className="truncate">{folder.name}</span>
    </span>
  )
}

export function DocCard({
  doc,
  index,
  showFolder,
}: {
  doc: DesignDocumentMeta
  index: number
  showFolder: boolean
}) {
  const folders = useDesignStore((s) => s.folders)
  const openDoc = useDesignStore((s) => s.openDoc)
  const moveDoc = useDesignStore((s) => s.moveDoc)
  const archiveDoc = useDesignStore((s) => s.archiveDoc)
  const unarchiveDoc = useDesignStore((s) => s.unarchiveDoc)
  const retitleDoc = useDesignStore((s) => s.retitleDoc)
  const isNew = useDesignStore(
    (s) => (s.lastFinishAt[doc.id] ?? 0) > (s.lastSeenAt[doc.id] ?? 0),
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  // Selecting text in the rename field must not pick the card up.
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: doc.id, disabled: renaming })

  const archived = doc.status === 'archived'
  const folder = showFolder ? folders.find((f) => f.id === doc.folderId) : undefined

  return (
    <article
      ref={setNodeRef}
      {...listeners}
      data-testid="doc-card"
      className={cx(
        'group relative home-rise motion-reduce:animate-none',
        isDragging && 'opacity-40',
      )}
      style={{ '--i': Math.min(index, MAX_STAGGER) } as CSSProperties}
    >
      <div className={cx(CARD_CLASS, !renaming && CARD_PRESS_CLASS)}>
        <div className="relative aspect-[16/10] overflow-hidden rounded-control border border-hairline bg-surface-2">
          <DocThumb key={doc.thumbnailVersion ?? 'none'} docId={doc.id} version={doc.thumbnailVersion} />
          <div className="pointer-events-none absolute inset-x-g2 top-g2 flex items-start justify-between gap-g2">
            {isNew ? (
              <span
                title="Claude mudou este design desde a sua última visita"
                className="rounded-full bg-accent px-g2 py-g0h text-caption font-semibold text-on-accent"
              >
                novo
              </span>
            ) : (
              <span />
            )}
            <WorkingPill docId={doc.id} />
          </div>
        </div>

        <div className="flex items-start gap-g1">
          <div className="min-w-0 flex-1">
            {/* Altura fixa: entrar e sair do modo renomear não mexe no card. */}
            <div className="flex h-g6 items-center">
              {renaming ? (
                <InlineInput
                  placeholder="Nome do design"
                  initial={doc.title}
                  className="relative z-10 h-g6 w-full rounded-control border border-hairline bg-surface px-g2 text-ui text-text placeholder:text-text-dim focus-ring"
                  onSubmit={(title) => {
                    setRenaming(false)
                    if (title !== doc.title) void retitleDoc(doc.id, title)
                  }}
                  onCancel={() => setRenaming(false)}
                />
              ) : (
                // Stretched over the whole card: one tab stop, the card is the target.
                // O anel vai no ::after (o card inteiro), por isso não usa focus-ring.
                <button
                  type="button"
                  onClick={() => void openDoc(doc.id)}
                  className="block w-full truncate text-left text-ui font-medium text-text outline-none after:absolute after:inset-0 after:rounded-panel focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus-ring"
                >
                  {doc.title}
                </button>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-g1 text-caption text-text-dim">
              <span className="shrink-0 numeric-tabular">{relativeTime(doc.updatedAt)}</span>
              {folder && (
                <>
                  <span aria-hidden>·</span>
                  <FolderChip folder={folder} />
                </>
              )}
            </div>
          </div>

          {/* Pointer events from the portaled menu bubble here through React,
              not up to the draggable card. data-card-action: apertar o menu não
              afunda o card. */}
          <div
            data-card-action
            className="relative z-10"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Menu
              open={menuOpen}
              onClose={() => setMenuOpen(false)}
              portal
              sections={[
                {
                  title: 'Design',
                  items: [
                    { label: 'Renomear', onClick: () => setRenaming(true) },
                    archived
                      ? { label: 'Desarquivar', onClick: () => void unarchiveDoc(doc.id) }
                      : { label: 'Arquivar', onClick: () => void archiveDoc(doc.id), danger: true },
                  ],
                },
                moveSection(folders, doc.folderId, (folderId) => void moveDoc(doc.id, folderId)),
              ]}
            >
              <IconButton
                size="sm"
                label={`Opções de ${doc.title}`}
                title="Opções"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((o) => !o)}
                icon={<Icon as={MoreHorizontal} size={12} />}
                className="opacity-0 transition-[opacity,color,background-color] duration-(--duration-fast) focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
              />
            </Menu>
          </div>
        </div>
      </div>
    </article>
  )
}

// What follows the pointer while dragging: the card's thumbnail and title.
export function DragChip({ doc }: { doc: DesignDocumentMeta }) {
  return (
    <div className="flex w-g48 cursor-grabbing items-center gap-g2 overflow-hidden rounded-card border border-hairline bg-surface-2 p-g1 pr-g3 shadow-elevation-2">
      <div className="aspect-[16/10] w-g12 shrink-0 overflow-hidden rounded-control bg-surface">
        <DocThumb docId={doc.id} version={doc.thumbnailVersion} />
      </div>
      <span className="truncate text-label font-medium text-text">{doc.title}</span>
    </div>
  )
}
