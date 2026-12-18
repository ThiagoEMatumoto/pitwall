import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { backgroundChildrenByMother } from '@/features/handoffs/crew'
import {
  motherOfChildMap,
  nestUnderMothers,
  pinnedMothersFirst,
  type NestedItem,
} from '@/features/sessions/conversation-hierarchy'
import { useMotherPinKeys } from '@/features/sessions/mother-pins-store'
import { useSessionGraph } from '@/features/sessions/session-graph-store'
import {
  crewOnlySessions,
  focusFilteredSessions,
  motherTitleBySession,
  useVisibleLiveSessionsCore,
} from '@/features/session-switcher/useGlobalSessions'
import { useFocusFilterStore } from '@/lib/focus-filter-store'
import { pendingEndSessionIds, useAppStore } from '@/store/appStore'
import { useLiveSessionsCore, type LiveSessionCore } from '@/store/live-session-selectors'
import type { LiveSessionInfo } from '../../../shared/types/ipc'
import { orderSessions } from './pins'
import { usePistaPinsStore } from './pins-store'

export interface PistaModel {
  // Mães marcadas (seção "Mães") e o resto, cada filha logo depois da mãe.
  pinned: NestedItem<LiveSessionCore>[]
  rest: NestedItem<LiveSessionCore>[]
  // Filhas vivas sem aba: agregadas no chip "↳ N em 2º plano" da mãe.
  backgroundByMother: ReadonlyMap<string, LiveSessionCore[]>
  orphans: LiveSessionCore[]
  // Filhas que o filtro "só mães + quem precisa de você" tirou do Pista.
  hiddenChildren: number
  empty: boolean
  motherTitles: ReadonlyMap<string, string>
  motherOfChild: ReadonlyMap<string, string>
  pinnedMotherKeys: ReadonlySet<string>
  pinnedIds: string[]
  // ccSessionId (ou sessions.id no Codex) → paneId das sessões com aba aberta.
  openByCc: ReadonlyMap<string, string>
  focusPaneId: string | null
}

// Sem assinar liveSessions inteiro: as listas "core" só mudam quando muda id,
// status ou título; lastText/lastActivityAt cada card assina o seu.
export function usePistaModel(): PistaModel {
  const allSessions = useLiveSessionsCore()
  // Filhas de handoff sem aba vivem no Crew Dock, não no Pista; abriu o terminal
  // de uma, ela ganha card como qualquer sessão (ver useVisibleLiveSessions).
  const visibleSessions = useVisibleLiveSessionsCore()
  const graph = useSessionGraph()
  const focusOnly = useFocusFilterStore((s) => s.enabled)
  const loadFocusFilter = useFocusFilterStore((s) => s.load)
  const pinnedIds = usePistaPinsStore((s) => s.pinnedIds)
  const pinsLoaded = usePistaPinsStore((s) => s.loaded)
  const loadPins = usePistaPinsStore((s) => s.load)
  const prunePins = usePistaPinsStore((s) => s.prune)
  const motherPinKeys = useMotherPinKeys()
  const focusPaneId = useAppStore((s) => s.focusPaneId)
  const focusedSessionId = useAppStore(
    (s) => s.panes.find((p) => p.paneId === s.focusPaneId)?.session.id,
  )
  const paneIds = useAppStore(useShallow((s) => s.panes.map((p) => p.paneId)))
  const paneKeys = useAppStore(
    useShallow((s) => s.panes.map((p) => p.session.ccSessionId ?? p.session.id)),
  )

  useEffect(() => {
    void loadPins()
  }, [loadPins])

  useEffect(() => {
    void loadFocusFilter()
  }, [loadFocusFilter])

  // Higiene: descarta pins de sessões que não existem mais. Poda contra TODAS
  // as vivas (não só as visíveis) pra não perder pin de filha de handoff
  // temporariamente oculta. Lista vazia = provável boot antes do 1º broadcast —
  // não podar. O store ainda aplica carência de 2 snapshots. Sessões na janela
  // de undo do Encerrar ficam fora: "Desfazer" as traz de volta, ainda fixadas.
  useEffect(() => {
    if (!pinsLoaded || allSessions.length === 0) return
    void prunePins(new Set(allSessions.map((s) => s.id)), pendingEndSessionIds())
  }, [pinsLoaded, allSessions, prunePins])

  // "Mães + quem precisa de mim": filha quieta sai do Pista. A aba focada e as
  // fixadas ficam sempre — sumir com o que está na tela confunde.
  const { items: focusedSessions, hiddenCount: hiddenChildren } = useMemo(
    () =>
      focusFilteredSessions(visibleSessions, graph.nodes, {
        enabled: focusOnly,
        keepIds: new Set([...pinnedIds, ...(focusedSessionId ? [focusedSessionId] : [])]),
      }),
    [visibleSessions, graph, focusOnly, pinnedIds, focusedSessionId],
  )
  const motherTitles = useMemo(() => motherTitleBySession(graph.nodes), [graph])
  const motherOfChild = useMemo(() => motherOfChildMap(graph.nodes), [graph])

  // Fixados primeiro (ordem de fixação); resto na ordem original. Sem
  // auto-reorder por status — o sinal de "aguardando" é a cor e o rótulo.
  const orderedSessions = useMemo(
    () =>
      orderSessions(
        focusedSessions.filter((s) => s.status !== 'ended'),
        pinnedIds,
      ),
    [focusedSessions, pinnedIds],
  )

  // Filha logo depois da mãe e as mães marcadas numa seção fixa no início, na
  // ordem em que foram marcadas.
  const layout = useMemo(() => {
    const rank = new Map(motherPinKeys.map((k, i) => [k, i]))
    const pinOrder = orderedSessions
      .filter((s) => rank.has(s.ccSessionId ?? s.id))
      .sort((a, b) => rank.get(a.ccSessionId ?? a.id)! - rank.get(b.ccSessionId ?? b.id)!)
      .map((s) => s.id)
    return pinnedMothersFirst(nestUnderMothers(orderedSessions, motherOfChild), pinOrder)
  }, [orderedSessions, motherOfChild, motherPinKeys])
  const pinnedMotherKeys = useMemo(() => new Set(motherPinKeys), [motherPinKeys])

  // Filha viva sem aba não tem card próprio: a mãe carrega um agregado que a
  // lista e abre. Conta só as sem aba; as com aba que o filtro de foco tira são
  // as do "+N" do botão da coroa.
  const background = useMemo(
    () =>
      // O agrupamento só lê `id`: a lista core serve, sem os campos voláteis.
      backgroundChildrenByMother(
        crewOnlySessions(allSessions, visibleSessions) as LiveSessionInfo[],
        motherOfChild,
        new Set(orderedSessions.map((s) => s.id)),
      ),
    [allSessions, visibleSessions, motherOfChild, orderedSessions],
  )

  const openByCc = useMemo(
    () => new Map(paneKeys.map((key, i) => [key, paneIds[i]])),
    [paneKeys, paneIds],
  )

  return {
    pinned: layout.pinned,
    rest: layout.rest,
    backgroundByMother: background.byMother,
    orphans: background.orphans,
    hiddenChildren,
    empty: visibleSessions.length === 0 && background.orphans.length === 0,
    motherTitles,
    motherOfChild,
    pinnedMotherKeys,
    pinnedIds,
    openByCc,
    focusPaneId,
  }
}

// O card guarda a versão core da sessão; abrir precisa do objeto completo do
// snapshot (é o que o store usa para recriar a aba).
export function openLiveSession(id: string): void {
  const { liveSessions, focusOrOpenSession } = useAppStore.getState()
  const live = liveSessions.find((s) => s.id === id)
  if (live) void focusOrOpenSession(live)
}
