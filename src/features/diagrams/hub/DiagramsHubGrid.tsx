import type { ComponentType, ReactNode } from "react";
import {
  Archive,
  FolderOpen,
  Inbox,
  SearchX,
  Workflow,
  type LucideProps,
} from "lucide-react";
import { Icon } from "@/components/ui/Icon";
import { Button } from "@/components/ui/primitives";
import type { DiagramMeta } from "../../../../shared/types/ipc";
import { DiagramCard } from "./DiagramCard";
import type { DiagramHubSection } from "./diagram-hub";

const SKELETONS = 6;
// 200px: a 900px de janela o hub estreito ainda cabe duas colunas.
const GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-g4 p-g6 @max-[800px]/hub:p-g4";

function Empty({
  icon,
  title,
  children,
  actions,
}: {
  icon: ComponentType<LucideProps>;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-g6 py-g16">
      <div className="flex max-w-sm flex-col items-center gap-g2 text-center">
        <span className="mb-g1 flex size-g10 items-center justify-center rounded-card border border-hairline bg-surface-2 text-text-dim">
          <Icon as={icon} size={20} />
        </span>
        <h2 className="text-headline text-text">{title}</h2>
        <p className="text-ui text-text-dim">{children}</p>
        {actions && (
          <div className="mt-g2 flex flex-wrap justify-center gap-g2">{actions}</div>
        )}
      </div>
    </div>
  );
}

export function DiagramsHubGrid({
  section,
  diagrams,
  sectionCount,
  query,
  loading,
  onCreate,
  onClearQuery,
}: {
  section: DiagramHubSection;
  diagrams: DiagramMeta[];
  // A seção antes da busca: separa "pasta vazia" de "nada bate".
  sectionCount: number;
  query: string;
  loading: boolean;
  onCreate: () => void;
  onClearQuery: () => void;
}) {
  if (loading && sectionCount === 0) {
    return (
      <div aria-busy="true" aria-label="Carregando diagramas" className={GRID}>
        {Array.from({ length: SKELETONS }, (_, i) => (
          // Mesma geometria do DiagramCard: a grade não pula quando os cards chegam.
          <div
            key={i}
            className="flex flex-col gap-g3 rounded-panel border border-hairline bg-surface p-g3"
          >
            <div className="pw-agent-skeleton aspect-[16/10] rounded-control bg-surface-2" />
            <div className="flex flex-col gap-g1">
              <div className="flex h-g6 items-center">
                <div className="pw-agent-skeleton h-g3 w-2/3 rounded-control bg-surface-2" />
              </div>
              <div className="flex h-g4 items-center">
                <div className="pw-agent-skeleton h-g2 w-1/3 rounded-control bg-surface-2" />
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (sectionCount === 0) {
    if (section === "recent") {
      return (
        <Empty
          icon={Workflow}
          title="Nenhum diagrama ainda"
          actions={
            <Button variant="primary" onClick={onCreate}>
              Novo diagrama
            </Button>
          }
        >
          Peça a uma sessão do Claude para criar um (ex.: “desenha a arquitetura
          desse repo”) — ou comece um em branco.
        </Empty>
      );
    }
    if (section === "archived") {
      return (
        <Empty icon={Archive} title="Nada arquivado">
          Diagramas arquivados saem das listas, mas ficam guardados aqui.
        </Empty>
      );
    }
    if (section === "unfiled") {
      return (
        <Empty icon={Inbox} title="Tudo organizado">
          Todos os diagramas estão em alguma pasta.
        </Empty>
      );
    }
    return (
      <Empty
        icon={FolderOpen}
        title="Esta pasta está vazia"
        actions={
          <Button variant="primary" onClick={onCreate}>
            Novo diagrama
          </Button>
        }
      >
        Arraste diagramas para cá ou crie um novo.
      </Empty>
    );
  }

  if (diagrams.length === 0) {
    return (
      <Empty
        icon={SearchX}
        title={`Nenhum diagrama com “${query.trim()}”`}
        actions={
          <Button variant="secondary" onClick={onClearQuery}>
            Limpar busca
          </Button>
        }
      >
        A busca olha só os títulos desta seção.
      </Empty>
    );
  }

  return (
    <ul aria-label="Diagramas" className={GRID}>
      {diagrams.map((d, i) => (
        <li key={d.id}>
          <DiagramCard diagram={d} index={i} showFolder={section === "recent"} />
        </li>
      ))}
    </ul>
  );
}
