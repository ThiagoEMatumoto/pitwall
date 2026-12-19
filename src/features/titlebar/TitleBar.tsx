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
import { UsageWidget, usageText, useUsageStatus } from './UsageWidget'

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

// Texto do chip "sua vez": no escuro, a bandeira misturada ao texto (amarelada);
// no Claro, a cor de texto, com o âmbar só no ponto e na tinta do fundo (a
// bandeira escura de texto puxava o chip para o oliva).
const FLAG_TEXT =
  'text-[color:color-mix(in_srgb,var(--color-flag-attention)_45%,var(--color-text))] in-data-[scheme=light]:text-text'
const FLAG_TINT = 'color-mix(in srgb, var(--color-flag-attention-fill) 14%, transparent)'

// A menor unidade do layout do Chromium: diferença menor que isso entre a borda
// dos controles e a do header é arredondamento, não sobreposição.
const LAYOUT_UNIT = 1 / 64

// Bordas (viewport) medidas com o chip inteiro à vista.
export interface ToolbarEdges {
  searchRight: number
  searchWidth: number
  // 1º item à vista do cluster da direita (o chip, quando há) e o último (os controles).
  clusterLeft: number
  clusterRight: number
  headerRight: number
}

// O cluster da direita cabe se não invade a busca nem empurra os controles da
// janela para fora do header.
export function clusterFits(e: ToolbarEdges): boolean {
  return e.clusterLeft >= e.searchRight && e.clusterRight <= e.headerRight + LAYOUT_UNIT
}

// O medidor de uso é o primeiro a sair: só fica se, com ele à vista, o cluster
// cabe e a busca mantém a largura que tem sem ele. Só clusterFits não basta: ele
// só falha com a busca já no mínimo, depois de ela perder o atalho.
export function usageFits(withUsage: ToolbarEdges, searchWidthWithout: number): boolean {
  return clusterFits(withUsage) && withUsage.searchWidth >= searchWidthWithout - LAYOUT_UNIT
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
  const usage = useUsageStatus()
  const fit = useToolbarFit(header, searchSlot, cluster, waitingCount, usageText(usage))

  // Esquerda e direita crescem por igual a partir da base 0: com folga a busca
  // fica no centro. Quando falta largura, só a busca encolhe (de 320 até 160px):
  // a esquerda guarda 192px (histórico + breadcrumb) e a direita nunca fica menor
  // que o conteúdo (sem min-w-0), com os controles da janela em shrink-0. Isso só
  // vale se o min-content da direita for a largura real dela: daí o nowrap do chip.
  // O header NÃO é @container: no Chromium 128 (Electron 32) container-type vira
  // containing block e stacking context, e o popover da fila (z-[1200]) ficaria
  // por baixo do conteúdo. Por isso os degraus do uso e do chip são medidos em JS,
  // e o único container é o slot da busca (o atalho sai abaixo de 200px).
  return (
    <header
      ref={setHeader}
      data-titlebar
      data-compact={fit.compact || undefined}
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
        {/* Um controle só: "N sua vez" pula para a próxima e a seta abre a lista. A
            seta não ganha texto próprio: um "Fila" somaria uns 40px e, a 900px com a
            sidebar aberta (header de 668px), o chip viraria ponto. */}
        {waitingCount > 0 && (
          <div
            data-testid="titlebar-attention"
            className={cx('flex h-g7 shrink-0 items-center rounded-control', FLAG_TEXT)}
            style={{ ...noDrag, background: FLAG_TINT }}
          >
            <AttentionChip
              count={waitingCount}
              compact={fit.compact}
              nextCombo={nextCombo}
              onClick={() => cycleAttention(queue, 1)}
            />
            <AttentionQueueButton queue={queue} />
          </div>
        )}
        <UsageWidget status={usage} hidden={!fit.usage} />
        <WindowControls maximized={maximized} />
      </div>
    </header>
  )
}

// "N sua vez": 1º segmento do controle da fila, com o número na toolbar larga; na
// estreita, só o ponto, com o número no nome acessível e no title. O nowrap não é
// estético: sem ele o min-content do chip é a maior palavra, a direita se declara
// ~34px menor do que ocupa e o chip (shrink-0, alinhado ao fim) transborda por cima
// da busca.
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
        'flex h-g7 shrink-0 items-center justify-center whitespace-nowrap rounded-l-control text-label font-semibold numeric-tabular transition-colors duration-(--duration-fast) hover:bg-[var(--color-fill-hover)] focus-ring',
        compact ? 'w-g7' : 'gap-g2 px-g2',
      )}
      style={noDrag}
    >
      <span aria-hidden="true" className="size-g2 shrink-0 rounded-full bg-flag-attention-fill" />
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

interface ToolbarFit {
  usage: boolean
  compact: boolean
}

// Sem o uso e com o chip inteiro: o 1º quadro de cada medição (e o estado antes de
// haver largura, no primeiro render e no jsdom).
const BARE: ToolbarFit = { usage: false, compact: false }

interface FitState extends ToolbarFit {
  key: string
  // 'with-usage': o uso à vista só para medir; 'done': decidido.
  step: 'with-usage' | 'done'
  searchWidthWithout: number
}

// Degraus da direita conforme a largura cai: (1) o medidor de uso sai inteiro;
// (2) a busca encolhe e, abaixo de 200px, perde o atalho (container query); (3) só
// com a busca no mínimo e o cluster ainda sem caber o chip vira ponto. Sem limiar
// fixo (as larguras do chip e do uso variam): a cada largura, contagem ou texto de
// uso novo, mede sem o uso e com o chip inteiro; se couber, mede de novo com o uso
// à vista. Tudo antes da pintura (setState em layout effect re-renderiza antes de
// pintar), então os quadros de medição nunca aparecem.
function useToolbarFit(
  header: HTMLElement | null,
  search: RefObject<HTMLElement | null>,
  cluster: RefObject<HTMLElement | null>,
  count: number,
  usageKey: string,
): ToolbarFit {
  const width = useElementWidth(header)
  const key = `${width}:${count}:${usageKey}`
  const [fit, setFit] = useState<FitState | null>(null)
  const current = fit?.key === key ? fit : null
  useLayoutEffect(() => {
    if (width === 0 || current?.step === 'done') return
    if (!header || !search.current || !cluster.current) return
    const edges = readEdges(header, search.current, cluster.current)
    if (!current) {
      const fits = clusterFits(edges)
      setFit({
        key,
        step: fits ? 'with-usage' : 'done',
        usage: fits,
        compact: !fits && count > 0,
        searchWidthWithout: edges.searchWidth,
      })
      return
    }
    setFit({ ...current, step: 'done', usage: usageFits(edges, current.searchWidthWithout) })
  }, [width, key, current, count, header, search, cluster])
  return current ?? BARE
}

function readEdges(header: HTMLElement, search: HTMLElement, cluster: HTMLElement): ToolbarEdges {
  // O uso escondido (hidden) não tem caixa: as bordas vêm dos itens à vista.
  const shown = Array.from(cluster.children).filter((c) => !(c as HTMLElement).hidden)
  const first = shown[0] ?? cluster
  const last = shown[shown.length - 1] ?? cluster
  const searchBox = search.getBoundingClientRect()
  return {
    searchRight: searchBox.right,
    searchWidth: searchBox.width,
    clusterLeft: first.getBoundingClientRect().left,
    clusterRight: last.getBoundingClientRect().right,
    headerRight: header.getBoundingClientRect().right,
  }
}

function useElementWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  // Layout effect: a 1ª largura chega antes da 1ª pintura, junto com os degraus.
  useLayoutEffect(() => {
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
