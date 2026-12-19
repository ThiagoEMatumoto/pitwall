import { useEffect, type CSSProperties, type ReactNode } from 'react'
import { PanelLeftClose, PanelLeftOpen, Settings } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { ApexDot, PitwallLogo, type PitwallLogoState } from '@/features/brand'
import { cx } from '@/features/brand/cx'
import { openRoomFromNav } from '@/features/feature-room/open-room-entry'
import { GpuSoftwareIndicator } from '@/features/settings/GpuSoftwareIndicator'
import { attentionCount } from '@/features/session-switcher/attention-queue'
import { useAttentionQueue } from '@/features/session-switcher/useAttentionQueue'
import { useWaitingCount } from '@/features/session-switcher/useWaitingCount'
import { useAppStore } from '@/store/appStore'
import { AREA_SECTIONS, type AreaDef } from './areas'
import { useShellSidebarStore } from './sidebar-store'

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

// Estado do símbolo reflete a fila de "sua vez": 3+ vira fila, 1-2 box aberto,
// 0 mostra o muro em pista (sem parada).
export function logoState(waiting: number): PitwallLogoState {
  if (waiting >= 3) return 'fila'
  if (waiting >= 1) return 'box-aberto'
  return 'em-pista'
}

interface Props {
  onOpenSettings: () => void
  temporary?: { collapsed: boolean; toggle: () => void }
}

export function Sidebar({ onOpenSettings, temporary }: Props) {
  const area = useAppStore((s) => s.area)
  const setArea = useAppStore((s) => s.setArea)
  const savedCollapsed = useShellSidebarStore((s) => s.collapsed)
  const toggleSaved = useShellSidebarStore((s) => s.toggle)
  const collapsed = temporary?.collapsed ?? savedCollapsed
  const toggle = temporary?.toggle ?? toggleSaved
  const waitingCount = useWaitingCount()
  // O mesmo "N sua vez" da toolbar (a fila do Alt+A inteira): a Room é onde ele se resolve.
  const needsYou = attentionCount(useAttentionQueue())

  useEffect(() => {
    void useShellSidebarStore.getState().load()
  }, [])

  const itemLabel = (a: AreaDef): string =>
    a.id === 'projects' && waitingCount > 0
      ? `${a.label} · ${waitingCount} aguardando você`
      : a.id === 'room' && needsYou > 0
        ? `${a.label} · ${needsYou} precisa de você`
        : a.label

  // Atenção no shell tem um matiz só (flag-attention-fill, o âmbar do "N sua vez"),
  // com o texto do badge em on-flag-attention.
  const badgeFor = (a: AreaDef): ReactNode => {
    if (a.id === 'projects' && waitingCount > 0)
      return (
        // Estático: o pulso do Ápice oscila a opacidade (0.75–1), e o âmbar saía
        // desbotado (#C89D40 no Claro). O ponto fica cheio, como os outros do shell.
        <ApexDot
          size={7}
          active={false}
          className={collapsed ? 'absolute right-g1 top-g1' : 'ml-auto'}
          color="var(--color-flag-attention-fill)"
          title={`${waitingCount} aguardando você`}
        />
      )
    if (a.id === 'room' && needsYou > 0)
      return (
        <span
          data-testid="rail-room-badge"
          aria-hidden="true"
          className={cx(
            'flex h-g4 min-w-g4 items-center justify-center rounded-full bg-flag-attention-fill px-g1 text-caption font-bold numeric-tabular text-on-flag-attention',
            // Dentro do botão: a -g1 ele passava 4px da lista e a rolagem horizontal
            // aparecia como uma pílula solta acima das Configurações.
            collapsed ? 'absolute right-g1 top-g1' : 'ml-auto',
          )}
        >
          {needsYou}
        </span>
      )
    return null
  }

  return (
    <nav
      aria-label="Navegação"
      data-testid="shell-sidebar"
      data-collapsed={collapsed || undefined}
      className={cx(
        'flex h-full shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface)] px-g2 pb-g3',
        collapsed ? 'w-g16' : 'w-sidebar',
      )}
    >
      {/* Faixa do logo: alinhada com a toolbar e região de arrastar a janela. */}
      <div
        // Recolhida sobram 48px: logo 16 + vão 4 + botão 28, sem padding.
        className={cx('flex h-g12 shrink-0 items-center', collapsed ? 'gap-g1' : 'gap-g2 px-g1')}
        style={drag}
      >
        <PitwallLogo state={logoState(needsYou)} size={16} title="Pitwall" />
        {!collapsed && (
          <span className="font-display text-ui font-extrabold tracking-[0.16em] [font-stretch:125%]">
            PITWALL
          </span>
        )}
        <button
          type="button"
          data-testid="sidebar-collapse"
          onClick={() => void toggle()}
          aria-label={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
          style={noDrag}
          className="ml-auto flex h-g7 w-g7 shrink-0 items-center justify-center rounded-control text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] hover:text-[var(--color-text)] focus-ring"
        >
          <Icon as={collapsed ? PanelLeftOpen : PanelLeftClose} size={16} />
        </button>
      </div>

      {/* overflow-x-hidden: com overflow-y-auto o x vira auto, e qualquer badge que
          escape do botão vira uma barra de rolagem horizontal. */}
      <div
        data-testid="sidebar-scroll"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        {AREA_SECTIONS.map((section, i) => (
          <section
            key={section.id}
            aria-label={section.label}
            data-testid={`sidebar-section-${section.id}`}
          >
            {collapsed ? (
              i > 0 && (
                <div role="separator" className="mx-g2 my-g2 h-px bg-[var(--color-border)]" />
              )
            ) : (
              // Rótulo de grupo: o único caps da UI (assinatura), sem a fonte display.
              <p
                data-testid={`sidebar-section-label-${section.id}`}
                className={cx(
                  'px-g2 pb-g1 text-caption font-semibold uppercase tracking-caps text-text-dim',
                  i === 0 ? 'pt-g2' : 'pt-g5',
                )}
              >
                {section.label}
              </p>
            )}
            <ul className="flex flex-col">
              {section.areas.map((a) => {
                const active = a.id === area
                const label = itemLabel(a)
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      data-testid={`rail-${a.id}`}
                      onClick={() => (a.id === 'room' ? openRoomFromNav() : setArea(a.id))}
                      // Sem isto, o texto do badge vira o nome do botão e o "Room" some.
                      aria-label={label}
                      aria-current={active ? 'page' : undefined}
                      // Sempre presente: além do tooltip recolhida, o driver de e2e acha a área pelo title.
                      title={label}
                      className={cx(
                        'relative flex h-g8 w-full items-center gap-g2 rounded-control text-ui font-medium transition-colors duration-(--duration-fast) focus-ring',
                        collapsed ? 'justify-center' : 'px-g2',
                        // Ativo: só o preenchimento e o ícone em accent, sem barra.
                        active
                          ? 'bg-fill-active text-text'
                          : 'text-text-dim hover:bg-fill-hover hover:text-text',
                      )}
                    >
                      <Icon
                        as={a.icon}
                        size={16}
                        className={cx('shrink-0', active && 'text-accent')}
                      />
                      {!collapsed && <span className="min-w-0 truncate">{a.label}</span>}
                      {badgeFor(a)}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>

      <div
        className={cx(
          'flex shrink-0 flex-col gap-g1 border-t border-[var(--color-border)] pt-g2',
          collapsed ? 'items-center' : 'items-start',
        )}
      >
        <GpuSoftwareIndicator />
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Configurações"
          title="Configurações"
          className={cx(
            'flex h-g8 w-full items-center gap-g2 rounded-control text-ui font-medium text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] hover:text-[var(--color-text)] focus-ring',
            collapsed ? 'justify-center' : 'px-g2',
          )}
        >
          <Icon as={Settings} size={16} className="shrink-0" />
          {!collapsed && <span>Configurações</span>}
        </button>
      </div>
    </nav>
  )
}
