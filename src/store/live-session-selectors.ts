import type { LiveSessionInfo } from '../../shared/types/ipc'
import { sameLiveSessionFields } from '../../shared/live-activity-merge'
import { useAppStore } from './appStore'

// O stream global reescreve estes campos a cada tick de uma sessão trabalhando.
// Quem assina a lista inteira só para ids, títulos ou status re-renderizava a
// cada tick de qualquer sessão; o "core" deixa esses assinantes quietos.
const VOLATILE_KEYS = ['lastActivityAt', 'lastText', 'tokens'] as const
type VolatileKey = (typeof VOLATILE_KEYS)[number]
const VOLATILE = new Set<string>(VOLATILE_KEYS)

// O tipo esconde os campos voláteis: o objeto devolvido pode ser de um snapshot
// anterior (mesmos campos core), então ler lastText dele daria valor velho.
export type LiveSessionCore = Omit<LiveSessionInfo, VolatileKey>

export function sameLiveSessionCore(a: LiveSessionInfo, b: LiveSessionInfo): boolean {
  return sameLiveSessionFields(a, b, VOLATILE)
}

function sameList<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean,
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !same(a[i], b[i])) return false
  }
  return true
}

// Memo de módulo (um store só): todos os assinantes recebem a MESMA referência e
// a comparação roda uma vez por mudança da lista, não uma vez por assinante.
let coreSource: readonly LiveSessionInfo[] | null = null
let coreValue: readonly LiveSessionCore[] = []

export function selectLiveSessionsCore(s: {
  liveSessions: LiveSessionInfo[]
}): readonly LiveSessionCore[] {
  const src = s.liveSessions
  if (src === coreSource) return coreValue
  if (coreSource === null || !sameList(coreSource, src, sameLiveSessionCore)) coreValue = src
  coreSource = src
  return coreValue
}

export function useLiveSessionsCore(): readonly LiveSessionCore[] {
  return useAppStore(selectLiveSessionsCore)
}

export function useLiveSessionCore(sessionId: string | null | undefined): LiveSessionCore | undefined {
  return useAppStore((s) =>
    sessionId ? selectLiveSessionsCore(s).find((l) => l.id === sessionId) : undefined,
  )
}

// O que os indicadores de cartão (indicatorFor) leem da sessão viva.
export type LiveActivity = Pick<LiveSessionInfo, 'attentionReason' | 'lastText'>

let activitySource: readonly LiveSessionInfo[] | null = null
let activityValue: ReadonlyMap<string, LiveActivity> = new Map()

// Map id → {attentionReason, lastText}, estável enquanto nenhum desses dois mudar:
// lastActivityAt e tokens andam a cada tick sem mudar indicador nenhum.
export function selectLiveActivityById(s: {
  liveSessions: LiveSessionInfo[]
}): ReadonlyMap<string, LiveActivity> {
  const src = s.liveSessions
  if (src === activitySource) return activityValue
  const changed =
    activitySource === null ||
    !sameList(
      activitySource,
      src,
      (a, b) =>
        a.id === b.id && a.attentionReason === b.attentionReason && a.lastText === b.lastText,
    )
  if (changed) {
    activityValue = new Map(
      src.map((l) => [l.id, { attentionReason: l.attentionReason, lastText: l.lastText }]),
    )
  }
  activitySource = src
  return activityValue
}

export function useLiveActivityById(): ReadonlyMap<string, LiveActivity> {
  return useAppStore(selectLiveActivityById)
}
