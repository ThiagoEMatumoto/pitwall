import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { cx } from '@/features/brand/cx'
import { windowApi } from '@/lib/ipc'
import { attentionCount } from '@/features/session-switcher/attention-queue'
import { AttentionQueueButton } from '@/features/session-switcher/AttentionPopover'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import { cycleAttention, useAttentionQueue } from '@/features/session-switcher/useAttentionQueue'
import { formatCombo, resolveCombo } from '@/lib/keybindings'
import { useKeybindingsStore } from '@/lib/keybindings-store'
import { selectLiveSessionsCore } from '@/store/live-session-selectors'
import { useAppStore } from '@/store/appStore'
import { areaLabel } from '@/app/areas'
import { goBackArea, goForwardArea, useAreaHistoryNav } from '@/app/area-history'
import { UsageWidget } from './UsageWidget'

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

// Texto do chip "sua vez": a bandeira pura é ilegível sobre fundo claro; misturada
// ao texto do tema fica amarelada no escuro e escura no claro.
const FLAG_TEXT = 'color-mix(in srgb, var(--color-flag-attention) 45%, var(--color-text))'

// A sessão em foco na área de projetos: vem do AppShell, que é quem sabe a aba
// ativa do dockview.
export interface ProjectFocus {
  projectName: string | null
  sessionId: string | null
  // Quando a sessão não está entre as vivas (aba dormindo): o título do store.
  sessionTitle: string | null
}

interface Props {
  onOpenPalette: () => void
  projectFocus?: ProjectFocus | null
}

export function TitleBar({ onOpenPalette, projectFocus }: Props) {
  const maximized = useMaximized()
  const queue = useAttentionQueue()
  const waitingCount = attentionCount(queue)
  const overrides = useKeybindingsStore((s) => s.overrides)
  const nextCombo = formatCombo(resolveCombo('attention.next', overrides))
  const paletteCombo = formatCombo(resolveCombo('palette.toggle', overrides))

  // Esquerda e direita crescem por igual a partir da mesma base: com folga a busca
  // fica no centro. A direita nunca encolhe abaixo do conteúdo (sem min-w-0), então
  // quem cede é a busca (flex-shrink 3) e, bem menos, o breadcrumb.
  // O header NÃO é @container: no Chromium 128 (Electron 32) container-type vira
  // containing block e stacking context, e o popover da fila (z-[1200]) ficaria
  // por baixo do conteúdo. Containers só nos slots folha (busca e uso).
  return (
    <header
      data-titlebar
      className="flex h-g12 shrink-0 items-center gap-g3 border-b border-[var(--color-border)] pl-g3 select-none"
      style={drag}
      onDoubleClick={() => void windowApi.toggleMaximize()}
    >
      <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-g2">
        <HistoryNav />
        <Breadcrumb projectFocus={projectFocus ?? null} />
      </div>

      <div className="@container/search flex min-w-g8 flex-[0_3_25rem] justify-center">
        <button
          type="button"
          data-testid="titlebar-search"
          onClick={onOpenPalette}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label={`Buscar ações, projetos, repos (${paletteCombo})`}
          style={noDrag}
          className="flex h-g8 w-full items-center gap-g2 rounded-card border border-[var(--color-border)] bg-[var(--color-fill-hover)] pl-g3 pr-g1 text-ui text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-active)] hover:text-[var(--color-text)] focus-ring @max-[15rem]/search:w-auto @max-[6rem]/search:pl-g2 @max-[6rem]/search:pr-g2"
        >
          <Icon as={Search} size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left @max-[15rem]/search:hidden">
            Buscar ações, projetos, repos…
          </span>
          <kbd className="shrink-0 rounded-control border border-[var(--color-border)] px-g1 font-mono text-caption text-[var(--color-text-dim)] @max-[6rem]/search:hidden">
            {paletteCombo}
          </kbd>
        </button>
      </div>

      <div
        data-testid="titlebar-trailing"
        className="flex flex-[1_1_10rem] items-center justify-end gap-g2 self-stretch"
      >
        {waitingCount > 0 && (
          <button
            type="button"
            data-testid="titlebar-attention-badge"
            onClick={() => cycleAttention(queue, 1)}
            onDoubleClick={(e) => e.stopPropagation()}
            className="flex h-g7 shrink-0 items-center gap-g2 rounded-control px-g2 text-label font-semibold tabular-nums transition-[filter] duration-(--duration-fast) hover:brightness-110 focus-ring"
            style={{
              ...noDrag,
              background: 'color-mix(in srgb, var(--color-flag-attention) 14%, transparent)',
              color: FLAG_TEXT,
            }}
            title={`${waitingCount} sessão(ões) esperando você. Pular para a próxima (${nextCombo})`}
          >
            <span
              aria-hidden="true"
              className="h-g2 w-g2 rounded-full"
              style={{ background: 'var(--color-flag-attention)' }}
            />
            {waitingCount} sua vez
          </button>
        )}
        <div style={noDrag} className="flex shrink-0 items-center">
          <AttentionQueueButton queue={queue} />
        </div>
        {/* Filho direto: é o único item da direita que encolhe (perde o texto). */}
        <UsageWidget />
        <WindowControls maximized={maximized} />
      </div>
    </header>
  )
}

// Sem o shell (primeiro uso, WelcomeDialog): só arrastar e os controles da janela.
export function MinimalTitleBar() {
  const maximized = useMaximized()
  return (
    <header
      data-titlebar
      className="flex h-g12 shrink-0 items-center justify-end border-b border-[var(--color-border)] select-none"
      style={drag}
      onDoubleClick={() => void windowApi.toggleMaximize()}
    >
      <WindowControls maximized={maximized} />
    </header>
  )
}

function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    void windowApi.isMaximized().then(setMaximized)
    return windowApi.onMaximizeChange(setMaximized)
  }, [])
  return maximized
}

function HistoryNav() {
  const { canBack, canForward } = useAreaHistoryNav()
  return (
    <div
      className="flex shrink-0 items-center"
      style={noDrag}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <NavButton testId="titlebar-back" label="Voltar" disabled={!canBack} onClick={goBackArea}>
        <Icon as={ChevronLeft} size={16} />
      </NavButton>
      <NavButton
        testId="titlebar-forward"
        label="Avançar"
        disabled={!canForward}
        onClick={goForwardArea}
      >
        <Icon as={ChevronRight} size={16} />
      </NavButton>
    </div>
  )
}

function NavButton({
  testId,
  label,
  disabled,
  onClick,
  children,
}: {
  testId: string
  label: string
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-g7 w-g7 items-center justify-center rounded-control text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) enabled:hover:bg-[var(--color-fill-hover)] enabled:hover:text-[var(--color-text)] disabled:opacity-40 focus-ring"
    >
      {children}
    </button>
  )
}

function Breadcrumb({ projectFocus }: { projectFocus: ProjectFocus | null }) {
  const area = useAppStore((s) => s.area)
  const sessionId = area === 'projects' ? (projectFocus?.sessionId ?? null) : null
  // Só o rótulo (string): assinar a lista de sessões re-renderizaria a toolbar a
  // cada tick de qualquer sessão.
  const sessionLabel = useAppStore((s) => {
    if (!sessionId) return null
    const live = selectLiveSessionsCore(s).find((l) => l.id === sessionId)
    return live ? liveSessionLabel(live) : null
  })
  const parts = [areaLabel(area)]
  if (area === 'projects') {
    if (projectFocus?.projectName) parts.push(projectFocus.projectName)
    const session = sessionLabel ?? projectFocus?.sessionTitle
    if (session) parts.push(session)
  }
  return (
    <nav
      aria-label="Local"
      data-testid="titlebar-breadcrumb"
      className="flex min-w-0 items-center gap-g1 overflow-hidden text-body"
    >
      {parts.map((part, i) => {
        const last = i === parts.length - 1
        // A sessão (última) cede quase tudo; área e projeto só truncam quando ela
        // já não basta.
        return (
          <span
            key={`${i}-${part}`}
            className={cx('flex min-w-0 items-center gap-g1', !last && 'shrink-[0.2]')}
          >
            {i > 0 && (
              <span aria-hidden="true" className="text-[var(--color-text-dim)]">
                /
              </span>
            )}
            <span
              aria-current={last ? 'location' : undefined}
              className={cx(
                'truncate',
                last ? 'font-semibold text-[var(--color-text)]' : 'text-[var(--color-text-dim)]',
              )}
            >
              {part}
            </span>
          </span>
        )
      })}
    </nav>
  )
}

function WindowControls({ maximized }: { maximized: boolean }) {
  return (
    <div
      className="flex h-full shrink-0 items-center"
      style={noDrag}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <ControlButton label="Minimizar" onClick={() => void windowApi.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <rect x="1" y="4.5" width="8" height="1" fill="currentColor" />
        </svg>
      </ControlButton>

      <ControlButton
        label={maximized ? 'Restaurar' : 'Maximizar'}
        onClick={() => void windowApi.toggleMaximize()}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <rect
              x="2.5"
              y="1"
              width="6.5"
              height="6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
            />
            <rect
              x="1"
              y="2.5"
              width="6.5"
              height="6.5"
              fill="var(--color-surface)"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
            <rect
              x="1"
              y="1"
              width="8"
              height="8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        )}
      </ControlButton>

      <ControlButton label="Fechar" danger onClick={() => void windowApi.close()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      </ControlButton>
    </div>
  )
}

function ControlButton({
  label,
  onClick,
  children,
  danger,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  danger?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      style={noDrag}
      className={cx(
        'flex h-full w-g12 items-center justify-center text-[var(--color-text-dim)] transition-colors duration-(--duration-fast)',
        danger
          ? 'hover:bg-[var(--color-danger)] hover:text-[var(--color-bg)]'
          : 'hover:bg-[var(--color-fill-active)] hover:text-[var(--color-text)]',
      )}
    >
      {children}
    </button>
  )
}
