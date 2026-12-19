import { MessageSquare, SquareTerminal } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import type { PaneMode } from '@/store/appStore'

interface Props {
  mode: PaneMode
  onToggleMode: () => void
  // Header compacto (split): só os ícones; o nome fica no aria-label e no tooltip.
  iconOnly?: boolean
}

const SEGMENTS = [
  {
    mode: 'chat',
    label: 'Chat',
    icon: MessageSquare,
    hint: 'transcript renderizado (PTY segue vivo por baixo)',
  },
  { mode: 'terminal', label: 'Terminal', icon: SquareTerminal, hint: 'terminal cru (PTY)' },
] as const

// Chat ⇄ Terminal em dois segmentos com um thumb que desliza para o modo atual.
// O segmento de destino mantém o nome "Mudar para X" (é por ele que os cenários
// e2e e o menu "…" acham a troca); o atual se chama só pelo modo.
export function ModeSegmented({ mode, onToggleMode, iconOnly = false }: Props) {
  return (
    <div
      role="group"
      aria-label="Modo da sessão"
      data-testid="mode-segmented"
      data-mode={mode}
      className="shrink-0 rounded-control bg-fill-hover p-g0h"
    >
      <div className="relative grid grid-cols-2">
        <span
          aria-hidden
          data-testid="mode-segmented-thumb"
          className={`absolute inset-y-0 left-0 w-1/2 rounded-control bg-control-thumb shadow-elevation-1 transition-transform duration-(--duration-base) ease-spring-snappy ${
            mode === 'terminal' ? 'translate-x-full' : 'translate-x-0'
          }`}
        />
        {SEGMENTS.map((s) => {
          const active = s.mode === mode
          return (
            <button
              key={s.mode}
              type="button"
              aria-pressed={active}
              aria-label={active ? s.label : `Mudar para ${s.label}`}
              title={active ? `${s.label} — modo atual` : `Mudar para ${s.label} — ${s.hint}`}
              onClick={active ? undefined : onToggleMode}
              className={`relative flex items-center justify-center rounded-control font-medium transition duration-(--duration-fast) ease-standard focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-0 focus-visible:outline-text ${
                iconOnly ? 'h-g5 px-g2' : 'h-g6 px-g3 text-label'
              } ${
                active
                  ? 'cursor-default text-text'
                  : 'text-text-dim hover:bg-fill-hover hover:text-text active:scale-95 active:bg-fill-active'
              }`}
            >
              {iconOnly ? <Icon as={s.icon} size={13} /> : s.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
