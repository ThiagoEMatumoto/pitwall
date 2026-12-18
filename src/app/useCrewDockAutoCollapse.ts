import { useEffect, useRef } from 'react'
import { useCrewDockStore } from '@/features/handoffs/crew-dock-store'

// Abaixo disto a linha de conteúdo não comporta a Equipe aberta ao lado da área
// (a 900px de janela com a sidebar aberta, a linha tem 668px).
export const CREW_DOCK_COLLAPSE_BELOW = 720

// Só o cruzamento para baixo conta. O primeiro valor medido (prev null) conta como
// vindo de cima: abrir o app já estreito também recolhe.
export function crossedBelow(prevWidth: number | null, width: number): boolean {
  if (width >= CREW_DOCK_COLLAPSE_BELOW) return false
  return prevWidth === null || prevWidth >= CREW_DOCK_COLLAPSE_BELOW
}

// Mede a linha inteira (área + Equipe), não a área sozinha: abrir a Equipe não
// muda a medida, então reabrir com a linha estreita não recolhe de novo. A escolha
// do usuário vale até a linha alargar e estreitar outra vez.
export function useCrewDockAutoCollapse(row: HTMLElement | null): void {
  const prevWidth = useRef<number | null>(null)
  useEffect(() => {
    if (!row || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width ?? 0
      // Linha sem caixa (escondida): não é medida de largura.
      if (width <= 0) return
      if (crossedBelow(prevWidth.current, width)) {
        const dock = useCrewDockStore.getState()
        if (!dock.collapsed) dock.collapse()
      }
      prevWidth.current = width
    })
    ro.observe(row)
    return () => ro.disconnect()
  }, [row])
}
