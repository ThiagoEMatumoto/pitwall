import { LivenessChip } from '@/features/features/LivenessChip'
import type { RoomSnapshot } from '../../../shared/types/feature-room'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'

// Texto do chip de wakes. Sem tentativa em 24h não há % a mostrar.
export function wakesText(w: RoomSnapshot['wakeHealth']): string {
  if (w.attempted === 0) return 'sem avisos à mãe em 24h'
  const pct = Math.round((100 * w.delivered) / w.attempted)
  const missing = w.missing > 0 ? ` · ${w.missing} sem tentativa` : ''
  return `avisos entregues em 24h · ${w.delivered}/${w.attempted} (${pct}%)${missing}`
}

// Faixa de saúde: liveness da frente, pulso atual e entregas de wake à mãe.
export function RoomHealth({ snapshot }: { snapshot: RoomSnapshot }) {
  const { loop, wakeHealth } = snapshot
  const pulse = loop.pulse ? stripUnsafeDisplay(loop.pulse.body) : null
  return (
    <div className="flex min-h-g8 items-center gap-g3 border-b border-hairline px-g4 py-g2 text-label text-text-dim">
      <LivenessChip liveness={loop.liveness} issues={loop.issues} />
      <span
        className="min-w-0 flex-1 truncate"
        data-testid="room-pulse"
        title={pulse ?? undefined}
      >
        {pulse != null ? (
          pulse
        ) : (
          <span className="italic">
            Sem pulso ainda. A mãe escreve o primeiro ao pegar a feature.
          </span>
        )}
      </span>
      <span
        data-testid="room-wakes"
        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-hairline px-g2 py-px text-caption numeric-tabular"
        title={`${wakeHealth.delivered} de ${wakeHealth.attempted} avisos à mãe entregues nas últimas 24h`}
      >
        {wakesText(wakeHealth)}
      </span>
    </div>
  )
}
