import { ArrowUpRight, LayoutTemplate, PanelRight, Workflow } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { navigateToDesign, navigateToDiagram } from '@/lib/nav'
import type { ArtifactCardPlan, ArtifactKind, ArtifactRef } from './artifact-refs'
import { useArtifactLive } from './useArtifactLive'

export const KIND_LABEL: Record<ArtifactKind, string> = { diagram: 'Diagrama', design: 'Design' }
export const KIND_ICON = { diagram: Workflow, design: LayoutTemplate } as const

export function openArtifactInEditor(ref: ArtifactRef): void {
  if (ref.kind === 'diagram') navigateToDiagram(ref.id)
  else navigateToDesign(ref.id)
}

// Leituras não chegam aqui (viram ArtifactConsultChip).
function actionLabel(tool: string, calls: number): string {
  const verb = /_(create|artboard_create)$/.test(tool) ? 'Criado' : 'Editado'
  return calls > 1 ? `${verb} · ${calls} chamadas neste turno` : `${verb} pelo Claude`
}

export function ArtifactThumb({
  kind,
  src,
  editing,
  className = '',
}: {
  kind: ArtifactKind
  src: string | null
  editing: boolean
  className?: string
}) {
  return (
    <div
      className={`relative overflow-hidden rounded-control border border-[var(--color-border)] bg-[var(--color-surface-2)] ${className}`}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="h-full w-full object-contain object-center motion-safe:transition-opacity motion-safe:duration-(--duration-base)"
        />
      ) : (
        <div
          aria-hidden
          className="flex h-full w-full items-center justify-center bg-[var(--color-surface-2)] text-[var(--color-text-dim)]"
          style={{
            backgroundImage:
              'radial-gradient(color-mix(in srgb, var(--color-text-dim) 22%, transparent) 1px, transparent 1px)',
            backgroundSize: '12px 12px',
          }}
        >
          <Icon as={KIND_ICON[kind]} size={18} />
        </div>
      )}
      {editing && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-control ring-2 ring-inset ring-[var(--color-accent)]/60 motion-safe:animate-pulse"
        />
      )}
    </div>
  )
}

export function EditingLabel() {
  return (
    <span className="flex items-center gap-g1 text-[var(--color-accent)]" role="status">
      <span className="h-[6px] w-[6px] rounded-full bg-[var(--color-accent)] motion-safe:animate-pulse" />
      Claude editando…
    </span>
  )
}

export function ArtifactCard({
  plan,
  onShowSide,
  sideActive,
}: {
  plan: ArtifactCardPlan
  onShowSide?: (ref: ArtifactRef) => void
  // O painel lateral já mostra este artefato.
  sideActive?: boolean
}) {
  const { ref } = plan
  const live = useArtifactLive(ref)
  const missing = live.status === 'missing'
  const title =
    live.title ?? plan.title ?? (live.status === 'loading' ? 'Carregando…' : 'Sem título')

  return (
    <div
      data-testid="artifact-card"
      className={`group flex min-w-0 items-center gap-g3 rounded-card border bg-[var(--color-surface)] p-g2 pr-g3 motion-safe:transition-colors motion-safe:duration-(--duration-base) ${
        live.editing
          ? 'border-[var(--color-accent)]/50'
          : 'border-[var(--color-border)] hover:border-[color-mix(in_srgb,var(--color-text-dim)_45%,var(--color-border))]'
      }`}
    >
      <button
        type="button"
        disabled={missing}
        onClick={() => (onShowSide ? onShowSide(ref) : openArtifactInEditor(ref))}
        aria-label={`Ver ${KIND_LABEL[ref.kind].toLowerCase()} ${title}`}
        className="shrink-0 rounded-control @max-[26rem]/chat:hidden focus-ring disabled:cursor-default"
      >
        <ArtifactThumb
          kind={ref.kind}
          src={live.thumbnail}
          editing={live.editing}
          className="h-[60px] w-g20"
        />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-g1 text-caption text-[var(--color-text-dim)]">
          <Icon as={KIND_ICON[ref.kind]} size={12} className="shrink-0" />
          {KIND_LABEL[ref.kind]}
        </div>
        <div
          className={`truncate text-ui font-medium ${missing ? 'text-[var(--color-text-dim)] line-through' : 'text-[var(--color-text)]'}`}
          title={title}
        >
          {title}
        </div>
        <div className="mt-g0h text-caption text-[var(--color-text-dim)]">
          {missing ? (
            'Removido'
          ) : live.editing ? (
            <EditingLabel />
          ) : (
            actionLabel(plan.lastTool, plan.calls)
          )}
        </div>
      </div>
      {!missing && (
        <div className="flex shrink-0 items-center gap-g1">
          {onShowSide && (
            <button
              type="button"
              onClick={() => onShowSide(ref)}
              aria-pressed={sideActive}
              title="Ver ao lado"
              className={`flex items-center gap-g1 whitespace-nowrap rounded-control px-g2 py-g1 text-caption font-medium motion-safe:transition-colors focus-ring ${
                sideActive
                  ? 'bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)] text-[var(--color-accent)]'
                  : 'text-[var(--color-text)] hover:bg-[var(--color-surface-2)]'
              }`}
            >
              <Icon as={PanelRight} size={13} />
              {/* Coluna estreita: só o ícone; o nome acessível continua. */}
              <span className="@max-[34rem]/chat:sr-only">Ver ao lado</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => openArtifactInEditor(ref)}
            title="Abrir no editor"
            className="flex items-center gap-g1 whitespace-nowrap rounded-control px-g2 py-g1 text-caption text-[var(--color-text-dim)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] motion-safe:transition-colors focus-ring"
          >
            <span className="@max-[22rem]/chat:sr-only">Abrir</span>
            <Icon as={ArrowUpRight} size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
