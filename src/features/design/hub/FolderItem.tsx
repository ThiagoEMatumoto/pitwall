import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Menu } from '@/components/ui/Menu'
import { Button, IconButton } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { useDesignStore } from '@/store/designStore'
import type { DesignFolder } from '@shared/types/design'
import type { DiagramFolder } from '@shared/types/ipc'
import { InlineInput } from '../InlineInput'
import { FOLDER_COLORS, folderColorCss, folderDotStyle } from './folder-colors'
import { dropId } from './hub-filter'
import { NavRow } from './NavRow'

type Mode = 'idle' | 'renaming' | 'color' | 'confirm-delete'

// Design and Diagrams folders share one shape (folder-store-core).
type HubFolder = DesignFolder | DiagramFolder

// h-g7 + my-g0h dos dois lados = h-g8: o campo ocupa o lugar exato da linha.
export const SIDEBAR_INPUT_CLASS =
  'my-g0h h-g7 w-full rounded-control border border-hairline bg-surface px-g2 text-ui text-text placeholder:text-text-dim focus-ring'

export function FolderDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden
      data-folder-color={color ?? 'none'}
      className="size-g2 shrink-0 rounded-full"
      style={folderDotStyle(color)}
    />
  )
}

function ColorPicker({
  folder,
  onPick,
  onClose,
}: {
  folder: HubFolder
  onPick: (color: string | null) => void
  onClose: () => void
}) {
  const options = [...FOLDER_COLORS.map((c) => ({ key: c.key as string | null, label: c.label })), { key: null, label: 'Sem cor' }]
  return (
    <div
      role="group"
      aria-label={`Cor da pasta ${folder.name}`}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className="flex flex-wrap items-center gap-g2 px-g2 pb-g2 pt-g1"
    >
      {options.map((o, i) => {
        const current = folder.color === o.key
        return (
          <button
            key={o.label}
            type="button"
            autoFocus={current || (i === 0 && !options.some((x) => x.key === folder.color))}
            aria-label={o.label}
            aria-pressed={current}
            title={o.label}
            onClick={() => onPick(o.key)}
            className={cx(
              'flex size-g5 items-center justify-center rounded-full transition-[scale] duration-(--duration-fast) ease-spring-snappy focus-ring motion-reduce:transition-none',
              current ? 'ring-2 ring-text/70' : 'hover:scale-110 motion-reduce:hover:scale-100',
              o.key === null && 'border border-dashed border-text-dim',
            )}
            style={o.key ? { background: folderColorCss(o.key) } : undefined}
          />
        )
      })}
    </div>
  )
}

function DeleteConfirm({
  folder,
  itemsLabel,
  onConfirm,
  onCancel,
}: {
  folder: HubFolder
  itemsLabel: string
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div
      role="alertdialog"
      aria-label={`Excluir a pasta ${folder.name}`}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      className="mx-g1 mb-g2 mt-g1 rounded-card border border-hairline bg-surface-2 p-g3 text-caption text-text-dim"
    >
      <p className="text-label font-medium text-text">Excluir “{folder.name}”?</p>
      <p className="mt-g1">
        {folder.docCount > 0 ? `Os ${itemsLabel} dela vão para Sem pasta.` : 'A pasta está vazia.'}
      </p>
      <div className="mt-g3 flex gap-g2">
        <Button variant="destructive" size="sm" onClick={onConfirm}>
          Excluir
        </Button>
        <Button autoFocus variant="secondary" size="sm" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </div>
  )
}

export function FolderItem({ folder }: { folder: DesignFolder }) {
  const hubFolder = useDesignStore((s) => s.hubFolder)
  const setHubFolder = useDesignStore((s) => s.setHubFolder)
  const renameFolder = useDesignStore((s) => s.renameFolder)
  const recolorFolder = useDesignStore((s) => s.recolorFolder)
  const deleteFolder = useDesignStore((s) => s.deleteFolder)
  return (
    <FolderRow
      folder={folder}
      itemsLabel="designs"
      active={hubFolder === folder.id}
      onSelect={() => setHubFolder(folder.id)}
      onRename={(name) => void renameFolder(folder.id, name)}
      onRecolor={(color) => void recolorFolder(folder.id, color)}
      onDelete={() => void deleteFolder(folder.id)}
    />
  )
}

// Store-agnostic folder entry: the Diagrams hub binds it to its own store.
export function FolderRow({
  folder,
  itemsLabel,
  active,
  onSelect,
  onRename,
  onRecolor,
  onDelete,
}: {
  folder: HubFolder
  itemsLabel: string
  active: boolean
  onSelect: () => void
  onRename: (name: string) => void
  onRecolor: (color: string | null) => void
  onDelete: () => void
}) {
  const [mode, setMode] = useState<Mode>('idle')
  const [menuOpen, setMenuOpen] = useState(false)

  if (mode === 'renaming') {
    return (
      <li>
        <InlineInput
          placeholder="Nome da pasta"
          initial={folder.name}
          className={SIDEBAR_INPUT_CLASS}
          onSubmit={(name) => {
            setMode('idle')
            if (name !== folder.name) onRename(name)
          }}
          onCancel={() => setMode('idle')}
        />
      </li>
    )
  }

  return (
    <li>
      <NavRow
        dropId={dropId(folder.id)}
        active={active}
        onSelect={onSelect}
        leading={<FolderDot color={folder.color} />}
        label={folder.name}
        count={folder.docCount}
        trailing={
          <Menu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            portal
            items={[
              { label: 'Renomear', onClick: () => setMode('renaming') },
              { label: 'Cor…', onClick: () => setMode('color') },
              { label: 'Excluir…', onClick: () => setMode('confirm-delete'), danger: true },
            ]}
          >
            <IconButton
              size="sm"
              label={`Opções da pasta ${folder.name}`}
              title="Opções"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
              icon={<Icon as={MoreHorizontal} size={12} />}
              className="mr-g1 opacity-0 transition-[opacity,color,background-color] duration-(--duration-fast) focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
            />
          </Menu>
        }
      />
      {mode === 'color' && (
        <ColorPicker
          folder={folder}
          onPick={(color) => {
            setMode('idle')
            onRecolor(color)
          }}
          onClose={() => setMode('idle')}
        />
      )}
      {mode === 'confirm-delete' && (
        <DeleteConfirm
          folder={folder}
          itemsLabel={itemsLabel}
          onConfirm={() => {
            setMode('idle')
            onDelete()
          }}
          onCancel={() => setMode('idle')}
        />
      )}
    </li>
  )
}
