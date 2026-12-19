import { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileText,
  LayoutTemplate,
  MoreHorizontal,
  Plus,
} from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Menu } from '@/components/ui/Menu'
import { activeMarker } from '@/features/brand'
import { useDesignStore } from '@/store/designStore'
import { customPreset } from '@shared/types/design'
import { AgentWorkingDot } from '../AgentWorkingDot'
import { moveSection } from '../hub/doc-menu'
import { InlineInput } from '../InlineInput'
import { ArtboardSizeDialog } from '../ArtboardSizeDialog'
import { formatArtboardSize, formatPresetSize, groupPresets } from '../artboard-format'

function Header({
  open,
  toggle,
  title,
  onAdd,
  addTitle,
}: {
  open: boolean
  toggle: () => void
  title: string
  onAdd?: () => void
  addTitle?: string
}) {
  return (
    <div className="flex items-center justify-between px-g3 py-[6px]">
      <button
        className="focus-ring flex items-center gap-g1 text-caption font-medium text-text-dim"
        type="button"
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon as={open ? ChevronDown : ChevronRight} size={12} />
        {title}
      </button>
      {onAdd && (
        <button
          type="button"
          title={addTitle}
          onClick={onAdd}
          className="focus-ring flex h-g5 w-g5 items-center justify-center rounded-control text-[var(--color-text-dim)] transition hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
        >
          <Icon as={Plus} size={12} />
        </button>
      )}
    </div>
  )
}

const PRESET_GROUPS = groupPresets()

const rowClass = (active: boolean) =>
  `group flex w-full items-center gap-g2 px-g3 py-g1 text-left text-caption transition ${
    active
      ? `bg-[var(--color-surface-2)] text-[var(--color-text)] ${activeMarker}`
      : 'text-[var(--color-text-dim)] hover:bg-[var(--color-surface-2)]/60 hover:text-[var(--color-text)]'
  }`

export function DocsPanel() {
  const [docsOpen, setDocsOpen] = useState(true)
  const [pagesOpen, setPagesOpen] = useState(true)
  const [boardsOpen, setBoardsOpen] = useState(true)
  const allDocs = useDesignStore((s) => s.docs)
  const folders = useDesignStore((s) => s.folders)
  const moveDoc = useDesignStore((s) => s.moveDoc)
  const retitleDoc = useDesignStore((s) => s.retitleDoc)
  const docId = useDesignStore((s) => s.docId)
  const doc = useDesignStore((s) => s.doc)
  const pageId = useDesignStore((s) => s.pageId)
  const artboards = useDesignStore((s) => s.artboards)
  const selectedArtboard = useDesignStore((s) => s.selection.artboardId)
  const openDoc = useDesignStore((s) => s.openDoc)
  const createDoc = useDesignStore((s) => s.createDoc)
  const archiveDoc = useDesignStore((s) => s.archiveDoc)
  const selectPage = useDesignStore((s) => s.selectPage)
  const createPage = useDesignStore((s) => s.createPage)
  const createArtboard = useDesignStore((s) => s.createArtboard)
  const duplicateArtboard = useDesignStore((s) => s.duplicateArtboard)
  const requestDeleteArtboard = useDesignStore((s) => s.requestDeleteArtboard)
  const updateArtboardMeta = useDesignStore((s) => s.updateArtboardMeta)
  const select = useDesignStore((s) => s.select)
  const fitToArtboard = useDesignStore((s) => s.fitToArtboard)

  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [artboardMenuFor, setArtboardMenuFor] = useState<string | null>(null)
  const [renamingArtboard, setRenamingArtboard] = useState<string | null>(null)

  const presetSections = [
    ...PRESET_GROUPS.map((g) => ({
      title: g.label,
      items: g.presets.map((p) => ({
        label: `${p.label} · ${formatPresetSize(p)}`,
        onClick: () => void createArtboard(p),
      })),
    })),
    {
      title: 'Outro',
      items: [{ label: 'Personalizado…', onClick: () => setCustomOpen(true) }],
    },
  ]

  const pageArtboards = Object.values(artboards)
    .map((a) => a.meta)
    .filter((m) => m.pageId === pageId)
    .sort((a, b) => a.position - b.position)

  // Quick switch between the open document's siblings (same folder, or Sem pasta).
  const folderId = doc?.folderId ?? null
  const docs = allDocs.filter((d) => d.folderId === folderId)

  function rename(id: string, title: string): void {
    setRenaming(null)
    void retitleDoc(id, title)
  }

  return (
    <div className="min-h-0 overflow-y-auto border-b border-[var(--color-border)]">
      <Header
        open={docsOpen}
        toggle={() => setDocsOpen((v) => !v)}
        title={folderId ? 'Nesta pasta' : 'Sem pasta'}
        onAdd={() => setCreating(true)}
        addTitle="Novo documento"
      />
      {creating && (
        <InlineInput
          placeholder="Nome do documento"
          onSubmit={(title) => {
            setCreating(false)
            void createDoc(title, folderId)
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      <ul hidden={!docsOpen} className="max-h-g48 overflow-y-auto">
        {docs.length === 0 && !creating && (
          <li className="px-g3 py-g2 text-caption text-[var(--color-text-dim)]">
            Nenhum documento aqui.
          </li>
        )}
        {docs.map((d) =>
          renaming === d.id ? (
            <li key={d.id}>
              <InlineInput
                placeholder="Nome"
                initial={d.title}
                onSubmit={(t) => rename(d.id, t)}
                onCancel={() => setRenaming(null)}
              />
            </li>
          ) : (
            <li key={d.id} className={rowClass(d.id === docId)}>
              <button
                type="button"
                onClick={() => void openDoc(d.id)}
                className="flex min-w-0 flex-1 items-center gap-g2"
              >
                <Icon as={FileText} size={12} className="shrink-0 opacity-70" />
                <span className="truncate">{d.title}</span>
                <AgentWorkingDot docId={d.id} />
              </button>
              <Menu
                open={menuFor === d.id}
                onClose={() => setMenuFor(null)}
                portal
                sections={[
                  {
                    title: 'Documento',
                    items: [
                      { label: 'Renomear', onClick: () => setRenaming(d.id) },
                      { label: 'Arquivar', onClick: () => void archiveDoc(d.id), danger: true },
                    ],
                  },
                  moveSection(folders, d.folderId, (target) => void moveDoc(d.id, target)),
                ]}
              >
                <button
                  type="button"
                  title="Opções"
                  aria-label={`Opções de ${d.title}`}
                  onClick={() => setMenuFor(menuFor === d.id ? null : d.id)}
                  className="focus-ring flex h-g5 w-g5 items-center justify-center rounded-control opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-[var(--color-surface-2)]"
                >
                  <Icon as={MoreHorizontal} size={12} />
                </button>
              </Menu>
            </li>
          ),
        )}
      </ul>

      {doc && (
        <>
          <Header
            open={pagesOpen}
            toggle={() => setPagesOpen((v) => !v)}
            title="Páginas"
            onAdd={() => void createPage(`Página ${doc.pages.length + 1}`)}
            addTitle="Nova página"
          />
          <ul hidden={!pagesOpen}>
            {doc.pages.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => selectPage(p.id)}
                  className={rowClass(p.id === pageId)}
                >
                  <span className="truncate">{p.name}</span>
                </button>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between px-g3 py-[6px]">
            <button
              type="button"
              className="focus-ring flex items-center gap-g1 text-caption font-medium text-text-dim"
              aria-expanded={boardsOpen}
              onClick={() => setBoardsOpen((v) => !v)}
            >
              <Icon as={boardsOpen ? ChevronDown : ChevronRight} size={12} />
              Artboards
            </button>
            <Menu
              open={presetsOpen}
              onClose={() => setPresetsOpen(false)}
              portal
              sections={presetSections}
            >
              <button
                type="button"
                title="Novo artboard"
                onClick={() => setPresetsOpen((o) => !o)}
                className="focus-ring flex h-g5 items-center gap-g0h rounded-control px-g1 text-caption text-[var(--color-text-dim)] transition hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
              >
                <Icon as={Plus} size={12} /> Artboard
              </button>
            </Menu>
          </div>
          <ul hidden={!boardsOpen} className="max-h-g40 overflow-y-auto">
            {pageArtboards.length === 0 && (
              <li className="px-g3 py-g1 text-caption text-[var(--color-text-dim)]">
                Nenhum artboard. Crie um acima.
              </li>
            )}
            {pageArtboards.map((m) =>
              renamingArtboard === m.id ? (
                <li key={m.id}>
                  <InlineInput
                    placeholder="Nome"
                    initial={m.name}
                    onSubmit={(name) => {
                      setRenamingArtboard(null)
                      updateArtboardMeta(m.id, { name })
                    }}
                    onCancel={() => setRenamingArtboard(null)}
                  />
                </li>
              ) : (
                <li key={m.id} className={rowClass(m.id === selectedArtboard)}>
                  <button
                    type="button"
                    onClick={() => {
                      select(m.id, [])
                      fitToArtboard(m.id)
                    }}
                    className="flex min-w-0 flex-1 items-center gap-g2"
                  >
                    <Icon as={LayoutTemplate} size={12} className="shrink-0 opacity-70" />
                    <span className="truncate">{m.name}</span>
                    <span className="ml-auto tabular-nums text-caption opacity-60">
                      {formatArtboardSize(m)}
                    </span>
                  </button>
                  <Menu
                    open={artboardMenuFor === m.id}
                    onClose={() => setArtboardMenuFor(null)}
                    portal
                    items={[
                      { label: 'Renomear', onClick: () => setRenamingArtboard(m.id) },
                      { label: 'Duplicar', onClick: () => void duplicateArtboard(m.id) },
                      {
                        label: 'Excluir',
                        onClick: () => requestDeleteArtboard(m.id),
                        danger: true,
                      },
                    ]}
                  >
                    <button
                      type="button"
                      title="Opções"
                      aria-label={`Opções de ${m.name}`}
                      onClick={() => setArtboardMenuFor(artboardMenuFor === m.id ? null : m.id)}
                      className="focus-ring flex h-g5 w-g5 items-center justify-center rounded-control opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--color-surface-2)]"
                    >
                      <Icon as={MoreHorizontal} size={12} />
                    </button>
                  </Menu>
                </li>
              ),
            )}
          </ul>

          {customOpen && (
            <ArtboardSizeDialog
              title="Novo artboard"
              initial={{ width: 1440, height: 900 }}
              onClose={() => setCustomOpen(false)}
              onSubmit={(width, height) => void createArtboard(customPreset(width, height))}
            />
          )}
        </>
      )}
    </div>
  )
}
