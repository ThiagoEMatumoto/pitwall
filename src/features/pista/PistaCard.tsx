import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Crown, Pin, Power } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '@/components/ui/Icon'
import { Menu, type MenuItem } from '@/components/ui/Menu'
import { cx } from '@/features/brand/cx'
import { speechLines } from '@/features/overview/tower-model'
import { MotherPinToggle } from '@/features/sessions/MotherPinToggle'
import { ProviderBadge } from '@/features/sessions/ProviderBadge'
import { SessionFeatureChip } from '@/features/sessions/SessionFeatureChip'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import { relativeTime } from '@/lib/time'
import { useAppStore } from '@/store/appStore'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { needsAction } from './order'
import { cardSubtitle, cardTooltip, pistaTone } from './pista-status'
import { useInert } from './usePistaOverflow'

// Botão que cobre o card inteiro: é nele que o Tab e o Ctrl+J pousam, e o anel de
// foco dele contorna o card todo.
export const CARD_MAIN_SELECTOR = '[data-pista-card-main]'
// Só de card na faixa: o que desceu de linha é inerte e não pega o foco.
export const VISIBLE_CARD_MAIN_SELECTOR = `[data-strip-chip]:not([data-clipped-hidden]) ${CARD_MAIN_SELECTOR}`
// Entrada em cascata do expandir: no máximo 5 degraus (índices 0 a 4).
export const MAX_ENTER_INDEX = 4

const ACTION_BUTTON =
  'focus-ring flex size-g5 shrink-0 items-center justify-center rounded-control transition-colors duration-(--duration-fast) hover:bg-fill-hover'

// Só os campos que andam a cada tick, só desta sessão: o resto do Pista não
// re-renderiza quando uma sessão escreve. O intervalo reavalia o tempo relativo
// sem depender de novo broadcast.
function useCardActivity(id: string) {
  const activity = useAppStore(
    useShallow((s) => {
      const live = s.liveSessions.find((l) => l.id === id)
      return { lastActivityAt: live?.lastActivityAt ?? null, lastText: live?.lastText ?? null }
    }),
  )
  const [, setNow] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [])
  return activity
}

// Um pulso só, na virada para "Sua vez". Montar já esperando não pulsa: abrir o
// app não pisca o Pista inteiro. O contador vira a key do brilho, que reinicia.
function useTurnPulse(waiting: boolean): number {
  const [turns, setTurns] = useState(0)
  const was = useRef(waiting)
  useEffect(() => {
    if (waiting && !was.current) setTurns((n) => n + 1)
    was.current = waiting
  }, [waiting])
  return turns
}

export interface PistaCardProps {
  item: LiveSessionCore
  // Recolhido: chip de uma linha. Expandido: card de uma ou duas linhas.
  compact: boolean
  // 0 = topo; 1+ = filha logo depois da mãe (com "↳").
  depth: number
  isOpen: boolean
  isFocused: boolean
  isPinned: boolean
  isPinnedMother: boolean
  // Alias da mãe quando esta sessão é filha (chip "↳ mãe").
  motherTitle: string | null
  // Desceu de linha (fora da faixa): inerte e fora do leitor de tela.
  hidden: boolean
  // Degrau da cascata de entrada (já limitado a MAX_ENTER_INDEX).
  enterIndex: number
  onOpen: () => void
  onEnd: () => void
  onTogglePin: () => void
  onToggleMother: () => void
}

// Todos com contorno hairline em repouso, nas duas densidades. A aba focada (painel
// ativo do dockview) sobe para o material elevated com sombra 1; as outras ganham
// fill-hover no hover e no foco. Aberta só acende o texto; fechada fica em text-dim.
// "Sua vez" não muda a caixa: quem o distingue é a barra e o rótulo.
function stateClasses(isFocused: boolean, isOpen: boolean): string {
  return cx(
    isFocused || isOpen ? 'text-text' : 'text-text-dim',
    isFocused
      ? 'material-elevated shadow-elevation-1'
      : 'border-hairline hover:bg-fill-hover focus-within:bg-fill-hover',
  )
}

export function PistaCard({
  item,
  compact,
  depth,
  isOpen,
  isFocused,
  isPinned,
  isPinnedMother,
  motherTitle,
  hidden,
  enterIndex,
  onOpen,
  onEnd,
  onTogglePin,
  onToggleMother,
}: PistaCardProps) {
  const { lastActivityAt, lastText } = useCardActivity(item.id)
  const when = relativeTime(lastActivityAt)
  const tone = pistaTone(item.status)
  const waiting = needsAction(item)
  const turns = useTurnPulse(waiting)
  const ref = useInert<HTMLDivElement>(hidden)
  const name = liveSessionLabel(item)
  const radius = compact ? 'rounded-control' : 'rounded-card'
  const subtitle = compact
    ? null
    : cardSubtitle(name, [speechLines(lastText, 1)[0], item.projectName, item.repo?.label])

  const identity = (
    <span className="flex min-w-0 flex-1 items-center gap-g1">
      {depth > 0 && (
        <span
          data-testid="tab-child-nested"
          aria-hidden
          className="shrink-0 text-caption text-text-dim"
          title="Filha da sessão anterior"
        >
          ↳
        </span>
      )}
      {isPinnedMother && (
        <Icon as={Crown} size={11} aria-label="Mãe" className="shrink-0 fill-current text-accent" />
      )}
      <span
        className={cx('min-w-0 truncate font-medium', compact ? 'max-w-g40 text-label' : 'text-ui')}
      >
        {name}
      </span>
      {motherTitle && (
        <span
          data-testid="tab-mother-chip"
          title={`Filha de ${motherTitle}`}
          className="max-w-g24 shrink-0 truncate rounded-control bg-fill-active px-g1 text-caption text-text-dim"
        >
          ↳ {motherTitle}
        </span>
      )}
      <ProviderBadge provider={item.provider} />
    </span>
  )

  // Rótulo e ações dividem a mesma célula do grid: ela tem a largura do maior dos
  // dois, então revelar as ações (hover ou foco) não empurra nada nem cobre o nome.
  // O estado segue no tooltip e na barra enquanto as ações estão à mostra.
  const stateCell = (
    <span className={cx('grid shrink-0 items-center justify-items-end', compact && 'ml-g1')}>
      <span
        data-testid="pista-card-state"
        className={cx(
          'col-start-1 row-start-1 whitespace-nowrap text-caption group-focus-within:invisible group-hover:invisible',
          tone.textClass,
        )}
      >
        {tone.label}
      </span>
      <span
        data-testid="strip-chip-actions"
        className="invisible col-start-1 row-start-1 flex items-center gap-g0h group-focus-within:visible group-hover:visible"
      >
        {!isPinned && <PinButton isPinned={false} onTogglePin={onTogglePin} />}
        <MotherPinToggle
          pinned={isPinnedMother}
          onToggle={onToggleMother}
          size={11}
          className="size-g5 !rounded-control"
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onEnd()
          }}
          title="Encerrar o processo desta sessão"
          aria-label="Encerrar o processo desta sessão"
          className={cx(ACTION_BUTTON, 'text-text-dim hover:text-danger')}
        >
          <Icon as={Power} size={12} />
        </button>
      </span>
    </span>
  )

  // Fixado: o próprio botão vira o indicador (sempre visível, preenchido), fora
  // da célula das ações — quem ia desafixar acertava "Marcar como mãe".
  const pinIndicator = isPinned && <PinButton isPinned onTogglePin={onTogglePin} />
  // Barra de estado de 3px, dentro do card. Decorativa: o estado está no rótulo.
  const bar = (
    <span
      aria-hidden
      className={cx('w-[3px] shrink-0 rounded-full', compact && 'h-g3')}
      style={{ background: tone.barColor }}
    />
  )

  return (
    <div
      ref={ref}
      data-strip-chip
      data-depth={depth || undefined}
      data-pinned-mother={isPinnedMother || undefined}
      data-waiting={waiting || undefined}
      data-open={isOpen || undefined}
      data-focused={isFocused || undefined}
      data-clipped-hidden={hidden || undefined}
      aria-hidden={hidden || undefined}
      // O clique em qualquer ponto do card abre a sessão; só os botões de ação
      // seguram o clique (stopPropagation).
      onClick={onOpen}
      title={cardTooltip(item.status, when, lastText)}
      style={compact ? undefined : ({ '--pista-i': enterIndex } as CSSProperties)}
      className={cx(
        'pista-card group relative flex min-w-0 cursor-pointer select-none items-center border px-g3 transition-[background-color,border-color,box-shadow,scale] duration-(--duration-fast) ease-spring-snappy',
        radius,
        compact ? 'h-g8' : 'pista-card-in h-g16 flex-1',
        stateClasses(isFocused, isOpen),
      )}
    >
      <button
        type="button"
        data-pista-card-main
        aria-label={`${name} · ${tone.label}`}
        className={cx('focus-ring absolute inset-0', radius)}
      />
      {turns > 0 && (
        <span
          key={turns}
          data-testid="pista-turn-pulse"
          aria-hidden
          className={cx('pista-turn pointer-events-none absolute inset-0', radius)}
        />
      )}
      {/* relative: o conteúdo fica por cima do botão que cobre o card. */}
      {compact ? (
        <div className="relative flex min-w-0 items-center gap-g1">
          {bar}
          {identity}
          <SessionFeatureChip sessionId={item.id} density="dot" />
          {pinIndicator}
          {stateCell}
        </div>
      ) : (
        <div className="relative flex min-w-0 flex-1 items-stretch gap-g2">
          {bar}
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-g0h">
            <div className="flex min-w-0 items-center gap-g2">
              {identity}
              <SessionFeatureChip sessionId={item.id} density="dot" />
              {pinIndicator}
              {stateCell}
            </div>
            {subtitle && (
              <div className="flex min-w-0 items-center gap-g2 text-caption text-text-dim">
                <span data-testid="pista-card-subtitle" className="min-w-0 flex-1 truncate">
                  {subtitle}
                </span>
                <span
                  data-testid="pista-card-time"
                  className="shrink-0 whitespace-nowrap numeric-tabular"
                >
                  {when}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function PinButton({
  isPinned,
  onTogglePin,
}: {
  isPinned: boolean
  onTogglePin: () => void
}) {
  const label = isPinned ? 'Desafixar do início do Pista' : 'Fixar no início do Pista'
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onTogglePin()
      }}
      title={label}
      aria-label={label}
      aria-pressed={isPinned}
      className={cx(ACTION_BUTTON, isPinned ? 'text-accent' : 'text-text-dim hover:text-text')}
    >
      <Icon as={Pin} size={11} className={isPinned ? 'fill-current' : undefined} />
    </button>
  )
}

// Menu de contexto (botão direito), o divisor entre a seção "Mães" e o resto, e o
// item da faixa: é ele que quebra linha e, no expandido, cresce por igual entre
// min e max (o Menu e o card dentro dele ocupam a largura toda).
export function PistaEntry({
  compact,
  depth,
  dividerBefore,
  isChild,
  isPinnedMother,
  restartPending,
  onToggleMother,
  onPromote,
  children,
}: {
  compact: boolean
  depth: number
  dividerBefore: boolean
  isChild: boolean
  isPinnedMother: boolean
  restartPending: boolean
  onToggleMother: () => void
  onPromote: () => void
  children: ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const items: MenuItem[] = [
    { label: isPinnedMother ? 'Desmarcar como mãe' : 'Marcar como mãe', onClick: onToggleMother },
    ...(isChild
      ? [
          {
            label: restartPending ? 'Tornar mãe (reinicia ao fim do turno)' : 'Tornar mãe',
            onClick: onPromote,
            disabled: restartPending,
            title:
              'Solta da mãe atual, fixa como mãe e reinicia sem as travas de filha quando terminar o turno.',
          },
        ]
      : []),
  ]
  return (
    <>
      {dividerBefore && (
        <span
          aria-hidden
          data-testid="pista-mothers-divider"
          className={cx('w-px shrink-0 bg-hairline', compact ? 'h-g4' : 'h-g8')}
        />
      )}
      <div
        className={cx(
          'flex *:min-w-0 *:flex-1',
          compact ? 'shrink-0' : 'min-w-pista-card-min max-w-pista-card-max flex-1',
          depth > 0 && '-ml-g1',
        )}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenuOpen(true)
        }}
      >
        <Menu open={menuOpen} onClose={() => setMenuOpen(false)} items={items} portal align="left">
          {children}
        </Menu>
      </div>
    </>
  )
}
