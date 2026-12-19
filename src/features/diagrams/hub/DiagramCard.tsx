import { useState, type CSSProperties } from "react";
import { useDraggable } from "@dnd-kit/core";
import { MoreHorizontal } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { IconButton, Surface } from "@/components/ui/primitives";
import { cx } from "@/features/brand";
import { InlineInput } from "@/features/design/InlineInput";
import { moveSection } from "@/features/design/hub/doc-menu";
import { folderDotStyle } from "@/features/design/hub/folder-colors";
import { useDiagramsStore } from "@/store/diagramsStore";
import type { DiagramMeta } from "../../../../shared/types/ipc";
import { KIND_LABEL, relativeTime } from "../diagram-labels";
import { DiagramThumb } from "./DiagramThumb";

// O stagger de entrada para de crescer depois de uma dúzia de cards.
const MAX_STAGGER = 12;

export function DiagramCard({
  diagram,
  index,
  showFolder,
}: {
  diagram: DiagramMeta;
  index: number;
  showFolder: boolean;
}) {
  const folders = useDiagramsStore((s) => s.folders);
  const select = useDiagramsStore((s) => s.select);
  const move = useDiagramsStore((s) => s.move);
  const rename = useDiagramsStore((s) => s.rename);
  const archive = useDiagramsStore((s) => s.archive);
  const unarchive = useDiagramsStore((s) => s.unarchive);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // Selecionar texto no campo de renomear não pode levantar o card.
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: diagram.id,
    disabled: renaming,
  });

  const archived = diagram.status === "archived";
  const folder = showFolder
    ? folders.find((f) => f.id === diagram.folderId)
    : undefined;

  return (
    <article
      ref={setNodeRef}
      {...listeners}
      data-testid="diagram-card"
      className={cx(
        "group relative home-rise motion-reduce:animate-none",
        isDragging && "opacity-40",
      )}
      style={{ "--i": Math.min(index, MAX_STAGGER) } as CSSProperties}
    >
      <div
        className={cx(
          "flex h-full flex-col rounded-panel border border-hairline bg-surface p-g3",
          "transition-[translate,scale,box-shadow,background-color] duration-(--duration-base) ease-spring-smooth hover:-translate-y-[2px] hover:shadow-elevation-2",
          // Apertar o card afunda; apertar o menu dele ou o campo de renomear não.
          // Só com movimento permitido, no mesmo seletor do DocCard do Design.
          !renaming &&
            "active:duration-(--duration-fast) active:ease-spring-snappy motion-safe:[&:active:not(:has([data-card-action]:active))]:scale-[0.98]",
          "motion-reduce:transition-none motion-reduce:hover:translate-y-0",
        )}
      >
        <div className="relative aspect-[16/10] overflow-hidden rounded-control border border-hairline bg-surface-2">
          <DiagramThumb kind={diagram.kind} thumbnail={diagram.thumbnail} />
        </div>

        <div className="flex items-start gap-g1 pt-g2">
          <div className="min-w-0 flex-1">
            {renaming ? (
              <InlineInput
                placeholder="Nome do diagrama"
                initial={diagram.title}
                className="relative z-10 h-g6 w-full rounded-control border border-hairline bg-bg px-g1 text-ui text-text focus-ring"
                onSubmit={(title) => {
                  setRenaming(false);
                  if (title !== diagram.title) void rename(diagram.id, title);
                }}
                onCancel={() => setRenaming(false)}
              />
            ) : (
              // Esticado sobre o card inteiro: um tab stop, o card é o alvo. O anel
              // de foco fica no ::after para contornar o card, não só o título.
              <button
                type="button"
                onClick={() => void select(diagram.id)}
                className="block w-full truncate text-left text-ui font-medium text-text outline-none after:absolute after:inset-0 after:rounded-panel focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-solid focus-visible:after:outline-focus-ring"
              >
                {diagram.title}
              </button>
            )}
            <div className="flex min-w-0 items-center gap-g1 text-caption text-text-dim">
              <span className="shrink-0">{KIND_LABEL[diagram.kind]}</span>
              <span aria-hidden>·</span>
              <span className="shrink-0 numeric-tabular">
                {relativeTime(diagram.updatedAt)}
              </span>
              {folder && (
                <>
                  <span aria-hidden>·</span>
                  <span className="flex min-w-0 items-center gap-g1">
                    <span
                      aria-hidden
                      className="size-g2 shrink-0 rounded-full"
                      style={folderDotStyle(folder.color)}
                    />
                    <span className="truncate">{folder.name}</span>
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Eventos de ponteiro do menu (portal) borbulham por aqui no React,
              não até o card arrastável. */}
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
                  title: "Diagrama",
                  items: [
                    { label: "Renomear", onClick: () => setRenaming(true) },
                    archived
                      ? {
                          label: "Desarquivar",
                          onClick: () => void unarchive(diagram.id),
                        }
                      : {
                          label: "Arquivar",
                          onClick: () => void archive(diagram.id),
                          danger: true,
                        },
                  ],
                },
                moveSection(folders, diagram.folderId, (folderId) =>
                  void move(diagram.id, folderId),
                ),
              ]}
            >
              <IconButton
                size="sm"
                label={`Opções de ${diagram.title}`}
                title="Opções"
                icon={<Icon as={MoreHorizontal} size={14} />}
                onClick={() => setMenuOpen((o) => !o)}
                aria-expanded={menuOpen}
                className="opacity-0 transition-[color,background-color,opacity] duration-(--duration-fast) focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
              />
            </Menu>
          </div>
        </div>
      </div>
    </article>
  );
}

// O que segue o ponteiro durante o arraste: thumbnail + título.
export function DiagramDragChip({ diagram }: { diagram: DiagramMeta }) {
  return (
    <Surface
      elevation={2}
      className="flex w-g48 cursor-grabbing items-center gap-g2 overflow-hidden p-g1 pr-g3"
    >
      <div className="aspect-[16/10] w-g12 shrink-0 overflow-hidden rounded-control bg-surface-2">
        <DiagramThumb kind={diagram.kind} thumbnail={diagram.thumbnail} />
      </div>
      <span className="truncate text-label font-medium text-text">
        {diagram.title}
      </span>
    </Surface>
  );
}
