import { nestUnderMothers, type NestedItem } from '@/features/sessions/conversation-hierarchy'

// PURO: a ordem do Pista. Quem pede ação, as fixadas, as mães marcadas e o resto.
// Quem pede ação vem sempre na frente, até solta da mãe: assim só cai no "+N"
// quando há mais pedidos do que cabem na faixa.

interface OrderableSession {
  id: string
  ccSessionId?: string | null
  status: string
}

// "Sua vez". "Erro" entra aqui quando LiveSessionInfo.status ganhar esse estado
// (ver pista-status.ts): hoje o status da sessão viva não tem erro.
export function needsAction(s: { status: string }): boolean {
  return s.status === 'waiting'
}

export interface PistaOrderInput<T> {
  // Vivas no Pista, na ordem de chegada.
  sessions: readonly T[]
  // Fixadas no Pista, na ordem de fixação.
  pinnedIds: readonly string[]
  // Mães marcadas (ccSessionId, ou id no Codex), na ordem da marcação.
  motherPinKeys: readonly string[]
  motherOfChild: ReadonlyMap<string, string>
  // Mães cujas filhas sem aba pedem ação: o chip "↳ N em 2º plano" vai junto
  // com a mãe, então ela anda para a frente por elas.
  carriers?: ReadonlySet<string>
}

export interface PistaOrder<T> {
  attention: NestedItem<T>[]
  pinned: NestedItem<T>[]
  mothers: NestedItem<T>[]
  rest: NestedItem<T>[]
}

const PINNED = 0
const MOTHER = 1
const REST = 2

export function orderPista<T extends OrderableSession>({
  sessions,
  pinnedIds,
  motherPinKeys,
  motherOfChild,
  carriers,
}: PistaOrderInput<T>): PistaOrder<T> {
  const pinRank = new Map(pinnedIds.map((id, i) => [id, i]))
  const motherRank = new Map(motherPinKeys.map((key, i) => [key, i]))
  const motherRankOf = (s: T) => motherRank.get(s.ccSessionId ?? s.id)
  // Fixada vence mãe marcada: o pino é o pedido mais explícito.
  const tierOf = (s: T) =>
    pinRank.has(s.id) ? PINNED : motherRankOf(s) !== undefined ? MOTHER : REST
  const sorted = sessions
    .map((s, i) => ({ s, tier: tierOf(s), rank: pinRank.get(s.id) ?? motherRankOf(s) ?? i }))
    .sort((a, b) => a.tier - b.tier || a.rank - b.rank)
    .map(({ s }) => s)

  const asks = (s: T) => needsAction(s) || (carriers?.has(s.id) ?? false)
  // Fixada e mãe marcada são raiz da própria faixa; o resto segue a mãe, se ela
  // estiver entre as que não pedem ação.
  const calm = sorted.filter((s) => !asks(s))
  const anchored = new Set(calm.filter((s) => tierOf(s) !== REST).map((s) => s.id))
  const calmLinks = new Map([...motherOfChild].filter(([child]) => !anchored.has(child)))

  const byTier: Record<number, NestedItem<T>[]> = { [PINNED]: [], [MOTHER]: [], [REST]: [] }
  let tier = REST
  for (const entry of nestUnderMothers(calm, calmLinks)) {
    // A subárvore fica na faixa da raiz.
    if (entry.depth === 0) tier = tierOf(entry.item)
    byTier[tier].push(entry)
  }

  return {
    attention: nestUnderMothers(sorted.filter(asks), motherOfChild),
    pinned: byTier[PINNED],
    mothers: byTier[MOTHER],
    rest: byTier[REST],
  }
}
