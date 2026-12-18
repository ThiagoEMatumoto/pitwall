import { Fragment, useEffect, useMemo, useRef } from 'react'
import { ChevronDown, ChevronRight, Crown, Maximize2, Plus } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { endSessionAsked } from '@/features/handoffs/end-child'
import { useMotherPinsStore } from '@/features/sessions/mother-pins-store'
import { useWaitingCount } from '@/features/session-switcher/useWaitingCount'
import { useFocusFilterStore } from '@/lib/focus-filter-store'
import { formatCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { BackgroundChildrenChip } from './BackgroundChildrenChip'
import { PistaCard, PistaEntry, VISIBLE_CARD_MAIN_SELECTOR } from './PistaCard'
import { usePistaPinsStore } from './pins-store'
import { clickTogglePista, usePistaStore, type PistaContext } from './pista-store'
import { openLiveSession, usePistaModel } from './usePistaModel'
import { fadeMask, usePistaOverflow } from './usePistaOverflow'

interface Props {
  context: PistaContext
  onOpenSwitcher: () => void
  onNewSession: () => void
  // Painel ativo do dockview (o AppShell o espelha do onDidActivePanelChange).
  // O focusPaneId do store é só um pedido de foco, consumido e limpo logo depois.
  activePaneId?: string | null
}

// O Pista: dock de sessões vivas no rodapé (substitui o SessionStrip). Recolhido
// é uma linha de chips; expandido, cards com estado por extenso. Quem posiciona
// (flutuando sobre o conteúdo ou no fluxo) é o shell.
export function PistaDock({ context, onOpenSwitcher, onNewSession, activePaneId = null }: Props) {
  const expanded = usePistaStore((s) => s.expanded[context])
  const loadPista = usePistaStore((s) => s.load)
  const focusNonce = usePistaStore((s) => s.focusNonce)
  const model = usePistaModel()
  const togglePin = usePistaPinsStore((s) => s.togglePin)
  const focusOnly = useFocusFilterStore((s) => s.enabled)
  const setFocusOnly = useFocusFilterStore((s) => s.setEnabled)
  const setMotherPinned = useMotherPinsStore((s) => s.setPinned)
  const promoteToMother = useMotherPinsStore((s) => s.promote)
  const restartPending = useMotherPinsStore((s) => s.restartPending)
  const waitingCount = useWaitingCount()
  const overrides = useKeybindingsStore((s) => s.overrides)
  const toggleKeys = formatCombo(resolveCombo('pista.toggle', overrides))
  const newSessionKeys = formatCombo(resolveCombo('session.new', overrides))
  const rootRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    void loadPista()
  }, [loadPista])

  // Ctrl+J pediu foco: vai para o 1º card à vista (com a faixa rolada, os da
  // esquerda estão cortados e invisíveis). rAF porque os cards podem ter acabado
  // de trocar de densidade nesta mesma renderização. Sem card à vista (Pista
  // vazio), vai ao botão de alternar, para que o próximo Ctrl+J, já dentro do
  // dock, recolha.
  useEffect(() => {
    if (focusNonce === 0) return
    const frame = requestAnimationFrame(() =>
      (
        rootRef.current?.querySelector<HTMLElement>(VISIBLE_CARD_MAIN_SELECTOR) ?? toggleRef.current
      )?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [focusNonce])

  const entries = useMemo(() => [...model.pinned, ...model.rest], [model.pinned, model.rest])
  const layoutKey = useMemo(
    () => ({ entries, bg: model.backgroundByMother, orphans: model.orphans, expanded }),
    [entries, model.backgroundByMother, model.orphans, expanded],
  )
  const { scrollRef, clipped, waitingOffscreen, checkOverflow, scrollToWaiting } =
    usePistaOverflow(layoutKey)
  const cut = clipped.left + clipped.right
  const count = String(entries.length).padStart(2, '0')

  return (
    <div
      ref={rootRef}
      data-pista-dock={context}
      data-testid="pista-dock"
      data-expanded={expanded}
      className={`flex w-full min-w-0 items-center gap-g2 material-floating shadow-elevation-3 ${
        expanded ? 'rounded-sheet px-g2 py-g2' : 'rounded-panel py-g1 pl-g3 pr-g2'
      }`}
    >
      {expanded ? (
        <div className="flex shrink-0 flex-col justify-center gap-0.5 self-stretch border-r border-hairline pl-g2 pr-g3">
          <span className="font-display text-caption font-bold uppercase tracking-widest text-text-dim">
            Pista
          </span>
          <span data-testid="pista-count" className="font-mono text-title leading-none text-text">
            {count}
          </span>
        </div>
      ) : (
        <span className="mr-g1 shrink-0 whitespace-nowrap font-display text-caption font-bold uppercase tracking-widest text-text-dim">
          Pista ·{' '}
          <span
            data-testid="pista-count"
            className="font-mono text-label tracking-normal text-text"
          >
            {count}
          </span>
        </span>
      )}

      {model.empty ? (
        <span className="min-w-0 flex-1 px-g1 text-caption text-text-dim">
          Nenhuma sessão viva — clique num repo.
        </span>
      ) : (
        <div
          ref={scrollRef}
          onScroll={checkOverflow}
          data-testid="session-strip-scroll"
          className="flex min-w-0 flex-1 items-center gap-g2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          style={fadeMask(clipped)}
        >
          {model.pinned.length > 0 && (
            <span
              data-testid="strip-mothers-section"
              className="flex shrink-0 items-center gap-g1 pl-g1 text-caption font-medium text-text-dim"
              title="Mães marcadas — ficam sempre no início do Pista"
            >
              <Icon as={Crown} size={11} className="fill-current text-accent" />
              Mães
            </span>
          )}
          {entries.map((entry, index) => {
            const item = entry.item
            const paneId = model.openByCc.get(item.ccSessionId)
            const isOpen = paneId !== undefined
            const isPinnedMother = model.pinnedMotherKeys.has(item.ccSessionId ?? item.id)
            const backgroundChildren = model.backgroundByMother.get(item.id)
            const hidden = clipped.hidden.includes(index)
            const toggleMother = () => void setMotherPinned(item.id, !isPinnedMother)
            return (
              <Fragment key={item.ccSessionId}>
                <PistaEntry
                  depth={entry.depth}
                  dividerBefore={index === model.pinned.length && model.pinned.length > 0}
                  isChild={model.motherOfChild.has(item.id)}
                  isPinnedMother={isPinnedMother}
                  restartPending={restartPending.has(item.id)}
                  onToggleMother={toggleMother}
                  onPromote={() => void promoteToMother(item.id, 'when-idle')}
                >
                  <PistaCard
                    item={item}
                    compact={!expanded}
                    depth={entry.depth}
                    isOpen={isOpen}
                    isFocused={isOpen && paneId != null && paneId === activePaneId}
                    isPinned={model.pinnedIds.includes(item.id)}
                    isPinnedMother={isPinnedMother}
                    // Logo depois da mãe o "↳ mãe" é redundante: o recuo já diz.
                    motherTitle={entry.depth > 0 ? null : (model.motherTitles.get(item.id) ?? null)}
                    hidden={hidden}
                    onOpen={() => openLiveSession(item.id)}
                    onEnd={() => endSessionAsked(item.id)}
                    onTogglePin={() => void togglePin(item.id)}
                    onToggleMother={toggleMother}
                  />
                </PistaEntry>
                {backgroundChildren && (
                  <BackgroundChildrenChip
                    sessions={backgroundChildren}
                    hint="Filhas desta sessão rodando sem aba"
                    motherIndex={index}
                    motherHidden={hidden}
                    onOpen={(child) => openLiveSession(child.id)}
                  />
                )}
              </Fragment>
            )
          })}
          {model.orphans.length > 0 && (
            <BackgroundChildrenChip
              sessions={model.orphans}
              hint="Filhas rodando sem aba, com a mãe fora do Pista"
              onOpen={(child) => openLiveSession(child.id)}
            />
          )}
        </div>
      )}

      {waitingOffscreen && (
        <button
          type="button"
          onClick={scrollToWaiting}
          title="Sessão aguardando fora da vista — rolar até ela"
          aria-label="Sessão aguardando fora da vista — rolar até ela"
          className="relative flex h-g6 w-g5 shrink-0 items-center justify-center rounded-control text-text-dim transition hover:bg-fill-hover hover:text-text"
        >
          <Icon as={ChevronRight} size={13} />
          <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-flag-attention" />
        </button>
      )}

      {cut > 0 && (
        <button
          type="button"
          data-testid="session-strip-more"
          onClick={onOpenSwitcher}
          title="Sessões fora da vista — abrir o seletor"
          className="flex h-g6 shrink-0 items-center gap-0.5 rounded-control px-g2 text-caption text-text-dim transition hover:bg-fill-hover hover:text-text"
        >
          <Icon as={ChevronDown} size={12} />+{cut}
        </button>
      )}

      <button
        type="button"
        data-testid="session-strip-focus-toggle"
        aria-pressed={focusOnly}
        onClick={() => void setFocusOnly(!focusOnly)}
        title={
          focusOnly
            ? `Mostrando só mães + quem precisa de você${model.hiddenChildren ? ` (${model.hiddenChildren} filhas ocultas)` : ''} — clique para mostrar todas`
            : 'Mostrando todas as sessões — clique para ver só mães + quem precisa de você'
        }
        className={`flex h-g6 shrink-0 items-center gap-0.5 rounded-control px-g1 text-caption transition hover:bg-fill-hover ${
          focusOnly ? 'text-accent' : 'text-text-dim'
        }`}
      >
        <Icon as={Crown} size={12} />
        {focusOnly && model.hiddenChildren > 0 && <span>+{model.hiddenChildren}</span>}
      </button>

      <button
        type="button"
        data-testid="pista-open-switcher"
        onClick={onOpenSwitcher}
        title={
          waitingCount > 0
            ? `Abrir seletor de sessões · ${waitingCount} aguardando você`
            : 'Abrir seletor de sessões'
        }
        className="relative flex size-g6 shrink-0 items-center justify-center rounded-control text-text-dim transition hover:bg-fill-hover hover:text-text"
      >
        <Icon as={Maximize2} size={13} />
        {waitingCount > 0 && (
          <span
            data-testid="pista-waiting-badge"
            className="absolute -right-g1 -top-g1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-flag-attention px-0.5 text-caption font-semibold leading-none text-bg"
          >
            {waitingCount}
          </span>
        )}
      </button>

      <button
        ref={toggleRef}
        type="button"
        data-testid="pista-toggle"
        onClick={() => clickTogglePista(context)}
        title={`${expanded ? 'Recolher' : 'Expandir'} o Pista (${toggleKeys})`}
        aria-expanded={expanded}
        className="flex shrink-0 items-center gap-g2 whitespace-nowrap rounded-control px-g1 text-caption text-text-dim transition hover:text-text"
      >
        <kbd className="rounded-control border border-hairline px-g1 font-mono text-caption">
          {toggleKeys}
        </kbd>
        {!expanded && <span>expandir</span>}
      </button>

      {expanded && (
        <button
          type="button"
          data-testid="pista-new-session"
          onClick={onNewSession}
          title={`Nova sessão (${newSessionKeys})`}
          aria-label="Nova sessão"
          className="mr-g1 flex size-g10 shrink-0 items-center justify-center rounded-panel bg-fill-active text-text transition hover:bg-fill-hover"
        >
          <Icon as={Plus} size={18} />
        </button>
      )}
    </div>
  )
}
