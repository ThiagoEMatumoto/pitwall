import { Fragment, useEffect, useMemo, useRef } from 'react'
import { Crown, Plus } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { cx } from '@/features/brand/cx'
import { endSessionAsked } from '@/features/handoffs/end-child'
import { useMotherPinsStore } from '@/features/sessions/mother-pins-store'
import { formatCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { BackgroundChildrenChip } from './BackgroundChildrenChip'
import { MAX_ENTER_INDEX, PistaCard, PistaEntry, VISIBLE_CARD_MAIN_SELECTOR } from './PistaCard'
import { PistaMenu } from './PistaMenu'
import { usePistaPinsStore } from './pins-store'
import { clickTogglePista, usePistaStore, type PistaContext } from './pista-store'
import { openLiveSession, usePistaModel } from './usePistaModel'
import { usePistaOverflow } from './usePistaOverflow'

const DOCK_BUTTON =
  'focus-ring flex size-g8 shrink-0 items-center justify-center rounded-control transition-colors duration-(--duration-fast) hover:bg-fill-hover hover:text-text active:bg-fill-active'

interface Props {
  context: PistaContext
  onOpenSwitcher: () => void
  onNewSession: () => void
  // Painel ativo do dockview (o AppShell o espelha do onDidActivePanelChange).
  // O focusPaneId do store é só um pedido de foco, consumido e limpo logo depois.
  activePaneId?: string | null
}

// O Pista: dock de sessões vivas no rodapé (substitui o SessionStrip). Flutua com
// margem g3 mas continua no fluxo: o slot do AppShell reserva a altura dele, então
// nunca cobre o conteúdo. Recolhido é uma linha de chips; expandido, cards.
export function PistaDock({ context, onOpenSwitcher, onNewSession, activePaneId = null }: Props) {
  const expanded = usePistaStore((s) => s.expanded[context])
  const loadPista = usePistaStore((s) => s.load)
  const focusNonce = usePistaStore((s) => s.focusNonce)
  const model = usePistaModel()
  const togglePin = usePistaPinsStore((s) => s.togglePin)
  const setMotherPinned = useMotherPinsStore((s) => s.setPinned)
  const promoteToMother = useMotherPinsStore((s) => s.promote)
  const restartPending = useMotherPinsStore((s) => s.restartPending)
  const overrides = useKeybindingsStore((s) => s.overrides)
  const toggleKeys = formatCombo(resolveCombo('pista.toggle', overrides))
  const newSessionKeys = formatCombo(resolveCombo('session.new', overrides))
  const rootRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    void loadPista()
  }, [loadPista])

  // Ctrl+J pediu foco: vai para o 1º card na faixa. rAF porque os cards podem ter
  // acabado de trocar de densidade nesta mesma renderização. Sem card (Pista
  // vazio), vai ao cabeçalho, para que o próximo Ctrl+J, já dentro do dock, recolha.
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
  const { trackRef, overflow } = usePistaOverflow(layoutKey)
  const count = String(entries.length).padStart(2, '0')
  // Ordem dos chips agregados no DOM, a mesma da medição: um por mãe com filhas em
  // 2º plano, na ordem dos cards, e o das órfãs no fim.
  const groupMothers = entries
    .filter((e) => model.backgroundByMother.has(e.item.id))
    .map((e) => e.item.id)
  const groupHidden = (i: number) => overflow.groups.includes(i)
  const moreLabel = `${overflow.count} ${overflow.count === 1 ? 'sessão' : 'sessões'} fora da vista${
    overflow.waiting ? ' (há sessão aguardando você)' : ''
  } — abrir o seletor`

  return (
    <div
      ref={rootRef}
      data-pista-dock={context}
      data-testid="pista-dock"
      data-expanded={expanded}
      className="mx-g3 mb-g3 flex min-w-0 items-center gap-g3 rounded-panel p-g2 material-floating shadow-elevation-3"
    >
      <div className="flex shrink-0 items-center gap-g1">
        <button
          ref={toggleRef}
          type="button"
          data-testid="pista-toggle"
          onClick={() => clickTogglePista(context)}
          title={`${expanded ? 'Recolher' : 'Expandir'} o Pista (${toggleKeys})`}
          aria-expanded={expanded}
          className="focus-ring flex h-g8 shrink-0 items-center gap-g2 whitespace-nowrap rounded-control px-g2 transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active"
        >
          <span className="text-label font-semibold text-text">Pista</span>
          <span data-testid="pista-count" className="text-label tabular-nums text-text-dim">
            {count}
          </span>
        </button>
        <PistaMenu
          context={context}
          expanded={expanded}
          hiddenChildren={model.hiddenChildren}
          onOpenSwitcher={onOpenSwitcher}
        />
      </div>

      {model.empty ? (
        <span className="min-w-0 flex-1 px-g1 text-caption text-text-dim">
          Nenhuma sessão viva — clique num repo.
        </span>
      ) : (
        <div
          ref={trackRef}
          data-testid="session-strip-scroll"
          className={cx(
            // Sem rolagem: a faixa quebra linha e recorta tudo abaixo da 1ª (o que
            // desceu vira o "+N"). O vão vertical, maior que a faixa, mantém a 2ª
            // linha longe da borda até no meio da animação de altura; a margem do
            // recorte deixa à mostra o anel de foco dos cards da borda.
            'flex min-w-0 flex-1 flex-wrap items-center gap-y-g16 overflow-clip [overflow-clip-margin:var(--spacing-g2)] transition-[height]',
            expanded
              ? 'h-g16 gap-x-g3 duration-(--duration-slow) ease-spring-smooth'
              : 'h-g8 gap-x-g2 duration-(--duration-base) ease-exit',
          )}
        >
          {model.pinned.length > 0 && (
            <span
              data-testid="strip-mothers-section"
              className="flex shrink-0 items-center gap-g1 text-caption font-medium text-text-dim"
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
            const toggleMother = () => void setMotherPinned(item.id, !isPinnedMother)
            return (
              <Fragment key={item.ccSessionId}>
                <PistaEntry
                  compact={!expanded}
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
                    hidden={overflow.cards.includes(index)}
                    enterIndex={Math.min(index, MAX_ENTER_INDEX)}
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
                    hidden={groupHidden(groupMothers.indexOf(item.id))}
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
              hidden={groupHidden(groupMothers.length)}
              onOpen={(child) => openLiveSession(child.id)}
            />
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-g1">
        {overflow.count > 0 && (
          <button
            type="button"
            data-testid="session-strip-more"
            data-waiting={overflow.waiting || undefined}
            onClick={onOpenSwitcher}
            title={moreLabel}
            aria-label={moreLabel}
            className={cx(
              DOCK_BUTTON,
              'text-label tabular-nums',
              overflow.waiting ? 'font-semibold text-flag-attention' : 'text-text-dim',
            )}
          >
            +{overflow.count}
          </button>
        )}
        <button
          type="button"
          data-testid="pista-new-session"
          onClick={onNewSession}
          title={`Nova sessão (${newSessionKeys})`}
          aria-label="Nova sessão"
          className={cx(DOCK_BUTTON, 'text-text-dim')}
        >
          <Icon as={Plus} size={16} />
        </button>
      </div>
    </div>
  )
}
