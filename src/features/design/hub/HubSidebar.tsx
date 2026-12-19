import { useState } from 'react'
import { Archive, Clock, Inbox, Plus } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { IconButton } from '@/components/ui/primitives'
import { useDesignStore } from '@/store/designStore'
import { InlineInput } from '../InlineInput'
import { FolderItem, SIDEBAR_INPUT_CLASS } from './FolderItem'
import { dropId } from './hub-filter'
import { NavRow } from './NavRow'

export function HubSidebar() {
  const docs = useDesignStore((s) => s.docs)
  const folders = useDesignStore((s) => s.folders)
  const hubFolder = useDesignStore((s) => s.hubFolder)
  const setHubFolder = useDesignStore((s) => s.setHubFolder)
  const createFolder = useDesignStore((s) => s.createFolder)
  const [creating, setCreating] = useState(false)

  const unfiled = docs.filter((d) => d.folderId === null).length

  // Abaixo de 800px de hub vira trilho w-g12: só ícones e pontos (ver NavRow).
  return (
    <aside className="flex w-[240px] shrink-0 flex-col border-r border-hairline bg-surface @max-[800px]/hub:w-g12">
      <div className="px-g4 pb-g3 pt-g4 @max-[800px]/hub:hidden">
        <h2 className="text-ui font-semibold text-text">Design</h2>
      </div>
      <nav aria-label="Seções de designs" className="min-h-0 flex-1 overflow-y-auto px-g2 pb-g3 @max-[800px]/hub:pt-g4">
        <NavRow
          active={hubFolder === 'recent'}
          onSelect={() => setHubFolder('recent')}
          leading={<Icon as={Clock} size={16} />}
          label="Recentes"
          count={docs.length}
        />

        <div className="mt-g5 flex items-center justify-between pb-g1 pl-g2 pr-g1 @max-[800px]/hub:hidden">
          <span className="text-caption text-text-dim">Pastas</span>
          <IconButton
            size="sm"
            label="Nova pasta"
            onClick={() => setCreating(true)}
            icon={<Icon as={Plus} size={12} />}
          />
        </div>
        {creating && (
          <InlineInput
            placeholder="Nome da pasta"
            className={SIDEBAR_INPUT_CLASS}
            onSubmit={(name) => {
              setCreating(false)
              void createFolder(name).then((f) => f && setHubFolder(f.id))
            }}
            onCancel={() => setCreating(false)}
          />
        )}
        <ul className="flex flex-col gap-px @max-[800px]/hub:mt-g3">
          {folders.map((f) => (
            <FolderItem key={f.id} folder={f} />
          ))}
        </ul>
        {folders.length === 0 && !creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="w-full rounded-control p-g2 text-left text-caption text-text-dim transition-colors duration-(--duration-fast) hover:bg-fill-hover hover:text-text active:bg-fill-active focus-ring @max-[800px]/hub:hidden"
          >
            Crie uma pasta para agrupar designs por projeto ou cliente.
          </button>
        )}

        <div className="mt-g5 flex flex-col gap-px border-t border-hairline pt-g3">
          <NavRow
            dropId={dropId(null)}
            active={hubFolder === 'unfiled'}
            onSelect={() => setHubFolder('unfiled')}
            leading={<Icon as={Inbox} size={16} />}
            label="Sem pasta"
            count={unfiled}
          />
          <NavRow
            active={hubFolder === 'archived'}
            onSelect={() => setHubFolder('archived')}
            leading={<Icon as={Archive} size={16} />}
            label="Arquivados"
          />
        </div>
      </nav>
    </aside>
  )
}
