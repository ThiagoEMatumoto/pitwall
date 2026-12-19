import { useState } from "react";
import { LayoutTemplate, Library, Plus, Search, X } from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Button, IconButton } from "@/components/ui/primitives";
import { cx } from "@/features/brand";
import { useDiagramsStore } from "@/store/diagramsStore";
import { LibraryCatalogDialog } from "../LibraryCatalogDialog";
import { TemplatePickerDialog } from "../TemplatePickerDialog";
import type { DiagramHubSort } from "./diagram-hub";

const SORTS: Array<{ value: DiagramHubSort; label: string }> = [
  { value: "recent", label: "Recentes" },
  { value: "name", label: "Nome" },
];

export function DiagramsHubHeader({
  title,
  count,
  creating,
  onCreate,
}: {
  title: string;
  count: number;
  creating: boolean;
  onCreate: () => void;
}) {
  const query = useDiagramsStore((s) => s.hubQuery);
  const sort = useDiagramsStore((s) => s.hubSort);
  const setQuery = useDiagramsStore((s) => s.setHubQuery);
  const setSort = useDiagramsStore((s) => s.setHubSort);
  const createFromTemplate = useDiagramsStore((s) => s.createFromTemplate);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [librariesOpen, setLibrariesOpen] = useState(false);

  // Hub estreito (<800px): uma linha só; a busca cede primeiro (até min-w-g24) e
  // o título só trunca acima de 1/4 da linha. No largo a linha ainda quebra,
  // como no hub do Design.
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-g4 gap-y-g3 border-b border-hairline px-g6 py-g4 @max-[800px]/hub:flex-nowrap @max-[800px]/hub:px-g4">
      <div className="flex min-w-0 items-baseline gap-g2 @max-[800px]/hub:max-w-1/4 @max-[800px]/hub:shrink-0">
        <h1 className="min-w-0 truncate text-title text-text">{title}</h1>
        <span
          className="shrink-0 text-label text-text-dim numeric-tabular"
          aria-label={`${count} diagramas`}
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
            value={query}
            placeholder="Buscar diagramas"
            aria-label="Buscar diagramas"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            className="h-g8 w-full rounded-control border border-hairline bg-surface pl-g8 pr-g8 text-ui text-text placeholder:text-text-dim focus-ring"
          />
          {query && (
            <IconButton
              size="sm"
              label="Limpar busca"
              icon={<Icon as={X} size={12} />}
              onClick={() => setQuery("")}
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
              aria-pressed={sort === s.value}
              onClick={() => setSort(s.value)}
              className={cx(
                "h-full rounded-control px-g3 text-label transition-colors duration-(--duration-fast) focus-ring",
                sort === s.value
                  ? "bg-fill-active text-text"
                  : "text-text-dim hover:bg-fill-hover hover:text-text active:bg-fill-active",
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        <IconButton
          label="Bibliotecas"
          title="Bibliotecas de shapes"
          icon={<Icon as={Library} size={16} />}
          onClick={() => setLibrariesOpen(true)}
          className="shrink-0"
        />
        <IconButton
          label="Novo a partir de modelo"
          icon={<Icon as={LayoutTemplate} size={16} />}
          onClick={() => setTemplatesOpen(true)}
          className="shrink-0"
        />
        <Button
          variant="primary"
          loading={creating}
          onClick={onCreate}
          className="shrink-0"
        >
          <Icon as={Plus} size={14} />
          Novo diagrama
        </Button>
      </div>

      <TemplatePickerDialog
        open={templatesOpen}
        onClose={() => setTemplatesOpen(false)}
        onPick={createFromTemplate}
      />
      <LibraryCatalogDialog open={librariesOpen} onClose={() => setLibrariesOpen(false)} />
    </header>
  );
}
