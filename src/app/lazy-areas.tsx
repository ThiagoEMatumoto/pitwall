import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { whenBootIdle } from '@/features/splash'

// Áreas fora do bloco de projetos saem do bundle inicial: cada uma vira um chunk
// baixado no prefetch ocioso (ou na primeira visita, se ela vier antes).
// Cada área tem o próprio <Suspense>: um boundary em volta do <main> esconderia
// os terminais (display:none) enquanto uma área irmã carrega.

interface LazyArea {
  Area: ComponentType
  preload: () => Promise<ComponentType>
}

function lazyArea(load: () => Promise<ComponentType>, fallback: ReactNode): LazyArea {
  let loaded: ComponentType | null = null
  const preload = () =>
    load().then((component) => {
      loaded = component
      return component
    })
  const Lazy = lazy(() => preload().then((component) => ({ default: component })))

  function Area() {
    // React.lazy suspende na 1ª montagem mesmo com o módulo já baixado (o then do
    // import é assíncrono). Se o prefetch já trouxe o componente, renderiza direto.
    // Decidido uma vez por montagem: alternar entre Lazy e o componente remontaria a área.
    const [Ready] = useState(() => loaded)
    // Chunk que falha (ex.: arquivos trocados por uma atualização com o app aberto)
    // fica contido na área: o boundary do App desmontaria os terminais junto.
    return (
      <ErrorBoundary>
        {Ready ? (
          <Ready />
        ) : (
          <Suspense fallback={fallback}>
            <Lazy />
          </Suspense>
        )}
      </ErrorBoundary>
    )
  }

  return { Area, preload }
}

const areaFallback = <div className="flex-1" />

const features = lazyArea(
  () => import('@/features/features/FeaturesArea').then((m) => m.FeaturesArea),
  areaFallback,
)
const overview = lazyArea(
  () => import('@/features/overview/OverviewArea').then((m) => m.OverviewArea),
  areaFallback,
)
const objectives = lazyArea(
  () => import('@/features/objectives/ObjectivesArea').then((m) => m.ObjectivesArea),
  areaFallback,
)
const architecture = lazyArea(
  () => import('@/features/architecture/ArchitectureArea').then((m) => m.ArchitectureArea),
  areaFallback,
)
const handoffs = lazyArea(
  () => import('@/features/handoffs/HandoffsPanel').then((m) => m.HandoffsPanel),
  areaFallback,
)
const diagrams = lazyArea(
  () => import('@/features/diagrams/DiagramsArea').then((m) => m.DiagramsArea),
  areaFallback,
)
const design = lazyArea(
  () => import('@/features/design/DesignArea').then((m) => m.DesignArea),
  areaFallback,
)
const tasks = lazyArea(
  () => import('@/features/tasks/TasksArea').then((m) => m.TasksArea),
  areaFallback,
)
const ccConfigs = lazyArea(
  () => import('@/features/cc-configs/CcConfigsArea').then((m) => m.CcConfigsArea),
  areaFallback,
)
const metrics = lazyArea(
  () => import('@/features/metrics/MetricsArea').then((m) => m.MetricsArea),
  areaFallback,
)
const featureRoom = lazyArea(
  () => import('@/features/feature-room/FeatureRoom').then((m) => m.FeatureRoom),
  areaFallback,
)
// O mapa monta dentro de um div absoluto que já pinta o fundo: fallback vazio basta.
const sessionMap = lazyArea(
  () => import('@/features/session-canvas/SessionMap').then((m) => m.SessionMap),
  null,
)

export const FeaturesArea = features.Area
export const OverviewArea = overview.Area
export const ObjectivesArea = objectives.Area
export const ArchitectureArea = architecture.Area
export const HandoffsPanel = handoffs.Area
export const DiagramsArea = diagrams.Area
export const DesignArea = design.Area
export const TasksArea = tasks.Area
export const CcConfigsArea = ccConfigs.Area
export const MetricsArea = metrics.Area
export const FeatureRoom = featureRoom.Area
export const SessionMap = sessionMap.Area

const ALL_AREAS: readonly LazyArea[] = [
  features,
  overview,
  objectives,
  architecture,
  handoffs,
  diagrams,
  design,
  tasks,
  ccConfigs,
  metrics,
  featureRoom,
  sessionMap,
]

// Depois do boot (intro fora da tela), baixa as áreas no tempo ocioso para que
// trocar de área não passe pelo fallback. O app monta no fim da intro: um prefetch
// no primeiro ocioso cairia no fade de saída.
export function usePrefetchLazyAreas(): void {
  useEffect(() => {
    let cancelled = false
    void whenBootIdle().then(() => {
      if (cancelled) return
      for (const area of ALL_AREAS) {
        // Falha aqui não some: a montagem da área refaz o import e o erro aparece lá.
        area.preload().catch(() => undefined)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])
}
