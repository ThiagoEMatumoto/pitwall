import type { ComponentType, ReactNode } from 'react'
import { Archive, FolderOpen, Inbox, PenTool, SearchX, type LucideProps } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { Button } from '@/components/ui/primitives'
import { useDesignStore, type HubSection } from '@/store/designStore'
import type { DesignDocumentMeta } from '@shared/types/design'
import { DocCard } from './DocCard'
import { allDocsNew } from './doc-new'

const SKELETONS = 6
// 200px: a 900px de janela o hub estreito ainda cabe duas colunas.
const GRID =
  'grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-g4 p-g6 @max-[800px]/hub:p-g4'

function Empty({
  icon,
  title,
  children,
  actions,
}: {
  icon: ComponentType<LucideProps>
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-1 items-center justify-center px-g6 py-g16">
      <div className="flex max-w-g80 flex-col items-center gap-g2 text-center">
        <span className="mb-g2 flex size-g10 items-center justify-center rounded-card border border-hairline bg-surface-2 text-text-dim">
          <Icon as={icon} size={20} />
        </span>
        <h2 className="text-headline text-text">{title}</h2>
        <p className="text-ui text-text-dim">{children}</p>
        {actions && <div className="mt-g3 flex flex-wrap justify-center gap-g2">{actions}</div>}
      </div>
    </div>
  )
}

export interface HubGridProps {
  section: HubSection
  docs: DesignDocumentMeta[]
  // The section before search: tells "empty folder" from "no match".
  sectionCount: number
  query: string
  loading: boolean
  onCreate: () => void
  onAsk: () => void
  onClearQuery: () => void
}

export function HubGrid({
  section,
  docs,
  sectionCount,
  query,
  loading,
  onCreate,
  onAsk,
  onClearQuery,
}: HubGridProps) {
  // Mesma regra do selo no card; booleano, então o seletor é estável.
  const allNew = useDesignStore((s) => allDocsNew(docs, s.lastFinishAt, s.lastSeenAt))

  if (loading && sectionCount === 0) {
    return (
      <div aria-busy="true" aria-label="Carregando designs" className={GRID}>
        {/* Mesma geometria do DocCard: a grade não pula quando os cards chegam. */}
        {Array.from({ length: SKELETONS }, (_, i) => (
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
    )
  }

  if (sectionCount === 0) {
    if (section === 'recent') {
      return (
        <Empty
          icon={PenTool}
          title="Seu primeiro design começa aqui"
          actions={
            <>
              <Button variant="primary" onClick={onCreate}>
                Novo design
              </Button>
              <Button variant="secondary" onClick={onAsk}>
                Pedir ao Claude
              </Button>
            </>
          }
        >
          Crie um documento em branco ou descreva o que você quer (ex.: “desenha a landing do
          produto”) e deixe o Claude desenhar.
        </Empty>
      )
    }
    if (section === 'archived') {
      return (
        <Empty icon={Archive} title="Nada arquivado">
          Designs arquivados saem das listas, mas ficam guardados aqui para quando você precisar.
        </Empty>
      )
    }
    if (section === 'unfiled') {
      return (
        <Empty icon={Inbox} title="Tudo organizado">
          Todos os designs estão em alguma pasta.
        </Empty>
      )
    }
    return (
      <Empty
        icon={FolderOpen}
        title="Esta pasta está vazia"
        actions={
          <Button variant="primary" onClick={onCreate}>
            Novo design
          </Button>
        }
      >
        Arraste designs para cá ou crie um novo.
      </Empty>
    )
  }

  if (docs.length === 0) {
    return (
      <Empty
        icon={SearchX}
        title={`Nenhum design com “${query.trim()}”`}
        actions={
          <Button variant="secondary" onClick={onClearQuery}>
            Limpar busca
          </Button>
        }
      >
        A busca olha só os títulos desta seção.
      </Empty>
    )
  }

  return (
    <ul aria-label="Designs" className={GRID}>
      {docs.map((d, i) => (
        <li key={d.id}>
          <DocCard doc={d} index={i} showFolder={section === 'recent'} allNew={allNew} />
        </li>
      ))}
    </ul>
  )
}
