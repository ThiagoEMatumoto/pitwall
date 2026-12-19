import { Fragment, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Plus } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { cx } from '@/features/brand/cx'
import type { NestedItem } from '@/features/sessions/conversation-hierarchy'
import { endSessionAsked } from '@/features/handoffs/end-child'
import { useMotherPinsStore } from '@/features/sessions/mother-pins-store'
import { formatCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { BackgroundChildrenChip } from './BackgroundChildrenChip'
import { needsAction } from './order'
import type { Weight } from './overflow'
import { MAX_ENTER_INDEX, PistaCard, PistaEntry, VISIBLE_CARD_MAIN_SELECTOR } from './PistaCard'
import { PistaMenu } from './PistaMenu'
import { usePistaPinsStore } from './pins-store'
import { clickTogglePista, usePistaStore, type PistaContext } from './pista-store'
import { usePistaTransient } from './usePistaTransient'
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

const weightOf = (sessions: readonly LiveSessionCore[]): Weight => ({
  count: sessions.length,
  waiting: sessions.some(needsAction),
})

// Expandir e recolher sem tocar no layout de fora: o painel é absoluto e cresce
// para cima. A superfície escala a partir de baixo, saindo da altura de antes, e o
// conteúdo é revelado por um recorte de cima (CSS no bloco do Pista em index.css).
// Os pontos de partida são medidos aqui, uma vez por alternância.
function usePanelMotion(expanded: boolean, panelRef: RefObject<HTMLDivElement | null>) {
  const height = useRef<number | null>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const prev = height.current
    const next = panel.getBoundingClientRect().height
    height.current = next
    if (prev === null) return
    panel.style.setProperty('--pista-from-scale', prev > 0 && next > 0 ? String(prev / next) : '1')
    panel.style.setProperty('--pista-rise', `${Math.max(next - prev, 0)}px`)
    panel.dataset.motion = expanded ? 'grow' : 'shrink'
  }, [expanded, panelRef])
}

// Expandido em repouso, o painel cobre o fim do conteúdo das áreas. A sobreposição
// (painel menos a reserva do slot) vira --pista-overlap na coluna do AppShell, pai
// do slot e da linha do conteúdo, e as áreas roláveis a somam ao padding de baixo.
// Ao crescer o painel passa por cima, sem empurrar: a variável só entra quando a
// animação da superfície termina, e sai já no início do recolher. Nos terminais
// fica zerada: lá o Pista aberto é passageiro.
function usePistaOverlap(
  expanded: boolean,
  active: boolean,
  panelRef: RefObject<HTMLDivElement | null>,
  sizerRef: RefObject<HTMLDivElement | null>,
) {
  const wasExpanded = useRef<boolean | null>(null)
  useLayoutEffect(() => {
    // Só alternar dispara o crescer (usePanelMotion): montar já expandido, ou
    // trocar de contexto sem mudar o estado, não anima.
    const grew = wasExpanded.current === false && expanded
    wasExpanded.current = expanded
    const panel = panelRef.current
    const sizer = sizerRef.current
    const scope = panel?.closest('[data-pista-slot]')?.parentElement
    if (!panel || !sizer || !scope) return
    const publish = (px: number) => scope.style.setProperty('--pista-overlap', `${px}px`)
    publish(0)
    if (!expanded || !active) return () => scope.style.removeProperty('--pista-overlap')

    // offsetHeight ignora o scale da superfície: é a caixa de repouso.
    let settled = false
    const settle = () => {
      settled = true
      publish(panel.offsetHeight - sizer.offsetHeight)
    }
    // Cards entrando e saindo mudam a altura do expandido: re-mede em repouso.
    const observer = new ResizeObserver(() => {
      if (settled) settle()
    })
    observer.observe(panel)
    const surface = panel.querySelector<HTMLElement>('[data-pista-surface]')
    // O reduced-motion zera as durações: não há animação a esperar, e o
    // animationend de uma animação de duração zero não é garantido.
    const animating =
      grew &&
      surface !== null &&
      parseFloat(getComputedStyle(surface).getPropertyValue('animation-duration')) > 0
    if (animating) surface.addEventListener('animationend', settle, { once: true })
    else settle()
    return () => {
      observer.disconnect()
      surface?.removeEventListener('animationend', settle)
      scope.style.removeProperty('--pista-overlap')
    }
  }, [expanded, active, panelRef, sizerRef])
}

// O Pista: dock de sessões vivas no rodapé (substitui o SessionStrip). O slot do
// AppShell guarda só a altura do recolhido; expandido, o painel cresce por cima do
// conteúdo, ancorado embaixo, sem empurrar o composer nem re-medir terminais.
// Recolhido é uma linha de chips; expandido, cards.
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
  const sizerRef = useRef<HTMLDivElement>(null)
  usePanelMotion(expanded, rootRef)
  usePistaOverlap(expanded, context !== 'projects', rootRef, sizerRef)
  // Em Projetos o expandido cobre o rodapé do terminal: Esc, clicar fora e escolher
  // um card recolhem.
  usePistaTransient(expanded && context === 'projects', context, rootRef)

  // Escolher uma sessão (card ou filha em 2º plano). Em Projetos o expandido é
  // passageiro e recolhe aqui, na própria escolha: fonte única, qualquer que seja o
  // ponto do card clicado ou a tecla usada.
  const openSession = (id: string) => {
    openLiveSession(id)
    const pista = usePistaStore.getState()
    if (context === 'projects' && pista.expanded.projects) void pista.setExpanded('projects', false)
  }

  useEffect(() => {
    void loadPista()
  }, [loadPista])

  // Ctrl+J pediu foco: vai para o 1º card na faixa. rAF porque os cards podem ter
  // acabado de trocar de densidade nesta mesma renderização. Sem card (Pista
  // vazio), vai ao cabeçalho, para que o próximo Ctrl+J, já dentro do dock, recolha.
  // Só pedidos novos: remontar (boundary, troca de shell) com o nonce de antes não
  // pode roubar o foco.
  const seenNonce = useRef(focusNonce)
  useEffect(() => {
    if (focusNonce === seenNonce.current) return
    seenNonce.current = focusNonce
    const frame = requestAnimationFrame(() =>
      (
        rootRef.current?.querySelector<HTMLElement>(VISIBLE_CARD_MAIN_SELECTOR) ?? toggleRef.current
      )?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [focusNonce])

  const { entries } = model
  // O divisor fecha a seção das mães marcadas, antes do resto.
  const headLength = model.attention.length + model.pinned.length + model.mothers.length
  const dividerAt = model.mothers.length > 0 && model.rest.length > 0 ? headLength : -1
  // Chips agregados na ordem do DOM, a mesma da medição: um por mãe com filhas em
  // 2º plano, na ordem dos cards; o das órfãs no fim, ou no começo quando uma
  // delas pede ação (quem pede ação não vai para o "+N" enquanto houver lugar).
  const groupMothers = entries
    .filter((e) => model.backgroundByMother.has(e.item.id))
    .map((e) => e.item.id)
  const hasOrphans = model.orphans.length > 0
  const orphansFirst = hasOrphans && model.orphans.some(needsAction)
  const orphanIndex = orphansFirst ? 0 : groupMothers.length
  const motherWeights = groupMothers.map((id) => weightOf(model.backgroundByMother.get(id) ?? []))
  const groupWeights = !hasOrphans
    ? motherWeights
    : orphansFirst
      ? [weightOf(model.orphans), ...motherWeights]
      : [...motherWeights, weightOf(model.orphans)]
  // A forma da faixa: o que muda a posição dos itens sem mudar o tamanho de
  // nenhum. Objetos novos com os mesmos ids na mesma ordem não re-medem.
  const shapeKey = [
    expanded ? 'expanded' : 'compact',
    model.empty ? 'empty' : 'track',
    entries.map((e) => `${e.item.ccSessionId}:${e.depth}`).join(','),
    dividerAt,
    groupMothers.join(','),
    hasOrphans ? orphanIndex : -1,
  ].join('|')
  const { trackRef, overflow } = usePistaOverflow(shapeKey, {
    cards: entries.map((e) => ({ count: 1, waiting: needsAction(e.item) })),
    groups: groupWeights,
  })
  // O contador enumera cards. O +N inclui também as filhas fora da faixa.
  const count = String(entries.length).padStart(2, '0')
  const background = groupWeights.reduce((sum, weight) => sum + weight.count, 0)
  const summary =
    `${entries.length} ${entries.length === 1 ? 'sessão' : 'sessões'}` +
    (background ? ` e ${background} em segundo plano` : '')
  const groupHidden = (i: number) => overflow.groups.includes(i)
  const moreLabel = `${overflow.count} ${overflow.count === 1 ? 'sessão' : 'sessões'} fora da vista${
    overflow.waiting ? ' (há sessão aguardando você)' : ''
  } — abrir o seletor`

  const renderEntry = (entry: NestedItem<LiveSessionCore>, index: number) => {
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
          dividerBefore={index === dividerAt}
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
            onOpen={() => openSession(item.id)}
            onEnd={() => endSessionAsked(item.id)}
            onTogglePin={() => void togglePin(item.id)}
            onToggleMother={toggleMother}
          />
        </PistaEntry>
        {backgroundChildren && (
          <BackgroundChildrenChip
            sessions={backgroundChildren}
            hint="Filhas desta sessão rodando sem aba"
            hidden={groupHidden(groupMothers.indexOf(item.id) + (orphansFirst ? 1 : 0))}
            onOpen={(child) => openSession(child.id)}
          />
        )}
      </Fragment>
    )
  }

  const orphansChip = hasOrphans && (
    <BackgroundChildrenChip
      sessions={model.orphans}
      hint="Filhas rodando sem aba, com a mãe fora do Pista"
      hidden={groupHidden(orphanIndex)}
      onOpen={(child) => openSession(child.id)}
    />
  )

  return (
    // mx-g3: o mesmo recuo do conteúdo da toolbar (pl-g3 no TitleBar).
    <div className="relative mx-g3 mb-g3 pt-g2">
      {/* Reserva a caixa do recolhido (borda, respiro e uma linha g8): é só essa
          altura que o slot do AppShell mede. */}
      <div ref={sizerRef} aria-hidden className="invisible box-content h-g8 border p-g2" />
      <div
        ref={rootRef}
        data-pista-dock={context}
        data-testid="pista-dock"
        data-expanded={expanded}
        // z-30: acima do mapa (z-20) e do aviso de área vazia (z-10) do AppShell,
        // que dividem o mesmo contexto de empilhamento.
        className="absolute inset-x-0 bottom-0 z-30"
      >
        <div
          data-pista-surface
          aria-hidden
          className="absolute inset-0 origin-bottom rounded-panel material-floating shadow-elevation-3"
        />
        <div
          data-pista-content
          className="@container/pista relative flex min-w-0 items-center gap-g3 border border-transparent p-g2"
        >
          <div className="flex shrink-0 items-center gap-g1">
            <button
              // A 900 px a Home deixa 644 px para o dock. Recuperar 16 px aqui
              // mantém dois cards de 200 px e o intervalo de 12 px entre eles.
              ref={toggleRef}
              type="button"
              data-testid="pista-toggle"
              onClick={() => clickTogglePista(context)}
              title={`${expanded ? 'Recolher' : 'Expandir'} o Pista (${toggleKeys})`}
              aria-label={`${expanded ? 'Recolher' : 'Expandir'} o Pista · ${summary}`}
              aria-expanded={expanded}
              className="focus-ring flex h-g8 shrink-0 items-center gap-g2 whitespace-nowrap rounded-control px-g2 transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active @max-[700px]/pista:gap-g1 @max-[700px]/pista:px-g1"
            >
              <Icon as={expanded ? ChevronDown : ChevronUp} size={14} aria-hidden />
              <span className="text-label font-semibold text-text">Pista</span>
              <span
                data-testid="pista-count"
                title={summary}
                className="text-label numeric-tabular text-text-dim"
              >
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
                // Sem rolagem: a faixa quebra linha e recorta tudo abaixo da 1ª (o
                // que desceu vira o "+N"). O vão vertical, maior que a faixa, mantém
                // a 2ª linha longe da borda; a margem do recorte deixa à mostra o
                // anel de foco dos cards da borda. A altura troca sem transição: o
                // painel é absoluto e quem anima é ele.
                'flex min-w-0 flex-1 flex-wrap items-center gap-y-g16 overflow-clip [overflow-clip-margin:var(--spacing-g2)]',
                expanded ? 'h-g16 gap-x-g3' : 'h-g8 gap-x-g2',
              )}
            >
              {orphansFirst && orphansChip}
              {entries.map(renderEntry)}
              {!orphansFirst && orphansChip}
            </div>
          )}

          <div className="flex shrink-0 items-center gap-g2">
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
                  'relative min-w-max bg-fill-active px-g2 text-label numeric-tabular',
                  overflow.waiting
                    ? 'font-semibold text-flag-attention in-data-[scheme=light]:text-text'
                    : 'text-text-dim',
                )}
              >
                +{overflow.count}
                {/* No Claro a atenção sai do texto e vai para o ponto âmbar. */}
                {overflow.waiting && (
                  <span
                    data-testid="session-strip-more-attention"
                    aria-hidden
                    className="absolute right-g1 top-g1 hidden size-g2 rounded-full bg-flag-attention-fill in-data-[scheme=light]:block"
                  />
                )}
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
      </div>
    </div>
  )
}
