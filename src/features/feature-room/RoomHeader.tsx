import { Kbd } from '@/components/ui/ShortcutHints'
import { Button } from '@/components/ui/primitives'
import type { RoomObjectiveLink } from '../../../shared/types/feature-room'

// Contagem neutra: a cor da atenção é só da fila. Com algo pendente o número sobe para text.
const badgeStyle = (n: number) => ({
  background: 'var(--color-surface-2)',
  color: n > 0 ? 'var(--color-text)' : 'var(--color-text-dim)',
  boxShadow: 'inset 0 0 0 1px var(--color-border)',
})

export function objectiveChainText(links: RoomObjectiveLink[]): string {
  return links
    .map((l) =>
      l.krTitle
        ? `Objetivo: ${l.objectiveTitle} › KR: ${l.krTitle}`
        : `Objetivo: ${l.objectiveTitle}`,
    )
    .join(' · ')
}

interface Props {
  backBadge: number // pedidos de OUTRAS features
  onBack: () => void
  title: string
  chain: RoomObjectiveLink[]
  needsYou: number
  canDelegate: boolean
  onSeeMap: () => void
  onFeatures: () => void
  onNewChild: () => void
  onStartMother: () => void
}

// Barra da Room: feature + cadeia objetivo › KR, e os caminhos de saída.
export function RoomHeader({
  backBadge,
  onBack,
  title,
  chain,
  needsYou,
  canDelegate,
  onSeeMap,
  onFeatures,
  onNewChild,
  onStartMother,
}: Props) {
  const chainText = objectiveChainText(chain)
  return (
    <header className="@container flex min-w-0 items-center gap-g4 overflow-hidden border-b border-[var(--color-border)] bg-[var(--color-surface)] px-g4 py-g2">
      <Button
        variant="secondary"
        size="sm"
        onClick={onBack}
        title="Voltar para Todas as mães (Esc)"
        aria-label={`Todas as mães, ${backBadge} precisa de você em outras features`}
        data-testid="room-back-all"
      >
        {/* Abaixo de 48rem os rótulos encurtam; o nome acessível segue o longo. */}
        <span className="@max-[48rem]:hidden">← Todas as mães</span>
        <span className="hidden @max-[48rem]:inline">←</span>
        {backBadge > 0 && (
          <span
            data-testid="room-back-badge"
            className="ml-g1 inline-flex h-g5 min-w-g5 items-center justify-center rounded-full px-g1 text-caption font-bold tabular-nums"
            style={badgeStyle(backBadge)}
          >
            {backBadge}
          </span>
        )}
      </Button>
      <div className="flex min-w-g20 flex-1 flex-col gap-px">
        <h1 className="m-0 truncate text-body font-semibold" data-testid="room-title">
          {title}
        </h1>
        {chainText && (
          <div
            className="truncate text-label text-[var(--color-text-dim)]"
            data-testid="room-objective"
            title={chainText}
          >
            {chainText}
          </div>
        )}
      </div>
      <Button
        variant="secondary"
        size="sm"
        onClick={onSeeMap}
        aria-label="Ver no mapa"
        data-testid="room-see-map"
      >
        <span className="@max-[48rem]:hidden">Ver no mapa</span>
        <span className="hidden @max-[48rem]:inline">Mapa</span>
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={onFeatures}
        aria-haspopup="dialog"
        aria-label={`Features (Ctrl+\`), ${needsYou} precisa de você`}
        title="Trocar de feature (Ctrl+`)"
        data-testid="room-features"
      >
        Features
        <span className="contents @max-[61rem]:hidden">
          <Kbd>Ctrl</Kbd>
          <Kbd>`</Kbd>
        </span>
        <span
          data-testid="room-features-badge"
          className="inline-flex h-g5 min-w-g5 items-center justify-center rounded-full px-g1 text-caption font-bold tabular-nums"
          style={badgeStyle(needsYou)}
        >
          {needsYou}
        </span>
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={!canDelegate}
        title={canDelegate ? 'Criar filha' : 'Uma filha precisa de uma mãe'}
        onClick={onNewChild}
        aria-haspopup="dialog"
        data-testid="room-new-child"
      >
        + Filha
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={onStartMother}
        aria-haspopup="dialog"
        aria-label="Iniciar sessão-mãe"
        data-testid="room-start-mother"
      >
        <span className="@max-[48rem]:hidden">＋ Iniciar sessão-mãe</span>
        <span className="hidden @max-[48rem]:inline">＋ Mãe</span>
      </Button>
    </header>
  )
}
