import { useMinuteClock } from '@/features/session-canvas/map-live'
import { useAppStore } from '@/store/appStore'
import { fmtElapsed } from './tower-model'

// Leituras dos campos voláteis de UMA sessão (lastText, lastActivityAt). Cada
// assinante devolve um primitivo, então só a célula daquela sessão re-renderiza
// quando o valor dela muda — o resto da Home fica fora do tick do stream global.

export function useSessionLastText(sessionId: string | null): string | null {
  return useAppStore((s) =>
    sessionId ? (s.liveSessions.find((l) => l.id === sessionId)?.lastText ?? null) : null,
  )
}

// Quantizado: sessão trabalhando reescreve lastActivityAt várias vezes por
// segundo, e a célula mostra minutos.
const ACTIVITY_BUCKET_MS = 15_000

export function useSessionActivityAt(sessionId: string | null): number | null {
  return useAppStore((s) => {
    const at = sessionId ? s.liveSessions.find((l) => l.id === sessionId)?.lastActivityAt : null
    return at == null ? null : Math.floor(at / ACTIVITY_BUCKET_MS) * ACTIVITY_BUCKET_MS
  })
}

// Folha com relógio próprio: só ela re-renderiza a cada passo.
export function ElapsedText({ since, className }: { since: number | null; className?: string }) {
  const now = useMinuteClock(15_000)
  return <span className={className}>{fmtElapsed(since, now)}</span>
}

// Tempo desde a última atividade da sessão.
export function ActivityElapsed({
  sessionId,
  className,
}: {
  sessionId: string | null
  className?: string
}) {
  return <ElapsedText since={useSessionActivityAt(sessionId)} className={className} />
}
