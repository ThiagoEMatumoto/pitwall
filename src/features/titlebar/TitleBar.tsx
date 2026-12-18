import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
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

// A menor unidade do layout do Chromium: diferença menor que isso entre a borda
// dos controles e a do header é arredondamento, não sobreposição.
const LAYOUT_UNIT = 1 / 64

// Bordas (viewport) medidas com o chip inteiro à vista.
export interface ToolbarEdges {
  searchRight: number
  // 1º item do cluster da direita (o chip, quando há) e o último (os controles).
  clusterLeft: number
  clusterRight: number
  headerRight: number
}

// O cluster da direita cabe se não invade a busca nem empurra os controles da
// janela para fora do header.
export function clusterFits(e: ToolbarEdges): boolean {
  return e.clusterLeft >= e.searchRight && e.clusterRight <= e.headerRight + LAYOUT_UNIT
}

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
  const [header, setHeader] = useState<HTMLElement | null>(null)
  const searchSlot = useRef<HTMLDivElement>(null)
  const cluster = useRef<HTMLDivElement>(null)
  const compact = useCompactChip(header, searchSlot, cluster, waitingCount)

  // Esquerda e direita crescem por igual a partir da base 0: com folga a busca
  // fica no centro. Quando falta largura, só a busca encolhe (de 320 até 160px):
  // a esquerda guarda 192px (histórico + breadcrumb) e a direita nunca fica menor
  // que o conteúdo (sem min-w-0), com os controles da janela em shrink-0. Isso só
  // vale se o min-content da direita for a largura real dela: daí o nowrap do chip.
  // O header NÃO é @container: no Chromium 128 (Electron 32) container-type vira
  // containing block e stacking context, e o popover da fila (z-[1200]) ficaria
  // por baixo do conteúdo. Por isso o degrau do chip é medido em JS, e os
  // containers ficam só nos slots folha (busca e uso).
  return (
    <header
      ref={setHeader}
      data-titlebar
      data-compact={compact || undefined}
      className="flex h-g12 shrink-0 items-center gap-g3 border-b border-[var(--color-border)] pl-g3 select-none"
      style={drag}
      onDoubleClick={() => void windowApi.toggleMaximize()}
    >
      <div className="flex min-w-g48 flex-1 items-center gap-g2">
        <HistoryNav />
        <Breadcrumb projectFocus={projectFocus ?? null} />
      </div>

      <div
        ref={searchSlot}
        className="@container/search flex w-g80 min-w-g40 flex-initial justify-center"
      >
        <button
          type="button"
          data-testid="titlebar-search"
          onClick={onOpenPalette}
          onDoubleClick={(e) => e.stopPropagation()}
          aria-label={`Buscar ações, projetos, repos (${paletteCombo})`}
          title={`Buscar ações, projetos, repos (${paletteCombo})`}
          style={noDrag}
          className="flex h-g8 w-full items-center gap-g2 rounded-card border border-[var(--color-border)] bg-[var(--color-fill-hover)] pl-g3 pr-g1 text-ui text-[var(--color-text-dim)] transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-active)] hover:text-[var(--color-text)] focus-ring @max-[200px]/search:pr-g3"
        >
          <Icon as={Search} size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">Buscar ações, projetos, repos…</span>
          <kbd className="shrink-0 rounded-control border border-[var(--color-border)] px-g1 font-mono text-caption text-[var(--color-text-dim)] @max-[200px]/search:hidden">
            {paletteCombo}
          </kbd>
        </button>
      </div>

      <div
        ref={cluster}
        data-testid="titlebar-trailing"
        className="flex flex-1 items-center justify-end gap-g2 self-stretch"
      >
        {waitingCount > 0 && (
          <AttentionChip
            count={waitingCount}
            compact={compact}
            nextCombo={nextCombo}
            onClick={() => cycleAttention(queue, 1)}
          />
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

// "N sua vez": chip com o número na toolbar larga; na estreita, só o ponto, com o
// número no nome acessível e no title. O nowrap não é estético: sem ele o
// min-content do chip é a maior palavra, a direita se declara ~34px menor do que
// ocupa e o chip (shrink-0, alinhado ao fim) transborda por cima da busca.
export function AttentionChip({
  count,
  compact,
  nextCombo,
  onClick,
}: {
  count: number
  compact: boolean
  nextCombo: string
  onClick: () => void
}) {
  const label = `${count} sua vez`
  const hint = `Pular para a próxima (${nextCombo})`
  return (
    <button
      type="button"
      data-testid="titlebar-attention-badge"
      data-compact={compact || undefined}
      onClick={onClick}
      onDoubleClick={(e) => e.stopPropagation()}
      aria-label={compact ? label : undefined}
      title={compact ? `${label}. ${hint}` : `${count} sessão(ões) esperando você. ${hint}`}
      className={cx(
        'flex h-g7 shrink-0 items-center justify-center whitespace-nowrap rounded-control text-label font-semibold tabular-nums transition-[filter,background-color] duration-(--duration-fast) focus-ring',
        compact ? 'w-g7 hover:bg-[var(--color-fill-hover)]' : 'gap-g2 px-g2 hover:brightness-110',
      )}
      style={{
        ...noDrag,
        background: compact
          ? undefined
          : 'color-mix(in srgb, var(--color-flag-attention) 14%, transparent)',
        color: FLAG_TEXT,
      }}
    >
      <span
        aria-hidden="true"
        className="size-g2 shrink-0 rounded-full"
        style={{ background: 'var(--color-flag-attention)' }}
      />
      {!compact && label}
    </button>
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

// O chip vira ponto só quando inteiro ele não cabe: a busca já encolheu até o
// mínimo e, ainda assim, a direita invadiria a busca ou empurraria os controles
// da janela. Sem limiar fixo (a largura do chip, da fila e do uso varia): a cada
// largura ou contagem nova o chip volta inteiro, é medido antes da pintura e, se
// não couber, vira ponto no mesmo quadro (setState em layout effect re-renderiza
// antes de pintar).
function useCompactChip(
  header: HTMLElement | null,
  search: RefObject<HTMLElement | null>,
  cluster: RefObject<HTMLElement | null>,
  count: number,
): boolean {
  const width = useElementWidth(header)
  const key = `${width}:${count}`
  const [decision, setDecision] = useState({ key: '', compact: false })
  // 0 = ainda não medido (primeiro render, jsdom): fica o chip inteiro.
  const measurable = width > 0 && count > 0
  useLayoutEffect(() => {
    if (!measurable || decision.key === key) return
    if (!header || !search.current || !cluster.current) return
    const fits = clusterFits(readEdges(header, search.current, cluster.current))
    setDecision({ key, compact: !fits })
  }, [measurable, key, decision.key, header, search, cluster])
  return measurable && decision.key === key && decision.compact
}

function readEdges(header: HTMLElement, search: HTMLElement, cluster: HTMLElement): ToolbarEdges {
  const first = cluster.firstElementChild ?? cluster
  const last = cluster.lastElementChild ?? cluster
  return {
    searchRight: search.getBoundingClientRect().right,
    clusterLeft: first.getBoundingClientRect().left,
    clusterRight: last.getBoundingClientRect().right,
    headerRight: header.getBoundingClientRect().right,
  }
}

function useElementWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!el) return
    const measure = () => setWidth(el.getBoundingClientRect().width)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return width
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
  // Só o último segmento fica à vista; o caminho inteiro vai para o title e, para
  // leitor de tela, os anteriores seguem no texto (sr-only).
  const current = parts[parts.length - 1]
  const before = parts.slice(0, -1)
  return (
    <nav
      aria-label="Local"
      data-testid="titlebar-breadcrumb"
      title={parts.join(' / ')}
      className="flex min-w-0 items-center overflow-hidden text-body"
    >
      {before.length > 0 && <span className="sr-only">{`${before.join(' / ')} / `}</span>}
      <span aria-current="location" className="truncate font-semibold text-[var(--color-text)]">
        {current}
      </span>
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
