import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Crown,
  Ellipsis,
  Maximize2,
  type LucideIcon,
} from 'lucide-react'
import { Popover } from '@/components/ui/primitives'
import { Icon } from '@/components/ui/Icon'
import { cx } from '@/features/brand/cx'
import { useWaitingCount } from '@/features/session-switcher/useWaitingCount'
import { useFocusFilterStore } from '@/lib/focus-filter-store'
import { formatCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { clickTogglePista, type PistaContext } from './pista-store'

interface Props {
  context: PistaContext
  expanded: boolean
  // Filhas que o filtro de foco tirou do Pista (o "+N" do item do filtro).
  hiddenChildren: number
  onOpenSwitcher: () => void
}

// O "⋯" junto do cabeçalho: os controles que não são "+N" nem "+" (filtro de
// foco, seletor com a contagem de quem espera, a dica do atalho). O trigger leva
// um ponto quando alguém espera você.
export function PistaMenu({ context, expanded, hiddenChildren, onOpenSwitcher }: Props) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const focusOnly = useFocusFilterStore((s) => s.enabled)
  const setFocusOnly = useFocusFilterStore((s) => s.setEnabled)
  const waitingCount = useWaitingCount()
  const overrides = useKeybindingsStore((s) => s.overrides)
  const toggleKeys = formatCombo(resolveCombo('pista.toggle', overrides))
  const run = (action: () => void) => () => {
    setOpen(false)
    action()
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        data-testid="pista-menu"
        aria-label="Opções do Pista"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          waitingCount > 0 ? `Opções do Pista · ${waitingCount} aguardando você` : 'Opções do Pista'
        }
        onClick={() => setOpen((v) => !v)}
        className="focus-ring relative flex size-g8 shrink-0 items-center justify-center rounded-control text-text-dim transition-colors duration-(--duration-fast) hover:bg-fill-hover hover:text-text active:bg-fill-active"
      >
        <Icon as={Ellipsis} size={16} />
        {waitingCount > 0 && (
          <span
            data-testid="pista-menu-attention"
            aria-hidden
            className="absolute right-g1 top-g1 size-g2 rounded-full bg-flag-attention-fill"
          />
        )}
      </button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        aria-label="Opções do Pista"
        // Linhas encostadas: o passo do menu é a própria linha, g8.
        className="flex min-w-g64 flex-col p-g1"
      >
        <MenuRow
          data-testid="session-strip-focus-toggle"
          aria-pressed={focusOnly}
          icon={Crown}
          label="Só mães e quem precisa de você"
          title={
            focusOnly
              ? `Mostrando só mães + quem precisa de você${hiddenChildren ? ` (${hiddenChildren} filhas ocultas)` : ''} — clique para mostrar todas`
              : 'Mostrando todas as sessões — clique para ver só mães + quem precisa de você'
          }
          onClick={run(() => void setFocusOnly(!focusOnly))}
        >
          {focusOnly && hiddenChildren > 0 && (
            <span className="text-ui numeric-tabular text-text-dim">+{hiddenChildren}</span>
          )}
          {focusOnly && <Icon as={Check} size={14} className="text-accent" />}
        </MenuRow>
        <MenuRow
          data-testid="pista-open-switcher"
          icon={Maximize2}
          label="Abrir seletor de sessões"
          title={
            waitingCount > 0
              ? `Abrir seletor de sessões · ${waitingCount} aguardando você`
              : 'Abrir seletor de sessões'
          }
          onClick={run(onOpenSwitcher)}
        >
          {waitingCount > 0 && (
            <span
              data-testid="pista-waiting-badge"
              className="flex h-g4 min-w-g4 items-center justify-center rounded-full bg-flag-attention-fill px-g1 text-caption font-semibold numeric-tabular text-on-flag-attention"
            >
              {waitingCount}
            </span>
          )}
        </MenuRow>
        <MenuRow
          data-testid="pista-menu-toggle"
          icon={expanded ? ChevronDown : ChevronUp}
          label={expanded ? 'Recolher o Pista' : 'Expandir o Pista'}
          onClick={run(() => clickTogglePista(context))}
        >
          <kbd className="rounded-control border border-hairline px-g1 font-mono text-caption text-text-dim">
            {toggleKeys}
          </kbd>
        </MenuRow>
      </Popover>
    </>
  )
}

function MenuRow({
  icon,
  label,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  children?: ReactNode
  'data-testid'?: string
}) {
  return (
    <button
      type="button"
      {...rest}
      className={cx(
        'focus-ring flex h-g8 w-full items-center gap-g2 rounded-control px-g2 text-left text-ui text-text transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active',
        className,
      )}
    >
      <Icon as={icon} size={14} className="shrink-0 text-text-dim" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {children}
    </button>
  )
}
