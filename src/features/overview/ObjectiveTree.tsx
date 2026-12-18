import type { OverviewObjectiveNode } from '../../../shared/types/ipc'
import { TreeNode } from './TreeNode'

// Árvore hierárquica do dashboard: raízes (objetivos sem pai) expandidas por
// default; cada nó expande KRs → tarefas/features, tarefas diretas, features
// vinculadas e sub-objetivos recursivos. O heading é do dono (seção colapsável
// "Árvore de objetivos" da Home).
export function ObjectiveTree({ nodes }: { nodes: OverviewObjectiveNode[] }) {
  return (
    <section>
      {nodes.length === 0 ? (
        <div className="rounded-card border border-[var(--color-border)] bg-[var(--color-surface)] px-g3 py-g8 text-center text-ui text-[var(--color-text-dim)]">
          Nenhum objetivo por aqui ainda.
        </div>
      ) : (
        <ul className="flex flex-col gap-g2">
          {nodes.map((n) => (
            <TreeNode key={n.objective.id} node={n} defaultExpanded />
          ))}
        </ul>
      )}
    </section>
  )
}
