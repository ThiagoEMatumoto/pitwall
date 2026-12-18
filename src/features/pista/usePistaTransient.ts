import { useEffect, type RefObject } from 'react'
import {
  collapsePistaReturningFocus,
  notePistaFocusOrigin,
  usePistaStore,
  type PistaContext,
} from './pista-store'

// Overlays portalizados (menu "⋯", menu de contexto, seletor): um clique neles não é
// "clicar fora" do Pista, mesmo estando fora da árvore do dock.
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"]'

// Em Projetos o Pista expandido cobre o rodapé do terminal: é transitório. Recolhe
// com Esc (o foco volta para quem o tinha antes de entrar no dock) e ao clicar fora.
// Escolher um card recolhe no próprio onOpen do card (PistaDock), não aqui. Esc só
// conta com o foco no dock: no xterm ele é do PTY.
export function usePistaTransient(
  active: boolean,
  context: PistaContext,
  rootRef: RefObject<HTMLElement | null>,
): void {
  // O rastreador da origem do foco (pista-store) roda sempre, não só com o dock
  // aberto: no Ctrl+J o foco já está no 1º card quando o dock termina de abrir.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target
      if (t instanceof HTMLElement && !rootRef.current?.contains(t) && !t.closest(OVERLAY_SELECTOR))
        notePistaFocusOrigin(t)
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [rootRef])

  useEffect(() => {
    const root = rootRef.current
    if (!active || !root) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      collapsePistaReturningFocus(context, root)
    }
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target
      if (!(t instanceof Element) || root.contains(t) || t.closest(OVERLAY_SELECTOR)) return
      void usePistaStore.getState().setExpanded(context, false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    root.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      root.removeEventListener('keydown', onKeyDown)
    }
  }, [active, context, rootRef])
}
