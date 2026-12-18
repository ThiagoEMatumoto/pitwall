import { useEffect, useState, type ReactNode } from 'react'
import { Crown, Pin, Power } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { Icon } from '@/components/ui/Icon'
import { Menu, type MenuItem } from '@/components/ui/Menu'
import { ApexDot } from '@/features/brand'
import { MotherPinToggle } from '@/features/sessions/MotherPinToggle'
import { ProviderBadge } from '@/features/sessions/ProviderBadge'
import { SessionFeatureChip } from '@/features/sessions/SessionFeatureChip'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import { relativeTime } from '@/lib/time'
import { useAppStore } from '@/store/appStore'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { cardTooltip, pistaTone, statusIcon } from './pista-status'

// Botão principal do card: é nele que o Ctrl+J pousa o foco.
export const CARD_MAIN_SELECTOR = '[data-pista-card-main]'
// Só de card à vista: o cortado pelo overflow (faixa rolada) fica com
// visibility: hidden, e o navegador ignora focus() nele. O foco não entrava no
// dock e o Ctrl+J seguinte, sem foco dentro, não recolhia.
export const VISIBLE_CARD_MAIN_SELECTOR = `[data-strip-chip]:not([data-clipped-hidden]) ${CARD_MAIN_SELECTOR}`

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

export interface PistaCardProps {
  item: LiveSessionCore
  // Recolhido: chip de uma linha. Expandido: card de duas linhas.
  compact: boolean
  // 0 = topo; 1+ = filha logo depois da mãe (com "↳").
  depth: number
  isOpen: boolean
  isFocused: boolean
  isPinned: boolean
  isPinnedMother: boolean
  // Alias da mãe quando esta sessão é filha (chip "↳ mãe").
  motherTitle: string | null
  // Cortado pelo overflow a ponto de sobrar menos que ícone + nome: invisível,
  // mas mantém o lugar (a medição seguinte não oscila).
  hidden: boolean
  onOpen: () => void
  onEnd: () => void
  onTogglePin: () => void
  onToggleMother: () => void
}

function stateClasses(isFocused: boolean, isOpen: boolean, waiting: boolean): string {
  if (isFocused)
    return 'border-[color-mix(in_srgb,var(--color-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)] text-text'
  if (waiting)
    return 'border-[color-mix(in_srgb,var(--color-flag-attention)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-flag-attention)_10%,transparent)] text-text'
  if (isOpen) return 'border-hairline bg-fill-active text-text'
  return 'border-transparent text-text-dim hover:bg-fill-hover hover:text-text'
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
  onOpen,
  onEnd,
  onTogglePin,
  onToggleMother,
}: PistaCardProps) {
  const { lastActivityAt, lastText } = useCardActivity(item.id)
  const when = relativeTime(lastActivityAt)
  const tone = pistaTone(item.status)
  const waiting = item.status === 'waiting'
  const busy = tone.label === 'ANDANDO'
  const subtitle = item.repo?.label ?? item.projectName ?? 'Avulsa'

  const main = (
    <button
      type="button"
      data-pista-card-main
      className="flex min-w-0 items-center gap-g2 text-left outline-none focus-visible:underline"
    >
      {depth > 0 && (
        <span
          data-testid="tab-child-nested"
          aria-hidden
          className="shrink-0 text-caption leading-none text-text-dim"
          title="Filha da sessão anterior"
        >
          ↳
        </span>
      )}
      {isPinnedMother && (
        <Icon as={Crown} size={11} aria-label="Mãe" className="shrink-0 fill-current text-accent" />
      )}
      <StatusGlyph item={item} />
      {busy && item.projectColor && (
        <span
          data-testid="tab-project-dot"
          aria-hidden
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: item.projectColor }}
        />
      )}
      <span className={`truncate font-semibold ${compact ? 'max-w-40 text-label' : 'text-ui'}`}>
        {liveSessionLabel(item)}
      </span>
      {motherTitle && (
        <span
          data-testid="tab-mother-chip"
          title={`Filha de ${motherTitle}`}
          className="max-w-24 shrink-0 truncate rounded-control bg-fill-active px-g1 text-caption text-text-dim"
        >
          ↳ {motherTitle}
        </span>
      )}
      <ProviderBadge provider={item.provider} />
    </button>
  )

  // Tempo e ações do hover dividem a mesma célula do grid: a célula tem a
  // largura do maior dos dois, então revelar as ações não empurra os vizinhos
  // nem cobre o nome. Card cortado não as revela: `visible` num descendente
  // venceria o `hidden` herdado e o Encerrar ficaria clicável fora da vista.
  const timeAndActions = (
    <span className="grid shrink-0 items-center">
      <span
        data-testid="pista-card-time"
        // Largura mínima fixa: "agora" → "há 12min" não muda a largura do card, e
        // o "+N"/cards cortados (medidos pelo container) não ficam velhos.
        className={`col-start-1 row-start-1 min-w-g16 justify-self-end whitespace-nowrap text-right font-mono text-caption tabular-nums ${
          waiting ? 'text-flag-attention' : 'text-text-dim'
        } ${hidden ? '' : 'group-focus-within:invisible group-hover:invisible'}`}
      >
        {when}
      </span>
      <span
        data-testid="strip-chip-actions"
        className={`invisible col-start-1 row-start-1 flex items-center gap-g2 justify-self-end ${
          hidden ? '' : 'group-focus-within:visible group-hover:visible'
        }`}
      >
        {!isPinned && <PinButton isPinned={false} onTogglePin={onTogglePin} />}
        <MotherPinToggle
          pinned={isPinnedMother}
          onToggle={onToggleMother}
          size={11}
          className="!p-0"
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onEnd()
          }}
          title="Encerrar o processo desta sessão"
          aria-label="Encerrar o processo desta sessão"
          className="shrink-0 leading-none text-text-dim transition hover:text-danger focus-visible:outline focus-visible:outline-1 focus-visible:outline-danger"
        >
          <Icon as={Power} size={12} />
        </button>
      </span>
    </span>
  )

  // Fixado: o próprio botão vira o indicador (sempre visível, preenchido), fora
  // da célula das ações — quem ia desafixar acertava "Marcar como mãe".
  const pinIndicator = isPinned && <PinButton isPinned onTogglePin={onTogglePin} />
  const label = (
    <span
      data-testid="pista-card-state"
      className={`shrink-0 text-caption font-bold uppercase tracking-wider ${tone.textClass}`}
    >
      {tone.label}
    </span>
  )

  return (
    <div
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
      className={`group relative flex shrink-0 cursor-pointer overflow-hidden border transition ${stateClasses(
        isFocused,
        isOpen,
        waiting,
      )} ${
        compact
          ? 'h-g8 items-center gap-g2 rounded-card px-g3'
          : 'w-[244px] flex-col justify-between gap-g1 rounded-panel py-g2 pl-g4 pr-g3'
      }`}
      style={hidden ? { visibility: 'hidden' } : undefined}
    >
      <StatusBar color={tone.barColor} glow={tone.label !== 'OCIOSO'} compact={compact} />
      {compact ? (
        <>
          {main}
          <SessionFeatureChip sessionId={item.id} density="dot" />
          {pinIndicator}
          {label}
          {timeAndActions}
        </>
      ) : (
        <>
          <div className="flex min-w-0 items-center gap-g2">
            <span className="flex min-w-0 flex-1 items-center">{main}</span>
            <SessionFeatureChip sessionId={item.id} density="dot" />
            {pinIndicator}
            {timeAndActions}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-g2">
            <span data-testid="pista-card-subtitle" className="truncate text-caption text-text-dim">
              {subtitle}
            </span>
            {label}
          </div>
        </>
      )}
    </div>
  )
}

// Barra lateral do estado (na cor da bandeira). Decorativa: o estado também
// está no rótulo e na forma do glifo.
function StatusBar({ color, glow, compact }: { color: string; glow: boolean; compact: boolean }) {
  return (
    <span
      aria-hidden
      className={
        compact
          ? 'h-g3 w-[3px] shrink-0 rounded-full'
          : 'absolute bottom-g3 left-0 top-g3 w-[3px] rounded-r-full'
      }
      style={{ background: color, boxShadow: glow ? `0 0 12px ${color}` : undefined }}
    />
  )
}

// A FORMA carrega o status: Ápice pulsante aguardando ("sua vez"), spinner
// andando, círculo ocioso na cor do projeto.
function StatusGlyph({ item }: { item: LiveSessionCore }) {
  if (item.status === 'waiting')
    return <ApexDot size={7} active color="var(--color-flag-attention)" className="shrink-0" />
  const { icon, spin } = statusIcon(item.status)
  return (
    <Icon
      as={icon}
      size={12}
      className={spin ? 'shrink-0 animate-spin' : 'shrink-0'}
      style={{
        color: spin ? 'var(--color-flag-running)' : (item.projectColor ?? 'var(--color-border)'),
      }}
    />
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
      className={`shrink-0 leading-none transition focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent ${
        isPinned ? 'text-accent' : 'text-text-dim hover:text-text'
      }`}
    >
      <Icon as={Pin} size={11} className={isPinned ? 'fill-current' : undefined} />
    </button>
  )
}

// Menu de contexto (botão direito) e o divisor entre a seção "Mães" e o resto.
export function PistaEntry({
  depth,
  dividerBefore,
  isChild,
  isPinnedMother,
  restartPending,
  onToggleMother,
  onPromote,
  children,
}: {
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
          className="mx-g1 h-g6 w-px shrink-0 self-center bg-hairline"
        />
      )}
      <div
        className={`flex shrink-0 ${depth > 0 ? '-ml-g1' : ''}`}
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
