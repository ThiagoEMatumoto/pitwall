import { useState } from 'react'
import { Menu, type MenuItem } from '@/components/ui/Menu'
import { cx } from '@/features/brand/cx'
import { CHILD_UNREAD_HINT, useChildActivityStore } from '@/features/handoffs/child-activity-store'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { needsAction } from './order'
import { statusLabel } from './pista-status'
import { useInert } from './usePistaOverflow'

// Filhas vivas sem aba de uma mãe (ou órfãs): um chip agregado que lista e abre.
// Fora do [data-strip-chip] de propósito: a medição do "+N" indexa os cards pela
// posição na lista de sessões. A dele é a do [data-strip-background], que leva o
// nº de filhas (todas entram no "+N" quando o chip desce de linha).
export function BackgroundChildrenChip({
  sessions,
  hint,
  hidden = false,
  onOpen,
}: {
  sessions: LiveSessionCore[]
  hint: string
  // Desceu de linha (fora da faixa): inerte e fora do leitor de tela.
  hidden?: boolean
  onOpen: (child: LiveSessionCore) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const ref = useInert<HTMLDivElement>(hidden)
  const waiting = sessions.some(needsAction)
  const unread = useChildActivityStore((s) => s.unread)
  const unreadCount = sessions.filter((s) => unread[s.id]).length
  const items: MenuItem[] = sessions.map((s) => {
    const reason = unread[s.id]
    return {
      label: `${reason ? '● ' : ''}${liveSessionLabel(s)} · ${statusLabel(s.status)}`,
      onClick: () => onOpen(s),
      ...(reason ? { title: CHILD_UNREAD_HINT[reason] } : {}),
    }
  })
  return (
    <div ref={ref} className="flex shrink-0 self-center">
      <Menu open={menuOpen} onClose={() => setMenuOpen(false)} items={items} portal align="left">
        <button
          type="button"
          data-testid="strip-background-children"
          data-strip-background={sessions.length}
          data-waiting={waiting || undefined}
          data-clipped-hidden={hidden || undefined}
          aria-hidden={hidden || undefined}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
          title={`${hint}${waiting ? ' (há filha aguardando você)' : ''}${
            unreadCount > 0 ? ` (${unreadCount} com novidade que você não viu)` : ''
          } — clique para abrir a aba de uma delas`}
          className={cx(
            'focus-ring relative flex h-g6 items-center whitespace-nowrap rounded-control px-g2 text-caption numeric-tabular transition-colors duration-(--duration-fast) hover:bg-fill-hover hover:text-text active:bg-fill-active',
            waiting ? 'text-flag-attention in-data-[scheme=light]:text-text' : 'text-text-dim',
          )}
        >
          ↳ {sessions.length} em 2º plano
          {/* No Claro a atenção sai do texto e vai para o ponto âmbar (sobreposto,
              como o de novidade, para não mudar a largura do chip). */}
          {waiting && (
            <span
              data-testid="strip-background-attention"
              aria-hidden
              className="absolute left-0 top-g0h hidden size-g1 rounded-full bg-flag-attention-fill in-data-[scheme=light]:block"
            />
          )}
          {/* Sobreposto ao respiro do chip: com largura própria, a medição do
              "+N" mudaria a cada mensagem. */}
          {unreadCount > 0 && (
            <span
              data-testid="strip-background-unread"
              aria-hidden
              className="absolute right-0 top-g0h size-g1 rounded-full bg-accent"
            />
          )}
        </button>
      </Menu>
    </div>
  )
}
