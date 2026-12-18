import {
  ArrowRightLeft,
  BarChart3,
  CircleDot,
  Flag,
  Folder,
  Home,
  Layers,
  PenTool,
  SlidersHorizontal,
  SquareCheck,
  Target,
  Workflow,
} from 'lucide-react'
import type { LucideProps } from 'lucide-react'
import type { ComponentType } from 'react'
import type { Area } from '@/store/appStore'

export interface AreaDef {
  id: Area
  icon: ComponentType<LucideProps>
  label: string
}

export interface AreaSection {
  id: string
  label: string
  areas: AreaDef[]
}

// Fonte única da navegação: a Sidebar desenha estas seções e a toolbar tira daqui
// o rótulo do breadcrumb. Home primeiro: é a área default no boot.
export const AREA_SECTIONS: AreaSection[] = [
  {
    id: 'work',
    label: 'Trabalho',
    areas: [
      { id: 'overview', icon: Home, label: 'Home' },
      { id: 'room', icon: CircleDot, label: 'Room' },
      { id: 'projects', icon: Folder, label: 'Projetos' },
    ],
  },
  {
    id: 'plan',
    label: 'Planejar',
    areas: [
      { id: 'features', icon: Flag, label: 'Features' },
      { id: 'objectives', icon: Target, label: 'Objetivos' },
      { id: 'tasks', icon: SquareCheck, label: 'Tarefas' },
      { id: 'handoffs', icon: ArrowRightLeft, label: 'Handoffs' },
    ],
  },
  {
    id: 'create',
    label: 'Criar',
    areas: [
      { id: 'design', icon: PenTool, label: 'Design' },
      { id: 'diagrams', icon: Workflow, label: 'Diagramas' },
      { id: 'architecture', icon: Layers, label: 'Arquitetura' },
    ],
  },
  {
    id: 'system',
    label: 'Sistema',
    areas: [
      { id: 'cc-configs', icon: SlidersHorizontal, label: 'Configs do CC' },
      { id: 'metrics', icon: BarChart3, label: 'Métricas' },
    ],
  },
]

const LABELS = new Map<Area, string>(
  AREA_SECTIONS.flatMap((s) => s.areas.map((a) => [a.id, a.label] as const)),
)

export function areaLabel(area: Area): string {
  return LABELS.get(area) ?? area
}
