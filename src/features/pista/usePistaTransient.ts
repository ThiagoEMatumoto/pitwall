import { useEffect, type RefObject } from 'react'
import { CARD_MAIN_SELECTOR } from './PistaCard'
import { usePistaStore, type PistaContext } from './pista-store'

// Overlays portalizados (menu "⋯", menu de contexto, seletor): um clique neles não é
// "clicar fora" do Pista, mesmo estando fora da árvore do dock.
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"]'

// Em Projetos o Pista expandido cobre o rodapé do terminal: é transitório. Recolhe
// com Esc (o foco volta para quem o tinha antes de entrar no dock), ao escolher um
// card e ao clicar fora. Esc só conta com o foco no dock: no xterm ele é do PTY.
export function usePistaTransient(
  active: boolean,
  context: PistaContext,
  rootRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const root = rootRef.current
    if (!active || !root) return
    const collapse = () => void usePistaStore.getState().setExpanded(context, false)
    // Último foco fora do dock: para onde o Esc devolve.
    let origin: HTMLElement | null =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body &&
      !root.contains(document.activeElement)
        ? document.activeElement
        : null
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target
      if (t instanceof HTMLElement && !root.contains(t) && !t.closest(OVERLAY_SELECTOR)) origin = t
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      const from = document.activeElement
      collapse()
      if (origin?.isConnected) origin.focus()
      else if (from instanceof HTMLElement && root.contains(from)) from.blur()
    }
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target
      if (!(t instanceof Element) || root.contains(t) || t.closest(OVERLAY_SELECTOR)) return
      collapse()
    }
    // Depois do handler do card (React escuta na raiz do app, acima do dock): só
    // recolhe quando a escolha já foi feita.
    let timer: ReturnType<typeof setTimeout> | undefined
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(CARD_MAIN_SELECTOR)) {
        timer = setTimeout(collapse, 0)
      }
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('pointerdown', onPointerDown, true)
    root.addEventListener('keydown', onKeyDown)
    root.addEventListener('click', onClick)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('pointerdown', onPointerDown, true)
      root.removeEventListener('keydown', onKeyDown)
      root.removeEventListener('click', onClick)
      if (timer) clearTimeout(timer)
    }
  }, [active, context, rootRef])
}
