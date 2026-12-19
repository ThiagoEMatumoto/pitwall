import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'
import {
  openFeatureSwitcher,
  showFeatureOnMap,
  switcherInUse,
} from '@/features/session-canvas/FeatureSwitcher'
import { DelegateDialog, type DelegateTarget } from '@/features/session-canvas/DelegateDialog'
import { featureLaneId } from '@/features/session-canvas/graph-to-flow'
import { isTypingTarget } from '@/features/session-canvas/typing-target'
import { Button, Sheet } from '@/components/ui/primitives'
import { ensureSessionGraph, useSessionGraph } from '@/features/sessions/session-graph-store'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/appStore'
import { useLiveActivityById, useLiveSessionsCore } from '@/store/live-session-selectors'
import { useAttentionListStore } from '@/store/attentionStore'
import { countAttentionSubjects, humanQueue } from '../../../shared/attention/selectors'
import { useHandoffsStore } from '@/store/handoffsStore'
import type { RoomTimelineEvent } from '../../../shared/types/feature-room'
import { AllMothers } from './AllMothers'
import { AttentionQueue } from './AttentionQueue'
import { useFeatureRoomStore } from './feature-room-store'
import type { QueueSubject } from './QueueItem'
import { buildRoomView, type RoomQueueRow, type RoomSessionRow } from './room-model'
import { useNow } from './room-ui'
import { RoomHeader } from './RoomHeader'
import { RoomHealth } from './RoomHealth'
import { RoomMotherSplit } from './RoomMotherSplit'
import { RoomSessions } from './RoomSessions'
import { RoomTimeline } from './RoomTimeline'
import { SCROLL_FADE, useScrollFade } from './scroll-fade'
import { StartMotherCard, focusMotherComposer, usePendingMotherProgress } from './StartMotherCard'
import { useFeatureRoom } from './useFeatureRoom'
import { stripUnsafeDisplay } from '../../../shared/tui/permission-request'

// A Room: nível 'all' (Todas as mães, entrada pela IconRail) ou a sala da feature
// (tile, "Abrir sala" ou o seletor do Ctrl+`). Os passos de "Iniciar sessão-mãe"
// avançam aqui, nos dois níveis: a mãe pode nascer pelo diálogo global.
export function FeatureRoom() {
  const level = useFeatureRoomStore((s) => s.level)
  usePendingMotherProgress()
  return level === 'all' ? <AllMothers /> : <FeatureSala />
}

// A sala de uma feature: fila de "precisa de você" (recorte da projeção única),
// sessões por repo e a linha do tempo dos handoffs.
function FeatureSala() {
  const featureId = useFeatureRoomStore((s) => s.featureId)
  const timelineFilter = useFeatureRoomStore((s) => s.timelineFilter)
  const openId = useFeatureRoomStore((s) => s.openId)
  const { snapshot, failed, retry } = useFeatureRoom(featureId)
  const graph = useSessionGraph()
  const liveSessions = useLiveSessionsCore()
  const activity = useLiveActivityById()
  const handoffs = useHandoffsStore((s) => s.handoffs)
  const attention = useAttentionListStore((s) => s.items)
  const now = useNow()
  const selectedMotherId = useFeatureRoomStore((s) =>
    featureId ? (s.selectedMotherId[featureId] ?? null) : null,
  )
  const pendingMother = useFeatureRoomStore((s) =>
    s.pendingMother && s.pendingMother.featureId === featureId ? s.pendingMother : null,
  )
  const [startOpen, setStartOpen] = useState(false)
  const [sideTab, setSideTab] = useState<'children' | 'timeline'>('children')
  const [delegate, setDelegate] = useState<DelegateTarget | null>(null)
  const rootRef = useRef<HTMLElement>(null)
  const openHeadRef = useRef<HTMLDivElement>(null)
  const focusOpenHead = useRef(false)
  const queueFade = useScrollFade<HTMLDivElement>()

  useEffect(ensureSessionGraph, [])
  useEffect(() => {
    const store = useHandoffsStore.getState()
    store.startUpdatedWatch()
    if (store.handoffs.length === 0 && !store.loading) void store.load()
  }, [])
  // Chegou pelo Ctrl+` com o foco no xterm: J/K precisam de um dono na Room.
  useEffect(() => {
    const active = document.activeElement as HTMLElement | null
    if (active?.closest('.xterm')) active.blur()
    rootRef.current?.focus({ preventScroll: true })
  }, [featureId])

  const inUse = useMemo(() => switcherInUse(graph, liveSessions), [graph, liveSessions])
  const liveText = useMemo(
    () => [...activity].map(([id, a]) => ({ id, lastText: a.lastText })),
    [activity],
  )
  const view = useMemo(
    () =>
      featureId
        ? buildRoomView({
            featureId,
            graph,
            handoffs,
            live: liveText,
            attention,
            inUse,
            timeline: snapshot?.timeline ?? [],
            timelineFilter,
            selectedMotherId,
          })
        : null,
    [
      featureId,
      graph,
      handoffs,
      liveText,
      attention,
      inUse,
      snapshot,
      timelineFilter,
      selectedMotherId,
    ],
  )

  // A mãe do centro: a tab escolhida; a recém-criada vale antes de o grafo a
  // enxergar (está viva, mas ainda sem nó).
  const centerId = useMemo(() => {
    if (!view) return null
    if (view.mothers.some((m) => m.sessionId === selectedMotherId)) return selectedMotherId
    const fresh =
      selectedMotherId &&
      liveSessions.some((l) => l.id === selectedMotherId && l.status !== 'ended') &&
      !graph.nodes.some((n) => n.sessionId === selectedMotherId)
    return fresh ? selectedMotherId : (view.mother?.sessionId ?? null)
  }, [view, selectedMotherId, liveSessions, graph])

  const rows = useMemo(
    () => (view ? [...view.mothers, ...view.repos.flatMap((r) => r.rows)] : []),
    [view],
  )
  const byHandoff = useMemo(
    () => new Map(rows.flatMap((r) => (r.handoffId ? [[r.handoffId, r] as const] : []))),
    [rows],
  )
  const bySession = useMemo(
    () => new Map(rows.flatMap((r) => (r.sessionId ? [[r.sessionId, r] as const] : []))),
    [rows],
  )
  // O painel do menu (peekAttentionItem) lê o item vivo inteiro: assina só as
  // sessões da fila, não o tick de todas.
  const queueSessionIds = useMemo(
    () =>
      new Set((view?.queue ?? []).flatMap((r) => (r.head.sessionId ? [r.head.sessionId] : []))),
    [view],
  )
  const queueLive = useAppStore(
    useShallow((s) => s.liveSessions.filter((l) => queueSessionIds.has(l.id))),
  )
  const subjectOf = useCallback(
    (row: RoomQueueRow): QueueSubject => {
      const item = row.head
      const handoff = item.handoffId
        ? (handoffs.find((h) => h.id === item.handoffId) ?? null)
        : null
      const live = item.sessionId
        ? (queueLive.find((s) => s.id === item.sessionId) ?? null)
        : null
      const r =
        (item.handoffId && byHandoff.get(item.handoffId)) ||
        (item.sessionId && bySession.get(item.sessionId)) ||
        null
      return {
        who: r?.title ?? stripUnsafeDisplay(handoff?.task ?? live?.title ?? live?.name ?? 'Sessão'),
        repo: r?.repoLabel ?? handoff?.targetRepoLabel ?? '',
        handoff,
        live,
      }
    },
    [handoffs, queueLive, byHandoff, bySession],
  )
  const queue = view?.queue ?? []
  // Badge do "← Todas": o needYou (o mesmo humanQueue do nível 1) menos esta feature.
  const elsewhere = useMemo(() => {
    const here = new Set(queue.flatMap((r) => [r.head, ...r.also]))
    return countAttentionSubjects(humanQueue(attention).filter((i) => !here.has(i)))
  }, [queue, attention])
  const openKey = queue.some((r) => r.subjectKey === openId)
    ? openId
    : (queue[0]?.subjectKey ?? null)

  useEffect(() => {
    if (!focusOpenHead.current) return
    focusOpenHead.current = false
    openHeadRef.current?.focus()
  }, [openKey])

  const step = useCallback(
    (dir: 1 | -1) => {
      if (queue.length === 0) return
      const i = Math.max(
        0,
        queue.findIndex((r) => r.subjectKey === openKey),
      )
      const next = Math.min(queue.length - 1, Math.max(0, i + dir))
      focusOpenHead.current = true
      useFeatureRoomStore.getState().setOpen(queue[next].subjectKey)
      if (queue[next].subjectKey === openKey) openHeadRef.current?.focus()
    },
    [queue, openKey],
  )

  if (!featureId || snapshot === null) {
    return (
      <main
        data-testid="feature-room"
        className="flex flex-1 flex-col items-center justify-center gap-g3 text-ui text-[var(--color-text-dim)]"
      >
        <p className="m-0">Esta feature não existe mais ou foi arquivada.</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={openFeatureSwitcher}
          aria-haspopup="dialog"
          data-testid="room-gone-switch"
        >
          Trocar de feature
        </Button>
      </main>
    )
  }
  if (failed) {
    return (
      <main
        data-testid="feature-room"
        role="alert"
        className="flex flex-1 flex-col items-center justify-center gap-g3 text-ui text-[var(--color-text-dim)]"
      >
        <p className="m-0">Não foi possível carregar a Room.</p>
        <Button variant="secondary" size="sm" onClick={retry} data-testid="room-retry">
          Tentar de novo
        </Button>
      </main>
    )
  }
  if (!view || snapshot === undefined) {
    return (
      <main
        data-testid="feature-room"
        aria-busy
        className="flex flex-1 items-center justify-center text-ui text-[var(--color-text-dim)]"
      >
        Carregando a Room…
      </main>
    )
  }

  const lane = graph.lanes.find((l) => l.kind === 'feature' && l.featureId === featureId)
  const motherNode = centerId ? graph.nodes.find((n) => n.sessionId === centerId) : null

  const nameOf = (e: RoomTimelineEvent) =>
    (e.childSessionId && bySession.get(e.childSessionId)?.title) ||
    byHandoff.get(e.handoffId)?.title ||
    e.task
  const filterName = timelineFilter
    ? (bySession.get(timelineFilter)?.title ?? timelineFilter)
    : null

  const seeMap = () =>
    showFeatureOnMap({
      key: featureId,
      featureId,
      laneFlowId: featureLaneId(featureId),
      projectIds:
        lane?.kind === 'feature'
          ? [
              ...new Set(
                [lane.projectId, ...lane.repos.map((r) => r.projectId)].filter(
                  (p): p is string => !!p,
                ),
              ),
            ]
          : [],
    })
  const centerTab = view.mothers.find((m) => m.sessionId === centerId) ?? null
  const newChild = () => {
    if (!centerTab) return
    setDelegate({
      motherSessionId: centerTab.sessionId,
      motherTitle: centerTab.title,
      targetRepoId: motherNode?.repoId ?? null,
      targetRepoLabel: motherNode?.repoLabel ?? null,
      pickRepo: true,
    })
  }
  const peek = (row: RoomSessionRow, mode: 'chat' | 'terminal') => {
    const dock = useCrewDockStore.getState()
    if (row.depth > 0 && row.handoffId) dock.openPeek(row.handoffId, mode)
    else if (row.sessionId) dock.openSessionPeek(row.sessionId, mode)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    // Eventos de portais (DelegateDialog, menus) borbulham pela árvore React mas não são da Room.
    if (!(e.target instanceof Node) || !rootRef.current?.contains(e.target)) return
    // Esc: o diálogo é portal (não chega aqui); depois o peek, depois Todas as mães.
    // Num campo (resposta da fila, xterm) só devolve o foco à sala. O composer da
    // mãe não chega aqui: vazio, ele manda o Esc para a TUI (interromper); com
    // texto, o onKeyDownCapture abaixo tira o foco e protege o rascunho.
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault()
      if (isTypingTarget(e.target)) {
        rootRef.current.focus({ preventScroll: true })
        return
      }
      const dock = useCrewDockStore.getState()
      if (dock.peekTarget) dock.closePeek()
      else useFeatureRoomStore.getState().openAllMothers()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target) || e.defaultPrevented) return
    if (e.key === '/' && centerId) {
      if (focusMotherComposer()) e.preventDefault()
      return
    }
    // 1-9: a opção do card de permissão da mãe, pelo mesmo clique (guardado)
    // do ChatView. Sem card na tela, a tecla não faz nada.
    if (/^[1-9]$/.test(e.key) && centerId) {
      const option = rootRef.current.querySelector<HTMLButtonElement>(
        `[data-testid="room-mother"][aria-current="true"] [data-permission-option="${e.key}"]`,
      )
      if (option) {
        e.preventDefault()
        option.click()
      }
      return
    }
    const k = e.key.toLowerCase()
    if (k !== 'j' && k !== 'k') return
    e.preventDefault()
    step(k === 'j' ? 1 : -1)
  }

  const onKeyDownCapture = (e: KeyboardEvent) => {
    const t = e.target
    if (
      e.key !== 'Escape' ||
      !(t instanceof HTMLTextAreaElement) ||
      t.classList.contains('xterm-helper-textarea') ||
      !t.closest('[data-testid="room-mother"]') ||
      t.value.trim() === ''
    )
      return
    e.preventDefault()
    e.stopPropagation()
    rootRef.current?.focus({ preventScroll: true })
  }

  const showCard = !!pendingMother || !centerId
  const startMother = () => {
    if (centerId) setStartOpen(true)
    else
      rootRef.current
        ?.querySelector<HTMLTextAreaElement>('[data-testid="start-mother-purpose"]')
        ?.focus()
  }

  return (
    <main
      ref={rootRef}
      tabIndex={-1}
      data-testid="feature-room"
      data-state={view.state}
      aria-label={`Room da feature ${snapshot.feature.title}`}
      onKeyDown={onKeyDown}
      onKeyDownCapture={onKeyDownCapture}
      className="@container flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-bg)] text-ui text-[var(--color-text)] outline-none"
    >
      <RoomHeader
        backBadge={elsewhere}
        onBack={() => useFeatureRoomStore.getState().openAllMothers()}
        title={snapshot.feature.title}
        chain={snapshot.objectiveChain}
        needsYou={view.needsYou}
        canDelegate={!!centerTab}
        onSeeMap={seeMap}
        onFeatures={openFeatureSwitcher}
        onNewChild={newChild}
        onStartMother={startMother}
      />
      <RoomHealth snapshot={snapshot} />
      {/* No estreito vira pilha no fluxo normal: cada seção tem a altura do próprio
          conteúdo e o contêiner rola inteiro (linhas implícitas de grid repartiam a
          altura e a lateral vazava por cima da mãe). */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px] @max-[60rem]:flex @max-[60rem]:flex-col @max-[60rem]:gap-g6 @max-[60rem]:overflow-auto">
        <div className="relative flex min-h-0 flex-col border-r border-[var(--color-border)] @max-[60rem]:min-h-[520px] @max-[60rem]:shrink-0 @max-[60rem]:border-r-0">
          {centerId && (
            <RoomMotherSplit
              mothers={view.mothers}
              activeId={centerId}
              onActivate={(id) => useFeatureRoomStore.getState().selectMother(featureId, id)}
              onPeek={(id) => useCrewDockStore.getState().openSessionPeek(id, 'chat')}
            />
          )}
          {showCard && (
            <div
              className={`flex justify-center overflow-auto p-g5 ${
                centerId
                  ? 'absolute inset-0 z-10 items-center bg-[var(--color-bg)]/90'
                  : 'flex-1 items-center'
              }`}
            >
              <StartMotherCard featureId={featureId} featureTitle={snapshot.feature.title} />
            </div>
          )}
        </div>
        {/* No estreito a fila vem primeiro: ela é o que pede você. */}
        <aside
          className="flex min-h-0 flex-col @max-[60rem]:order-first @max-[60rem]:shrink-0 @max-[60rem]:border-b @max-[60rem]:border-[var(--color-border)]"
          aria-label="Fila e filhas"
        >
          {/* No estreito o contêiner inteiro rola: o cartão "Sua vez" nunca corta. No
              largo a fila rola sozinha e, com mais abaixo, o fim dela esmaece. */}
          <div
            ref={queueFade.ref}
            onScroll={queueFade.onScroll}
            data-testid="room-queue"
            className={`max-h-[70%] shrink-0 overflow-auto border-b border-hairline @max-[60rem]:max-h-none @max-[60rem]:overflow-visible ${
              queueFade.more ? SCROLL_FADE : ''
            }`}
          >
            <AttentionQueue
              queue={queue}
              state={view.state}
              openKey={openKey}
              subjectOf={subjectOf}
              now={now}
              onOpen={(key) => useFeatureRoomStore.getState().setOpen(key)}
              onStep={step}
              openHeadRef={openHeadRef}
            />
          </div>
          <div
            role="tablist"
            aria-label="Lateral da Room"
            className="flex gap-g1 bg-[var(--color-bg)] px-g4 pt-g2"
          >
            {(
              [
                ['children', 'Filhas'],
                ['timeline', 'Linha do tempo'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={sideTab === id}
                data-testid={`room-side-${id}`}
                onClick={() => setSideTab(id)}
                className={`focus-ring rounded-control px-g2 py-g1 text-label transition-colors duration-(--duration-fast) ${
                  sideTab === id
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text)]'
                    : 'text-[var(--color-text-dim)] hover:bg-fill-hover hover:text-text active:bg-fill-active'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div
            data-testid="room-children"
            className="flex min-h-0 flex-1 flex-col overflow-auto @max-[60rem]:flex-none @max-[60rem]:overflow-visible"
          >
            {sideTab === 'children' ? (
              <RoomSessions
                hasMother={!!centerId}
                repos={view.repos}
                progress={view.progress}
                filter={timelineFilter}
                onFilter={(id) => useFeatureRoomStore.getState().setFilter(id)}
                onPeek={(row) => peek(row, 'chat')}
                onSeeMap={seeMap}
              />
            ) : (
              <RoomTimeline
                events={view.timeline}
                filterName={filterName}
                hasSessions={rows.length > 0}
                nameOf={nameOf}
                now={now}
                onClearFilter={() => useFeatureRoomStore.getState().setFilter(null)}
              />
            )}
          </div>
        </aside>
      </div>
      <Sheet
        open={startOpen}
        onClose={() => setStartOpen(false)}
        title="Nova sessão-mãe"
        size="md"
      >
        <StartMotherCard
          featureId={featureId}
          featureTitle={snapshot.feature.title}
          heading={false}
          onStarted={() => setStartOpen(false)}
        />
      </Sheet>
      <DelegateDialog target={delegate} onClose={() => setDelegate(null)} />
    </main>
  )
}
