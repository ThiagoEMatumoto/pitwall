import { useEffect, useMemo, useRef, useState } from 'react'
import { showToast } from '@/features/notifications/toast-store'
import { ipcErrorMessage } from '@/lib/ipc-error'
import { sessionsApi } from '@/lib/ipc'
import { hiddenCrewSessionIds, openPaneKeys } from '@/features/handoffs/crew'
import { pendingEndSessionIds, useAppStore, type ActivePane } from '@/store/appStore'
import { useSessionGraph, useSessionGraphStore } from '@/features/sessions/session-graph-store'
import { hierarchyHandoffMap } from '@/features/sessions/conversation-hierarchy'
import { useHandoffsStore } from '@/store/handoffsStore'
import { useLiveSessionsCore, type LiveSessionCore } from '@/store/live-session-selectors'
import type { Handoff, LiveSessionInfo } from '../../../shared/types/ipc'
import type { SessionGraphNode } from '../../../shared/types/session-graph'

// Sessões vivas "visíveis" pro usuário — fonte ÚNICA da regra, lida pela barra,
// pelos seletores (SessionSwitcher/CommandPalette) e pela Home. Filha de handoff
// só some enquanto está no dock; com pane aberta ela volta a contar como sessão
// normal (senão haveria aba ativa sem chip nem entrada no switcher).
export function visibleLiveSessions<T extends Pick<LiveSessionInfo, 'id' | 'ccSessionId'>>(
  allLiveSessions: readonly T[],
  panes: ActivePane[],
  handoffs: Handoff[],
  nodes: ReadonlyArray<Pick<SessionGraphNode, 'sessionId' | 'hierarchyHandoffId'>> = [],
): T[] {
  const hidden = hiddenCrewSessionIds(
    handoffs,
    allLiveSessions,
    openPaneKeys(panes),
    hierarchyHandoffMap(nodes),
  )
  return allLiveSessions.filter((s) => !hidden.has(s.id))
}

function useVisibleOf<T extends Pick<LiveSessionInfo, 'id' | 'ccSessionId'>>(
  allLiveSessions: readonly T[],
): T[] {
  const panes = useAppStore((s) => s.panes)
  const handoffs = useHandoffsStore((s) => s.handoffs)
  // Só lê: quem assina o grafo (strip, mapa) já o garante; buscar aqui faria cada
  // leitor da lista disparar a carga.
  const graph = useSessionGraphStore((s) => s.graph)
  return useMemo(
    () => visibleLiveSessions(allLiveSessions, panes, handoffs, graph.nodes),
    [allLiveSessions, panes, handoffs, graph],
  )
}

// Lista inteira (com lastText/lastActivityAt/tokens): para quem EXIBE esses campos
// (chips da barra, linhas do seletor, Home). Re-renderiza a cada tick de atividade.
export function useVisibleLiveSessions(): LiveSessionInfo[] {
  return useVisibleOf(useAppStore((s) => s.liveSessions))
}

// Só ids/status/títulos: quem conta ou filtra não re-renderiza a cada tick.
export function useVisibleLiveSessionsCore(): LiveSessionCore[] {
  return useVisibleOf(useLiveSessionsCore())
}

// Vivas que só aparecem na equipe (filhas no dock): a Home e o seletor contam as
// DELE, o mapa e o hero contam todas. Sem dizer a diferença, "11 trabalhando" no
// mapa e "9" no seletor pareciam dois números para o mesmo estado.
// Lista única por trás do "N na equipe", do toggle do seletor e do chip
// "N em 2º plano" da barra: um contador só, senão os três divergem.
export function crewOnlySessions<T extends Pick<LiveSessionInfo, 'id' | 'status'>>(
  all: readonly T[],
  visible: readonly Pick<LiveSessionInfo, 'id'>[],
): T[] {
  const shown = new Set(visible.map((s) => s.id))
  return all.filter((s) => s.status !== 'ended' && !shown.has(s.id))
}

export function crewOnlyCount(
  all: readonly Pick<LiveSessionInfo, 'id' | 'status'>[],
  visible: readonly Pick<LiveSessionInfo, 'id'>[],
): number {
  return crewOnlySessions(all, visible).length
}

// Regra única de contagem: o número é SEMPRE o total (com as filhas da Equipe),
// igual ao mapa e ao hero; "N na equipe" diz quantas delas estão só no dock. O
// "+2" ao lado de "9" lia como soma a fazer, e cada tela mostrava um número.
export function crewOnlyLabel(n: number): string | null {
  return n > 0 ? `${n} na equipe` : null
}

/**
 * A linha do seletor só repete o status quando ele difere do grupo em que está
 * (o 1º status do grupo é o dele): sob "Trabalhando", 11 linhas com "⚡ trabalhando"
 * eram ruído e tiravam peso de projeto, tempo e feature. Grupo sem status
 * (as encerradas/avulsas) mostra sempre.
 */
export function showRowStatus(
  status: LiveSessionInfo['status'],
  groupStatuses: readonly string[],
): boolean {
  return groupStatuses.length === 0 || status !== groupStatuses[0]
}

/** O total que as listas mostram: as visíveis + as que estão só na Equipe. */
export function countWithCrew(listed: number, crewOnly: number, crewListed: boolean): number {
  return crewListed ? listed : listed + crewOnly
}

// As filhas da Equipe entram no seletor com o toggle ligado OU durante uma busca:
// quem digita o nome de uma filha espera achá-la, não um "nada encontrado".
export function listsCrew(toggle: boolean, query: string): boolean {
  return toggle || query.trim().length > 0
}

// O seletor com o toggle "+N na equipe" ligado: as vivas visíveis mais as filhas
// que estão só no dock (marcadas por `crewIds`), na ordem do snapshot.
export function withCrewSessions<T extends Pick<LiveSessionInfo, 'id' | 'status'>>(
  all: readonly T[],
  visible: T[],
  includeCrew: boolean,
): { items: T[]; crewIds: ReadonlySet<string> } {
  const shown = new Set(visible.map((s) => s.id))
  const crew = crewOnlySessions(all, visible)
  const crewIds = new Set(crew.map((s) => s.id))
  if (!includeCrew || crew.length === 0) return { items: visible, crewIds: new Set() }
  return { items: all.filter((s) => shown.has(s.id) || crewIds.has(s.id)), crewIds }
}

export function useCrewOnlyCount(): number {
  const all = useLiveSessionsCore()
  const visible = useVisibleLiveSessionsCore()
  return crewOnlyCount(all, visible)
}

// Sessões que o mapa desenha: TODA sessão com PTY viva — com aba, sem aba
// (spawn por API/MCP) ou filha no dock. Duas fontes porque o snapshot do store
// só entra em refetch nas mutações do próprio renderer: uma sessão subida pelo
// main (MCP, cenário, outra janela) só aparece nele no próximo refetch, mas o
// grafo do main já a traz viva (status != ended = PTY viva). Encerrada não
// entra, nem a que está na janela de undo do Encerrar.
export function mapSessionIds(
  allLiveSessions: readonly Pick<LiveSessionInfo, 'id'>[],
  graphLive: Iterable<string> = [],
  pendingEnd: ReadonlySet<string> = new Set(),
): Set<string> {
  const ids = new Set([...allLiveSessions.map((s) => s.id), ...graphLive])
  for (const id of pendingEnd) ids.delete(id)
  return ids
}

// O cartão desenha pelo grafo, mas composer, terminal e status leem o snapshot:
// sem ele a sessão aparece como "sem PTY viva" e o Terminal não abre.
export function unknownLiveIds(
  allLiveSessions: readonly Pick<LiveSessionInfo, 'id'>[],
  graphLive: Iterable<string>,
): string[] {
  const known = new Set(allLiveSessions.map((s) => s.id))
  return [...new Set(graphLive)].filter((id) => !known.has(id)).sort()
}

export function useMapSessionIds(): ReadonlySet<string> {
  const allLiveSessions = useLiveSessionsCore()
  const graph = useSessionGraph()
  const graphLive = useMemo(
    () => graph.nodes.filter((n) => n.status !== 'ended').map((n) => n.sessionId),
    [graph],
  )
  // Refaz o snapshot uma vez por conjunto desconhecido (sem loop se o main
  // ainda não a listar).
  const fetchedFor = useRef('')
  useEffect(() => {
    const pending = pendingEndSessionIds()
    const missing = unknownLiveIds(allLiveSessions, graphLive).filter((id) => !pending.has(id))
    const key = missing.join(',')
    if (!key || key === fetchedFor.current) return
    fetchedFor.current = key
    void useAppStore.getState().refreshLiveSessions()
  }, [allLiveSessions, graphLive])
  return useMemo(
    () => mapSessionIds(allLiveSessions, graphLive, pendingEndSessionIds()),
    [allLiveSessions, graphLive],
  )
}

// Both overlays stay mounted while hidden. Release the history on close
// and discard stale responses if the user has since reopened the list.
export function useEndedSessions(enabled: boolean) {
  const [ended, setEnded] = useState<LiveSessionInfo[] | 'failed' | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setEnded(null)
    if (!enabled) return
    let cancelled = false
    void sessionsApi.listEndedGlobal().then(
      (list) => {
        if (!cancelled) setEnded(list)
      },
      () => {
        if (!cancelled) setEnded('failed')
      },
    )
    return () => {
      cancelled = true
    }
  }, [enabled, attempt])
  return {
    sessions: Array.isArray(ended) ? ended : null,
    failed: ended === 'failed',
    retry: () => setAttempt((n) => n + 1),
  }
}

export async function resumeEndedSession(item: LiveSessionInfo): Promise<void> {
  if (item.isResumable === false) return
  const store = useAppStore.getState()
  try {
    if (item.provider === 'codex') await store.resumeCodexFromHistory(item.id)
    else
      await store.resumeSession(
        item.repo,
        item.projectName,
        item.projectIcon,
        item.projectColor,
        item.ccSessionId,
      )
  } catch (error) {
    showToast({ title: 'Não foi possível retomar a sessão', body: ipcErrorMessage(error) })
  }
}

export { orderByFeature } from './order-by-feature'

// "Mães + quem precisa de mim": tira da lista as filhas (hierarchyMotherId do
// grafo, que vale para qualquer handoff histórico) que não precisam de você.
// `keepIds` nunca some (aba focada, fixadas): esconder o que está na tela confunde.
export function focusFilteredSessions<T extends { id: string }>(
  items: T[],
  nodes: ReadonlyArray<
    Pick<SessionGraphNode, 'sessionId' | 'hierarchyMotherId' | 'attentionReason'> & {
      isPinnedMother?: boolean
    }
  >,
  opts: { enabled: boolean; keepIds?: ReadonlySet<string> },
): { items: T[]; hiddenCount: number } {
  if (!opts.enabled) return { items, hiddenCount: 0 }
  const byId = new Map(nodes.map((n) => [n.sessionId, n]))
  const listed = new Set(items.map((s) => s.id))
  const out = items.filter((s) => {
    if (opts.keepIds?.has(s.id)) return true
    const n = byId.get(s.id)
    // "Essa é a mãe" vale mesmo para uma mãe que ainda é filha de outra.
    if (n?.isPinnedMother) return true
    // Mãe fora da lista (encerrada, ou filha sem aba): esconder a filha a deixaria
    // sem caminho nenhum pela barra — ela ocupa o lugar da mãe.
    if (!n?.hierarchyMotherId || !listed.has(n.hierarchyMotherId)) return true
    return n.attentionReason != null
  })
  return { items: out, hiddenCount: items.length - out.length }
}

// Alias da mãe por filha: o chip "↳ mãe" da barra e do seletor.
export function motherTitleBySession(
  nodes: ReadonlyArray<
    Pick<SessionGraphNode, 'sessionId' | 'title' | 'hierarchyMotherId' | 'hierarchyMotherTitle'>
  >,
): Map<string, string> {
  const titleOf = new Map(nodes.map((n) => [n.sessionId, n.title]))
  const out = new Map<string, string>()
  for (const n of nodes) {
    if (!n.hierarchyMotherId) continue
    const title = titleOf.get(n.hierarchyMotherId) ?? n.hierarchyMotherTitle
    if (title) out.set(n.sessionId, title)
  }
  return out
}
