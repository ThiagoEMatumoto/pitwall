import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Crown, MonitorCheck, Users } from 'lucide-react'
import { motherBadgeText } from '@/features/session-canvas/mother-badge'
import { Icon } from '@/components/ui/Icon'
import { Checkbox } from '@/components/ui/Checkbox'
import { ShortcutHints } from '@/components/ui/ShortcutHints'
import { OVERLAY_HINTS, type ShortcutHint } from '@/components/ui/shortcut-hints'
import { openPaneKeys } from '@/features/handoffs/crew'
import { renderProjectIcon } from '@/components/ui/projectIcon'
import {
  emptyHistoryFilter,
  HistoryFilters,
  HistoryIdentity,
  matchesHistoryFilter,
} from '@/features/sessions/HistoryFilters'
import { SessionFeatureChip } from '@/features/sessions/SessionFeatureChip'
import { useSessionGraph } from '@/features/sessions/session-graph-store'
import {
  groupStatusUnderMother,
  motherOfChildMap,
} from '@/features/sessions/conversation-hierarchy'
import { useMotherPinsStore } from '@/features/sessions/mother-pins-store'
import { MotherPinToggle } from '@/features/sessions/MotherPinToggle'
import { useFocusFilterStore } from '@/lib/focus-filter-store'
import { relativeTime } from '@/lib/time'
import { useAppStore } from '@/store/appStore'
import { matchesSession, sessionIdentityText } from './session-search'
import { liveSessionLabel } from './session-label'
import { statusView, type LiveStatus } from './status-view'
import {
  listsCrew,
  crewOnlyLabel,
  useCrewOnlyCount,
  resumeEndedSession,
  useEndedSessions,
  useVisibleLiveSessions,
  focusFilteredSessions,
  motherTitleBySession,
  orderByFeature,
  showRowStatus,
  withCrewSessions,
} from './useGlobalSessions'
import type { LiveSessionInfo } from '../../../shared/types/ipc'

const HISTORY_PAGE_SIZE = 50

const SWITCHER_HINTS: ShortcutHint[] = [
  ...OVERLAY_HINTS.slice(0, 2),
  { keys: ['☐'], label: 'multi-seleção pra grade' },
  ...OVERLAY_HINTS.slice(2),
]

interface Props {
  open: boolean
  onClose: () => void
}

interface GroupDef {
  id: string
  label: string
  statuses: LiveStatus[]
  accent: boolean
}

// Ordem de exibição: o acionável primeiro.
const GROUPS: GroupDef[] = [
  { id: 'waiting', label: 'Aguardando input', statuses: ['waiting'], accent: true },
  { id: 'working', label: 'Trabalhando', statuses: ['working', 'starting'], accent: false },
  { id: 'idle', label: 'Ociosas', statuses: ['idle'], accent: false },
]

// Sessões avulsas (repo null) ficam num grupo próprio, fora dos grupos por status.
const STANDALONE_GROUP: GroupDef = {
  id: 'standalone',
  label: 'Avulsas',
  statuses: [],
  accent: false,
}

export function SessionSwitcher({ open, onClose }: Props) {
  const panes = useAppStore((s) => s.panes)
  const focusOrOpenSession = useAppStore((s) => s.focusOrOpenSession)
  const openSessionsInGrid = useAppStore((s) => s.openSessionsInGrid)

  // Filhas de handoffs ativos ficam fora do seletor (hook compartilhado com o palette).
  const visibleSessions = useVisibleLiveSessions()
  const allLive = useAppStore((s) => s.liveSessions)
  const crewCount = useCrewOnlyCount()
  const crewLabel = crewOnlyLabel(crewCount)
  // "+N na equipe" é um toggle: ligado, as filhas do dock entram na lista,
  // marcadas — senão as sessões da mesma feature ficavam escondidas atrás dele.
  const [showCrew, setShowCrew] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // A filha herda a feature da mãe no grafo; o índice reverso do chip não a tem.
  const graph = useSessionGraph()
  // Mãe -> nº de filhas: a coroa do mapa, das abas e da modal também na linha.
  const motherOf = useMemo(
    () =>
      new Map(graph.nodes.filter((n) => n.isMother).map((n) => [n.sessionId, n.childCount ?? 0])),
    [graph],
  )
  const featureOf = useMemo(
    () => new Map(graph.nodes.map((n) => [n.sessionId, n.featureId ?? null])),
    [graph],
  )
  // Filha → mãe pela régua única (conversa): a filha vem logo abaixo da mãe, com "↳".
  const motherOfChild = useMemo(() => motherOfChildMap(graph.nodes), [graph])
  const pinnedMotherIds = useMemo(
    () => new Set(graph.nodes.filter((n) => n.isPinnedMother).map((n) => n.sessionId)),
    [graph],
  )
  const setMotherPinned = useMotherPinsStore((s) => s.setPinned)
  useEffect(() => {
    void useMotherPinsStore.getState().load()
  }, [])
  const motherTitles = useMemo(() => motherTitleBySession(graph.nodes), [graph])
  const focusOnly = useFocusFilterStore((s) => s.enabled)
  const setFocusOnly = useFocusFilterStore((s) => s.setEnabled)
  const loadFocusFilter = useFocusFilterStore((s) => s.load)
  useEffect(() => {
    void loadFocusFilter()
  }, [loadFocusFilter])
  const [query, setQuery] = useState('')
  const crewListed = listsCrew(showCrew, query)
  const { items: liveSessions, crewIds } = useMemo(
    () => withCrewSessions(allLive, visibleSessions, crewListed),
    [allLive, visibleSessions, crewListed],
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [tab, setTab] = useState<'active' | 'ended'>('active')
  const [historyFilter, setHistoryFilter] = useState(emptyHistoryFilter)
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE_SIZE)
  const history = useEndedSessions(open && tab === 'ended')
  // Tick pra reavaliar os tempos relativos sem novos broadcasts.
  const [, setNow] = useState(() => Date.now())
  // Índice ativo da navegação por teclado (↑↓ + Enter), sobre a lista achatada
  // na ordem visual (mesmo padrão do CommandPalette).
  const [activeIdx, setActiveIdx] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) {
      setTab('active')
      return
    }
    setQuery('')
    setSelected(new Set())
    setHistoryFilter(emptyHistoryFilter)
    setActiveIdx(0)
    setShowCrew(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    const id = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(id)
  }, [open])

  // Chaves (ccSessionId da lista viva) das sessões exibidas no split ("na tela").
  const onScreen = useMemo(() => openPaneKeys(panes), [panes])

  // "Mães + quem precisa de mim" vale sem busca: quem digita o nome de uma filha
  // espera achá-la (mesma regra do toggle da equipe).
  const { items: filtered, hiddenCount: hiddenChildren } = useMemo(
    () =>
      focusFilteredSessions(
        liveSessions.filter((s) => matchesSession(query, s)),
        graph.nodes,
        { enabled: focusOnly && query.trim().length === 0 },
      ),
    [liveSessions, query, graph, focusOnly],
  )

  const grouped = useMemo(() => {
    const withRepo = filtered.filter((s) => s.repo !== null)
    const standalone = filtered.filter((s) => s.repo === null)
    // A filha entra no grupo de status da mãe (se ela está na lista): só assim fica
    // logo abaixo dela, em vez de cair noutro grupo.
    const statusOf = groupStatusUnderMother(withRepo, motherOfChild)
    return [
      ...GROUPS.map((g) => ({
        def: g,
        ...orderByFeature(
          withRepo.filter((s) => g.statuses.includes(statusOf.get(s.id) ?? s.status)),
          featureOf,
          motherOfChild,
        ),
      })),
      { def: STANDALONE_GROUP, items: standalone, childOf: new Map<string, string>() },
    ].filter((g) => g.items.length > 0)
  }, [filtered, featureOf, motherOfChild])

  const selectedItems = useMemo(
    () => liveSessions.filter((s) => selected.has(s.ccSessionId)),
    [liveSessions, selected],
  )

  function toggleSelected(ccSessionId: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(ccSessionId)) next.delete(ccSessionId)
      else next.add(ccSessionId)
      return next
    })
  }

  const filteredEnded = useMemo(() => {
    const q = query.trim()
    return (history.sessions ?? []).filter(
      (s) => matchesHistoryFilter(s, historyFilter) && matchesSession(q, s),
    )
  }, [history.sessions, historyFilter, query])
  const visibleEnded = useMemo(
    () => filteredEnded.slice(0, historyLimit),
    [filteredEnded, historyLimit],
  )
  const hasMore = visibleEnded.length < filteredEnded.length

  // Lista achatada na ordem visual da aba corrente — alvo da navegação ↑↓.
  const flatItems = useMemo(
    () => (tab === 'ended' ? visibleEnded : grouped.flatMap((g) => g.items)),
    [tab, visibleEnded, grouped],
  )
  const idxByCc = useMemo(() => new Map(flatItems.map((it, i) => [it.ccSessionId, i])), [flatItems])

  useEffect(() => {
    setActiveIdx(0)
    setHistoryLimit(HISTORY_PAGE_SIZE)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [query, tab, historyFilter])

  // Lista encolheu (broadcast ao vivo): mantém o índice dentro dos limites.
  useEffect(() => {
    setActiveIdx((i) => Math.min(i, Math.max(0, flatItems.length - 1)))
  }, [flatItems.length])

  // Mantém o item ativo visível ao navegar por teclado.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  function openOne(item: LiveSessionInfo) {
    void focusOrOpenSession(item)
    onClose()
  }

  function openEnded(item: LiveSessionInfo) {
    if (item.isResumable === false) return
    void resumeEndedSession(item)
    onClose()
  }

  function showMore() {
    setHistoryLimit((limit) => limit + HISTORY_PAGE_SIZE)
    setActiveIdx(visibleEnded.length)
    inputRef.current?.focus()
  }

  function openGrid() {
    if (selectedItems.length === 0) return
    void openSessionsInGrid(selectedItems)
    onClose()
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (tab === 'ended' && hasMore && activeIdx === visibleEnded.length - 1) showMore()
      else setActiveIdx((i) => Math.min(i + 1, Math.max(0, flatItems.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = flatItems[activeIdx] ?? flatItems[0]
      if (tab === 'ended') {
        if (item) openEnded(item)
      } else if (selectedItems.length > 0) openGrid()
      else if (item) openOne(item)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.altKey && e.key.toLowerCase() === 'm' && tab === 'active') {
      // Alt+M: "Marcar como mãe" / "Desmarcar" na linha ativa.
      e.preventDefault()
      const item = flatItems[activeIdx]
      if (item) void setMotherPinned(item.id, !pinnedMotherIds.has(item.id))
    }
  }

  if (!open) return null

  return (
    <div
      data-modal-overlay
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/60 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[70vh] w-[40rem] max-w-[90vw] flex-col overflow-hidden rounded-control border border-[var(--color-border)] bg-[var(--color-surface)] shadow-elevation-3">
        <div className="border-b border-[var(--color-border)] px-g3">
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Buscar sessões por título ou projeto…"
            className="w-full bg-transparent py-g3 text-label text-[var(--color-text)] outline-none placeholder:text-[var(--color-text-dim)]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-g1 border-b border-border px-g3 py-g2">
          {(
            [
              { id: 'active', label: 'Ativas' },
              { id: 'ended', label: 'Encerradas' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => {
                setTab(t.id)
                inputRef.current?.focus()
              }}
              className={`rounded-control px-g2 py-g1 text-caption transition ${
                tab === t.id
                  ? 'bg-[var(--color-surface-2)] text-[var(--color-text)]'
                  : 'text-[var(--color-text-dim)] hover:bg-[var(--color-surface-2)]/60 hover:text-[var(--color-text)]'
              }`}
            >
              {t.label}
            </button>
          ))}
          {tab === 'ended' && (
            <div className="ml-auto min-w-0">
              <HistoryFilters value={historyFilter} onChange={setHistoryFilter} />
            </div>
          )}
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-g2 py-g2">
          {tab === 'ended' ? (
            <>
              {history.failed ? (
                <div role="alert" className="px-g4 py-g8 text-center text-caption text-text-dim">
                  Falha ao carregar sessões encerradas.{' '}
                  <button type="button" className="text-accent" onClick={history.retry}>
                    Tentar novamente
                  </button>
                </div>
              ) : history.sessions === null ? (
                <div role="status" className="px-g4 py-g8 text-center text-caption text-text-dim">
                  Carregando…
                </div>
              ) : filteredEnded.length === 0 ? (
                <div className="px-g4 py-g8 text-center text-caption text-text-dim">
                  {history.sessions.length === 0
                    ? 'Nenhuma sessão encerrada.'
                    : 'Nenhum resultado.'}
                </div>
              ) : (
                <ul className="flex flex-col gap-px">
                  {visibleEnded.map((item, index) => (
                    <SessionRow
                      key={item.id}
                      item={item}
                      accent={false}
                      selected={false}
                      selectable={false}
                      showStatus={false}
                      onScreen={false}
                      dataIdx={index}
                      keyboardActive={index === activeIdx}
                      onToggle={() => {}}
                      onOpen={() => openEnded(item)}
                    />
                  ))}
                </ul>
              )}
              {hasMore && (
                <button
                  type="button"
                  className="w-full rounded-control py-g2 text-label text-accent hover:bg-surface-2"
                  onClick={showMore}
                >
                  Mostrar mais
                </button>
              )}
            </>
          ) : (
            <>
              {grouped.length === 0 && (
                <div className="px-g4 py-g8 text-center text-caption text-[var(--color-text-dim)]">
                  {liveSessions.length === 0 ? 'Nenhuma sessão viva.' : 'Nenhum resultado.'}
                </div>
              )}

              <div className="mb-g2 flex justify-end px-g2">
                <button
                  type="button"
                  data-testid="switcher-focus-toggle"
                  aria-pressed={focusOnly}
                  onClick={() => {
                    void setFocusOnly(!focusOnly)
                    inputRef.current?.focus()
                  }}
                  title="Mostrar só mães + filhas que precisam de você"
                  className={`flex items-center gap-g1 rounded-full border px-g1 py-px text-caption transition ${
                    focusOnly
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                      : 'border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-text)]'
                  }`}
                >
                  <Icon as={focusOnly ? Check : Crown} size={10} />
                  Mães + quem precisa de mim
                  {focusOnly && hiddenChildren > 0 && (
                    <span data-testid="switcher-focus-hidden">
                      · {hiddenChildren} filhas ocultas
                    </span>
                  )}
                </button>
              </div>

              {grouped.map(({ def, items, childOf }) => (
                <div key={def.id} className="mb-g4">
                  <div className="mb-g1 flex items-center gap-g2 px-g2">
                    <span
                      className={`text-caption font-medium uppercase tracking-wide ${
                        def.accent ? 'text-[var(--color-warning)]' : 'text-[var(--color-text-dim)]'
                      }`}
                    >
                      {def.label}
                    </span>
                    <span
                      data-testid={`switcher-count-${def.id}`}
                      className="text-caption text-[var(--color-text-dim)] opacity-70 numeric-tabular"
                    >
                      {/* As linhas que estão no grupo: o chip ao lado diz quantas filhas ficam fora. */}
                      {items.length}
                    </span>
                    {def.id === 'working' && crewLabel && (
                      <button
                        type="button"
                        data-testid="switcher-crew-count"
                        aria-pressed={showCrew}
                        onClick={() => {
                          setShowCrew((v) => !v)
                          // O foco volta à busca: é nela que ↑↓, Enter e Esc funcionam.
                          inputRef.current?.focus()
                        }}
                        // Rótulo fixo (é a contagem); o estado do toggle é o preenchimento e o
                        // check. Trocar o texto ("Equipe na lista") o fazia ora contador, ora botão.
                        title="Mostrar/ocultar sessões da equipe na lista"
                        className={`flex items-center gap-g1 rounded-full border px-g1 py-px text-caption transition ${
                          showCrew
                            ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                            : 'border-[var(--color-border)] text-[var(--color-text-dim)] hover:text-[var(--color-text)]'
                        }`}
                      >
                        <Icon as={showCrew ? Check : Users} size={10} />
                        {crewLabel}
                      </button>
                    )}
                  </div>
                  <ul className="flex flex-col gap-px">
                    {items.map((item) => (
                      <SessionRow
                        key={item.ccSessionId}
                        item={item}
                        accent={def.accent}
                        showStatus={showRowStatus(item.status, def.statuses)}
                        selected={selected.has(item.ccSessionId)}
                        onScreen={onScreen.has(item.ccSessionId)}
                        crew={crewIds.has(item.id)}
                        featureId={featureOf.get(item.id) ?? null}
                        motherOf={motherOf.get(item.id) ?? null}
                        pinnedMother={pinnedMotherIds.has(item.id)}
                        onTogglePinnedMother={() =>
                          void setMotherPinned(item.id, !pinnedMotherIds.has(item.id))
                        }
                        nested={childOf.has(item.id)}
                        motherTitle={motherTitles.get(item.id) ?? null}
                        dataIdx={idxByCc.get(item.ccSessionId) ?? -1}
                        keyboardActive={idxByCc.get(item.ccSessionId) === activeIdx}
                        onToggle={() => toggleSelected(item.ccSessionId)}
                        onOpen={() => openOne(item)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
        </div>

        {tab === 'active' && selectedItems.length > 0 ? (
          <div className="flex items-center justify-between gap-g3 border-t border-[var(--color-border)] bg-[var(--color-bg)] px-g3 py-g2">
            <span className="text-caption text-[var(--color-text-dim)] numeric-tabular">
              {selectedItems.length} selecionada{selectedItems.length === 1 ? '' : 's'}
            </span>
            <div className="flex items-center gap-g2">
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="rounded-control px-g2 py-g1 text-caption text-[var(--color-text-dim)] transition hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
              >
                Limpar
              </button>
              <button
                type="button"
                onClick={openGrid}
                className="rounded-control bg-[var(--color-accent)] px-g3 py-g1 text-caption font-medium text-black transition hover:opacity-90"
              >
                Abrir {selectedItems.length} em paralelo
              </button>
            </div>
          </div>
        ) : (
          <div className="border-t border-[var(--color-border)] px-g3 py-g2">
            <ShortcutHints hints={tab === 'active' ? SWITCHER_HINTS : OVERLAY_HINTS} />
          </div>
        )}
      </div>
    </div>
  )
}

interface RowProps {
  item: LiveSessionInfo
  accent: boolean
  // Status diferente do grupo (sob "Trabalhando", só quem está "iniciando").
  showStatus?: boolean
  selected: boolean
  // Encerradas não entram na multi-seleção de grade (o re-attach exige PTY viva).
  selectable?: boolean
  onScreen: boolean
  // Filha de handoff que só está na Equipe (entrou pelo toggle "+N na equipe").
  crew?: boolean
  featureId?: string | null
  // Mãe: quantas filhas ela lidera (null = não é mãe).
  motherOf?: number | null
  pinnedMother?: boolean
  onTogglePinnedMother?: () => void
  // Filha posta logo abaixo da mãe (ordem por feature): recuo + "↳".
  nested?: boolean
  // Alias da mãe quando é filha e a mãe não está logo acima (chip "↳ mãe").
  motherTitle?: string | null
  // Posição na lista achatada (âncora do scrollIntoView) + destaque do teclado.
  dataIdx: number
  keyboardActive: boolean
  onToggle: () => void
  onOpen: () => void
}

function SessionRow({
  item,
  accent,
  showStatus = true,
  selected,
  selectable = true,
  onScreen,
  crew = false,
  featureId = null,
  motherOf = null,
  pinnedMother = false,
  onTogglePinnedMother,
  nested = false,
  motherTitle = null,
  dataIdx,
  keyboardActive,
  onToggle,
  onOpen,
}: RowProps) {
  const view = statusView(item.status)
  const name = liveSessionLabel(item)
  const unavailable = item.status === 'ended' && item.isResumable === false
  const preview = item.lastText?.replace(/\s+/g, ' ').trim()

  return (
    <li
      data-idx={dataIdx}
      className={`group flex items-center gap-g3 rounded-control border-l-2 px-g2 py-g2 transition ${
        accent
          ? 'bg-[var(--color-warning)]/5 hover:bg-[var(--color-warning)]/10'
          : 'border-transparent hover:bg-[var(--color-surface-2)]/60'
      } ${keyboardActive ? 'ring-1 ring-inset ring-[var(--color-accent)]' : ''}`}
      style={{
        ...(accent ? { borderLeftColor: 'var(--color-warning)' } : {}),
        ...(nested ? { marginLeft: 20 } : {}),
      }}
      data-nested={nested || undefined}
    >
      {selectable && (
        <Checkbox
          checked={selected}
          onChange={onToggle}
          onClick={(e) => e.stopPropagation()}
          title="Selecionar para abrir em paralelo"
        />
      )}

      <button
        type="button"
        onClick={onOpen}
        disabled={unavailable}
        className="flex min-w-0 flex-1 flex-col gap-g0h text-left disabled:cursor-not-allowed"
      >
        <div className="flex min-w-0 items-center gap-g2">
          {nested && (
            <span
              data-testid="switcher-row-nested"
              aria-hidden
              className="shrink-0 text-label text-[var(--color-text-dim)]"
              title="Filha da sessão acima"
            >
              ↳
            </span>
          )}
          <span className="truncate text-label text-[var(--color-text)]">{name}</span>
          {unavailable && (
            <span className="ml-auto shrink-0 text-caption text-text-dim">Indisponível</span>
          )}
          {motherTitle && !nested && (
            <span
              data-testid="switcher-row-mother-of-child"
              className="max-w-g32 shrink-0 truncate rounded-control bg-[var(--color-surface-2)] px-g1 py-g0h text-caption text-[var(--color-text-dim)]"
              title={`Filha de ${motherTitle}`}
            >
              ↳ {motherTitle}
            </span>
          )}
          {motherOf !== null && (
            <span
              data-testid="switcher-row-mother"
              className="flex shrink-0 items-center gap-g0h rounded-full bg-[var(--color-accent)] px-g1 py-px text-caption font-semibold uppercase tracking-wide text-[var(--color-bg)]"
              title={`Mãe: lidera ${motherOf} ${motherOf === 1 ? 'filha' : 'filhas'} de handoff`}
            >
              <Icon as={Crown} size={10} />
              {motherBadgeText(motherOf)}
            </span>
          )}
          {crew && (
            <span
              data-testid="switcher-row-crew"
              className="flex shrink-0 items-center gap-g0h rounded-control bg-[var(--color-surface-2)] px-g1 py-g0h text-caption text-[var(--color-text-dim)]"
              title="Filha de handoff: fica na Equipe (Ctrl+Shift+J)"
            >
              <Icon as={Users} size={10} />
              equipe
            </span>
          )}
          {onScreen && (
            <span
              className="flex shrink-0 items-center gap-g0h rounded-control bg-[var(--color-surface-2)] px-g1 py-g0h text-caption text-[var(--color-text-dim)]"
              title="Já exibida no split"
            >
              <Icon as={MonitorCheck} size={10} />
              na tela
            </span>
          )}
        </div>

        <div className="flex min-w-0 max-w-full items-center gap-g2 text-caption text-text-dim">
          {item.status === 'ended' ? (
            <HistoryIdentity item={item} />
          ) : (
            <span className="shrink-0">{sessionIdentityText(item)}</span>
          )}
          <span className="flex shrink-0 items-center gap-g1">
            {/* Projeto uma vez só: ícone na cor dele + nome (o ponto colorido
                ao lado do ícone repetia a mesma informação). */}
            <span className="shrink-0" style={{ color: item.projectColor ?? undefined }}>
              {renderProjectIcon(item.projectIcon)}
            </span>
            <span className="max-w-g32 truncate">
              {item.projectName || (item.repo?.label ?? 'Avulsa')}
            </span>
          </span>
          {showStatus && (
            <span
              data-testid="switcher-row-status"
              className={`flex shrink-0 items-center gap-g1 ${view.className}`}
            >
              <Icon as={view.icon} size={11} className={view.spin ? 'animate-spin' : undefined} />
              {view.label}
            </span>
          )}
          <span className="shrink-0 numeric-tabular">{relativeTime(item.lastActivityAt)}</span>
          {item.tokens && (
            <span className="shrink-0 numeric-tabular">{item.tokens.output} tok</span>
          )}
          <SessionFeatureChip sessionId={item.id} featureId={featureId} density="chip" />
        </div>

        {preview && (
          <div className="truncate text-caption text-[var(--color-text-dim)] opacity-80">
            {preview}
          </div>
        )}
      </button>
      {onTogglePinnedMother && (
        <MotherPinToggle
          pinned={pinnedMother}
          onToggle={onTogglePinnedMother}
          hint="Alt+M"
          className={
            pinnedMother ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          }
        />
      )}
    </li>
  )
}
