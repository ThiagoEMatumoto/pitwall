import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from '@/features/brand/cx'
import { computeMenuPlacement, type MenuPlacement } from '../menu-placement'
import { focusableIn } from './focusable'
import { closestModal, LayerProvider, useCreateLayer } from './layer'
import { Surface } from './Surface'

export interface PopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: RefObject<HTMLElement | null>
  align?: 'start' | 'end'
  children: ReactNode
  className?: string
  'aria-label'?: string
}

export function Popover(props: PopoverProps) {
  if (!props.open) return null
  return createPortal(<PopoverPanel {...props} />, document.body)
}

// A animação de entrada parte de cima quando abre abaixo do anchor, e vice-versa.
function placementStyle(placement: MenuPlacement | null): CSSProperties {
  if (!placement) return { left: 0, top: 0, visibility: 'hidden' }
  const style: CSSProperties & { '--popover-offset-y': string } = {
    left: placement.left,
    ...(placement.top != null ? { top: placement.top } : { bottom: placement.bottom }),
    maxHeight: placement.maxHeight,
    '--popover-offset-y': placement.side === 'below' ? '-4px' : '4px',
  }
  return style
}

function PopoverPanel({
  onOpenChange,
  anchorRef,
  align = 'start',
  children,
  className,
  'aria-label': ariaLabel,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const layer = useCreateLayer(panelRef, false)
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const focusedOnOpen = useRef(false)

  // Mesma medição do Menu portalizado: o painel nasce invisível em 0,0, mede a
  // altura natural e só então é posicionado (layout effect → sem flash).
  const updatePlacement = useCallback(() => {
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (!anchor || !panel) return
    setPlacement(
      computeMenuPlacement({
        rect: anchor.getBoundingClientRect(),
        menuH: panel.scrollHeight,
        menuW: panel.offsetWidth,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
        align: align === 'end' ? 'right' : 'left',
      }),
    )
  }, [anchorRef, align])

  useLayoutEffect(() => {
    updatePlacement()
    // capture: rolagem de qualquer ancestral do anchor também desloca o anchor;
    // a rolagem do próprio conteúdo do popover não.
    const onScroll = (e: Event) => {
      if (!panelRef.current?.contains(e.target as Node)) updatePlacement()
    }
    window.addEventListener('resize', updatePlacement)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', updatePlacement)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [updatePlacement])

  // Só depois de posicionado: antes disso o painel está visibility:hidden e o
  // browser recusa o focus().
  useEffect(() => {
    const panel = panelRef.current
    if (!placement || !panel || focusedOnOpen.current) return
    focusedOnOpen.current = true
    ;(focusableIn(panel)[0] ?? panel).focus()
  }, [placement])

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node
      if (anchorRef.current?.contains(target)) return
      // Camada, não DOM: clicar num portal aberto de dentro (Menu) não é clicar fora.
      if (layer.contains(target)) return
      onOpenChange(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Consome o Esc: um Sheet/Dialog por baixo não deve fechar junto.
      e.preventDefault()
      onOpenChange(false)
      anchorRef.current?.focus()
    }
    document.addEventListener('mousedown', onMouseDown)
    // Captura na window: roda antes do onKeyDown do Sheet, que pela árvore React
    // também recebe o Esc vindo deste painel portalizado.
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [anchorRef, onOpenChange, layer])

  // Foco saindo da camada (painel ou portal registrado) fecha. Sem camada modal por
  // baixo, relatedTarget nulo (troca de app, foco no body) mantém aberto.
  // Dentro de um Sheet, o foco que escaparia para trás do overlay volta ao anchor:
  // uma armadilha de focusin no document do Sheet roubaria o foco de portais legados
  // não registrados (Menu antigo em Sheets), e o Popover conhece o próprio trigger.
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const modal = closestModal(layer)
    const inside = (node: Node | null) =>
      !!node && (layer.contains(node) || !!anchorRef.current?.contains(node))

    function closeToAnchor() {
      onOpenChange(false)
      anchorRef.current?.focus()
    }

    function onFocusOut(e: FocusEvent) {
      if (!layer.contains(e.target as Node)) return
      const next = e.relatedTarget as Node | null
      if (inside(next) || (!next && !modal)) return
      // Veredito depois do commit: o autoFocus de um portal filho (busca de um menu)
      // roda antes de o portal se registrar na camada.
      queueMicrotask(() => {
        if (!panelRef.current || inside(next)) return
        if (!modal || (next && modal.contains(next))) return onOpenChange(false)
        // Nulo com a janela sem foco é troca de app, não fuga do Sheet.
        if (!next && !document.hasFocus()) return
        closeToAnchor()
      })
    }

    // Tab na borda dentro de um Sheet: o próximo da tabulação fica fora do painel
    // (depois do portal ou fora do documento), então fecha e volta ao trigger.
    function onTabAtEdge(e: KeyboardEvent) {
      if (e.key !== 'Tab' || e.defaultPrevented || !modal || !panel) return
      const items = focusableIn(panel)
      const active = document.activeElement
      const atEdge =
        items.length === 0 ||
        (e.shiftKey ? active === items[0] || active === panel : active === items.at(-1))
      if (!atEdge) return
      e.preventDefault()
      closeToAnchor()
    }

    document.addEventListener('focusout', onFocusOut)
    panel.addEventListener('keydown', onTabAtEdge)
    return () => {
      document.removeEventListener('focusout', onFocusOut)
      panel.removeEventListener('keydown', onTabAtEdge)
    }
  }, [anchorRef, onOpenChange, layer])

  return (
    <LayerProvider layer={layer}>
      <Surface
        ref={panelRef}
        material="floating"
        radius="card"
        elevation={3}
        role="dialog"
        aria-label={ariaLabel}
        tabIndex={-1}
        style={placementStyle(placement)}
        className={cx(
          'fixed z-[1010] overflow-x-hidden overflow-y-auto outline-none',
          placement && 'animate-popover-in',
          className,
        )}
      >
        {children}
      </Surface>
    </LayerProvider>
  )
}
