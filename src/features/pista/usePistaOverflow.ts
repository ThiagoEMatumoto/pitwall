import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { clippedBackgroundCount, clippedCount } from './overflow'

export interface Clipped {
  left: number
  right: number
  // Índices dos cards cortados a ponto de sobrar menos que ícone + nome.
  hidden: number[]
}

const NONE: Clipped = { left: 0, right: 0, hidden: [] }

// Mede o que ficou fora da faixa visível do Pista: o "+N" que abre o seletor,
// os cards cortados demais (somem, mas guardam o lugar) e o card "aguardando"
// fora da vista (o botão que rola até ele — o card não pula de posição sozinho).
// `layoutKey` muda quando a lista ou a densidade mudam e pede uma nova medição.
export function usePistaOverflow(layoutKey: unknown) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [waitingOffscreen, setWaitingOffscreen] = useState(false)
  const [clipped, setClipped] = useState<Clipped>(NONE)

  const findOffscreenWaiting = useCallback((): HTMLElement | null => {
    const el = scrollRef.current
    if (!el) return null
    const bounds = el.getBoundingClientRect()
    for (const card of el.querySelectorAll<HTMLElement>('[data-waiting="true"]')) {
      const r = card.getBoundingClientRect()
      if (r.right > bounds.right + 1 || r.left < bounds.left - 1) return card
    }
    return null
  }, [])

  const checkOverflow = useCallback(() => {
    setWaitingOffscreen(findOffscreenWaiting() !== null)
    const el = scrollRef.current
    if (!el) return
    const bounds = el.getBoundingClientRect()
    const cards = [...el.querySelectorAll<HTMLElement>('[data-strip-chip]')].map((c) =>
      c.getBoundingClientRect(),
    )
    const cut = clippedCount(bounds, cards)
    const groups = [...el.querySelectorAll<HTMLElement>('[data-strip-background]')].map((g) => {
      const { left, right } = g.getBoundingClientRect()
      return {
        left,
        right,
        count: Number(g.dataset.stripBackground),
        // A mesma regra de `hidden` do BackgroundChildrenChip, sobre a medição
        // de agora: o atributo no DOM ainda é o da medição anterior.
        hiddenWithMother:
          g.dataset.stripMotherIndex !== undefined &&
          cut.hidden.includes(Number(g.dataset.stripMotherIndex)) &&
          g.dataset.waiting !== 'true',
      }
    })
    const cutBackground = clippedBackgroundCount(bounds, groups)
    const next = {
      left: cut.left + cutBackground.left,
      right: cut.right + cutBackground.right,
      hidden: cut.hidden,
    }
    setClipped((prev) =>
      prev.left === next.left &&
      prev.right === next.right &&
      prev.hidden.join() === next.hidden.join()
        ? prev
        : next,
    )
  }, [findOffscreenWaiting])

  useEffect(() => {
    checkOverflow()
    window.addEventListener('resize', checkOverflow)
    // Arrastar o split-pane muda a largura do dock sem window resize — o
    // ResizeObserver no container cobre qualquer mudança de layout.
    const el = scrollRef.current
    const observer = el ? new ResizeObserver(checkOverflow) : null
    if (el && observer) observer.observe(el)
    return () => {
      window.removeEventListener('resize', checkOverflow)
      observer?.disconnect()
    }
  }, [checkOverflow, layoutKey])

  const scrollToWaiting = useCallback(() => {
    findOffscreenWaiting()?.scrollIntoView({ inline: 'nearest', behavior: 'smooth' })
  }, [findOffscreenWaiting])

  return { scrollRef, clipped, waitingOffscreen, checkOverflow, scrollToWaiting }
}

const FADE_PX = 24

// Fade na borda que tem cards além dela, no lugar da scrollbar.
export function fadeMask(clipped: { left: number; right: number }): CSSProperties | undefined {
  if (!clipped.left && !clipped.right) return undefined
  const l = clipped.left ? `transparent, black ${FADE_PX}px` : 'black, black'
  const r = clipped.right ? `black calc(100% - ${FADE_PX}px), transparent` : 'black'
  const mask = `linear-gradient(to right, ${l}, ${r})`
  return { maskImage: mask, WebkitMaskImage: mask }
}
