import { useState } from 'react'
import { Menu, type MenuItem } from '@/components/ui/Menu'
import { CHILD_UNREAD_HINT, useChildActivityStore } from '@/features/handoffs/child-activity-store'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { statusLabel } from './pista-status'

// Filhas vivas sem aba de uma mãe (ou órfãs): um chip agregado que lista e abre.
// Fora do [data-strip-chip] de propósito: a medição do "+N" de overflow indexa
// os cards pela posição na lista de sessões. A medição dele é a do
// [data-strip-background], que leva o nº de filhas.
export function BackgroundChildrenChip({
  sessions,
  hint,
  motherIndex,
  motherHidden = false,
  onOpen,
}: {
  sessions: LiveSessionCore[]
  hint: string
  // Posição do card da mãe entre os [data-strip-chip]; ausente no grupo sem mãe.
  motherIndex?: number
  motherHidden?: boolean
  onOpen: (child: LiveSessionCore) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const waiting = sessions.some((s) => s.status === 'waiting')
  // Some junto com o card da mãe: sem ela ao lado o "↳" fica solto. Com filha
  // aguardando ele fica — escondido, nada no Pista apontaria para ela.
  const hidden = motherHidden && !waiting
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
    <div className="flex shrink-0 self-center">
      <Menu open={menuOpen} onClose={() => setMenuOpen(false)} items={items} portal align="left">
        <button
          type="button"
          data-testid="strip-background-children"
          data-strip-background={sessions.length}
          data-strip-mother-index={motherIndex}
          data-waiting={waiting || undefined}
          data-clipped-hidden={hidden || undefined}
          aria-hidden={hidden || undefined}
          style={hidden ? { visibility: 'hidden' } : undefined}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
          title={`${hint}${waiting ? ' (há filha aguardando você)' : ''}${
            unreadCount > 0 ? ` (${unreadCount} com novidade que você não viu)` : ''
          } — clique para abrir a aba de uma delas`}
          className={`relative flex h-g6 items-center whitespace-nowrap rounded-card px-g2 text-caption transition hover:bg-fill-hover hover:text-text ${
            waiting ? 'text-flag-attention' : 'text-text-dim'
          }`}
        >
          ↳ {sessions.length} em 2º plano
          {/* Sobreposto ao respiro do chip: com largura própria, a medição do
              "+N" de overflow mudaria a cada mensagem. */}
          {unreadCount > 0 && (
            <span
              data-testid="strip-background-unread"
              aria-hidden
              className="absolute right-0 top-0.5 size-1.5 rounded-full bg-accent"
            />
          )}
        </button>
      </Menu>
    </div>
  )
}
