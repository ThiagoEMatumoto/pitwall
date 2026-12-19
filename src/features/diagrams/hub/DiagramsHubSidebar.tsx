import { useState } from "react";
import { Archive, Clock, Inbox, Plus } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { IconButton } from "@/components/ui/primitives";
import { InlineInput } from "@/features/design/InlineInput";
import { FolderRow, SIDEBAR_INPUT_CLASS } from "@/features/design/hub/FolderItem";
import { dropId } from "@/features/design/hub/hub-filter";
import { NavRow } from "@/features/design/hub/NavRow";
import { useDiagramsStore } from "@/store/diagramsStore";

export function DiagramsHubSidebar() {
  const diagrams = useDiagramsStore((s) => s.diagrams);
  const folders = useDiagramsStore((s) => s.folders);
  const section = useDiagramsStore((s) => s.hubSection);
  const setSection = useDiagramsStore((s) => s.setHubSection);
  const createFolder = useDiagramsStore((s) => s.createFolder);
  const renameFolder = useDiagramsStore((s) => s.renameFolder);
  const recolorFolder = useDiagramsStore((s) => s.recolorFolder);
  const deleteFolder = useDiagramsStore((s) => s.deleteFolder);
  const [creating, setCreating] = useState(false);

  const unfiled = diagrams.filter((d) => d.folderId === null).length;

  // Abaixo de 800px de hub vira trilho w-g12: só ícones e pontos (ver NavRow).
  return (
    <aside className="flex w-[240px] shrink-0 flex-col border-r border-hairline bg-surface @max-[800px]/hub:w-g12">
      <div className="px-g4 pb-g3 pt-g4 @max-[800px]/hub:hidden">
        <h2 className="text-ui font-semibold text-text">Diagramas</h2>
      </div>
      <nav
        aria-label="Seções de diagramas"
        className="min-h-0 flex-1 overflow-y-auto px-g2 pb-g3 @max-[800px]/hub:pt-g4"
      >
        <NavRow
          active={section === "recent"}
          onSelect={() => setSection("recent")}
          leading={<Icon as={Clock} size={16} />}
          label="Recentes"
          count={diagrams.length}
        />

        <div className="mt-g5 flex items-center justify-between pb-g1 pl-g2 pr-g1 @max-[800px]/hub:hidden">
          <span className="text-caption text-text-dim">Pastas</span>
          <IconButton
            size="sm"
            label="Nova pasta"
            icon={<Icon as={Plus} size={12} />}
            onClick={() => setCreating(true)}
          />
        </div>
        {creating && (
          <InlineInput
            placeholder="Nome da pasta"
            className={SIDEBAR_INPUT_CLASS}
            onSubmit={(name) => {
              setCreating(false);
              void createFolder(name).then((f) => f && setSection(f.id));
            }}
            onCancel={() => setCreating(false)}
          />
        )}
        <ul className="flex flex-col gap-px @max-[800px]/hub:mt-g3">
          {folders.map((f) => (
            <FolderRow
              key={f.id}
              folder={f}
              itemsLabel="diagramas"
              active={section === f.id}
              onSelect={() => setSection(f.id)}
              onRename={(name) => void renameFolder(f.id, name)}
              onRecolor={(color) => void recolorFolder(f.id, color)}
              onDelete={() => void deleteFolder(f.id)}
            />
          ))}
        </ul>
        {folders.length === 0 && !creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="w-full rounded-control p-g2 text-left text-caption text-text-dim transition-colors duration-(--duration-fast) hover:bg-fill-hover hover:text-text active:bg-fill-active focus-ring @max-[800px]/hub:hidden"
          >
            Crie uma pasta para agrupar diagramas por projeto ou tema.
          </button>
        )}

        <div className="mt-g5 flex flex-col gap-px border-t border-hairline pt-g3">
          <NavRow
            dropId={dropId(null)}
            active={section === "unfiled"}
            onSelect={() => setSection("unfiled")}
            leading={<Icon as={Inbox} size={16} />}
            label="Sem pasta"
            count={unfiled}
          />
          <NavRow
            active={section === "archived"}
            onSelect={() => setSection("archived")}
            leading={<Icon as={Archive} size={16} />}
            label="Arquivados"
          />
        </div>
      </nav>
    </aside>
  );
}
