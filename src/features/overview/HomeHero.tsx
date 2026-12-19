import { RefreshCw } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { IconButton } from '@/components/ui/primitives'
import { cx } from '@/features/brand'
import { attentionCount } from '@/features/session-switcher/attention-queue'
import { useAttentionQueue } from '@/features/session-switcher/useAttentionQueue'
import { useAppStore } from '@/store/appStore'
import { useMinuteClock } from '@/features/session-canvas/map-live'
import { groupLiveSessions } from '../../../shared/home-selectors'
import type { MetricsSnapshot, OverviewCounts } from '../../../shared/types/ipc'
import { HeroKpis } from './HeroKpis'
import { heroCopy, heroStamp } from './home-model'

// Escuros: o "você." em flag-attention (≥4.5:1, home-contrast.test.ts). Claro
// (data-scheme='light' no <html>): o amarelo escuro do tema fica oliva em 52px,
// então o texto vai na cor de texto e a atenção num sublinhado fino, que é marca
// (flag-attention-fill, o âmbar).
const YOU_HIGHLIGHT = cx(
  'text-flag-attention',
  'in-data-[scheme=light]:text-[var(--color-text)]',
  'in-data-[scheme=light]:underline',
  'in-data-[scheme=light]:decoration-flag-attention-fill',
  'in-data-[scheme=light]:decoration-from-font',
  'in-data-[scheme=light]:underline-offset-auto',
)

// Hero da Home: carimbo de data/hora, "N em pista. / M espera você." e os KPIs de
// uso à direita. "Espera você" é a fila única (attention:list), o mesmo número
// da TitleBar: contar status 'waiting' deixava de fora a filha interrompida e
// contava fim de turno.
export function HomeHero({
  counts,
  onRefresh,
  snapshot = null,
  metricsLoading = false,
}: {
  counts: OverviewCounts
  onRefresh: () => void
  snapshot?: MetricsSnapshot | null
  metricsLoading?: boolean
}) {
  const inBox = attentionCount(useAttentionQueue())
  // Número primitivo: o hero só re-renderiza quando a contagem muda, não a cada tick.
  const onTrack = useAppStore((s) => groupLiveSessions(s.liveSessions).working.length)
  const copy = heroCopy(onTrack, inBox)

  return (
    <section className="flex flex-wrap items-end justify-between gap-g6">
      <div className="flex min-w-0 flex-col gap-g3">
        <div className="flex items-center gap-g2">
          <HeroStamp />
          <IconButton
            label="Recarregar"
            size="sm"
            icon={<Icon as={RefreshCw} size={12} />}
            onClick={onRefresh}
          />
        </div>
        <h1 className="text-hero text-[var(--color-text)] @max-lg/home:text-display">
          <span data-testid="home-on-track">{copy.onTrack}</span>
          <br />
          <span
            data-testid="home-in-box"
            data-highlight={copy.waitingHighlight || undefined}
            className="text-[var(--color-text-hero-dim)]"
          >
            {copy.waitingLead}
            <span
              data-testid="home-in-box-you"
              className={copy.waitingHighlight ? YOU_HIGHLIGHT : undefined}
            >
              você.
            </span>
          </span>
        </h1>
        <CountsLine counts={counts} />
      </div>
      <HeroKpis snapshot={snapshot} loading={metricsLoading} />
    </section>
  )
}

// Folha com o próprio relógio: o tick não re-renderiza o resto da Home.
function HeroStamp() {
  const now = useMinuteClock(15_000)
  return (
    <span
      data-testid="home-stamp"
      className="text-caption text-[var(--color-text-dim)]"
    >
      {heroStamp(new Date(now))}
    </span>
  )
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

// Contadores do agregado (antes eram os chips do hero).
function CountsLine({ counts }: { counts: OverviewCounts }) {
  return (
    <p className="flex flex-wrap items-center gap-x-g3 gap-y-g1 text-ui text-[var(--color-text-dim)]">
      <span>{plural(counts.activeObjectives, 'objetivo ativo', 'objetivos ativos')}</span>
      <span aria-hidden>·</span>
      <span>{plural(counts.pendingTasks, 'pendência', 'pendências')}</span>
      <span aria-hidden>·</span>
      <span>{plural(counts.dueToday, 'vence hoje', 'vencem hoje')}</span>
      {counts.overdue > 0 && (
        <>
          <span aria-hidden>·</span>
          <span data-testid="home-overdue" className="font-semibold text-flag-error">
            {plural(counts.overdue, 'atrasada', 'atrasadas')}
          </span>
        </>
      )}
    </p>
  )
}
