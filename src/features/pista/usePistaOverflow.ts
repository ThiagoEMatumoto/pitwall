import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NO_OVERFLOW, overflowOf, sameOverflow, type Item, type Overflow } from './overflow'

const ITEMS = '[data-strip-chip], [data-strip-background]'

function itemOf(el: HTMLElement, count: number): Item {
  const { top, bottom } = el.getBoundingClientRect()
  return { top, bottom, count, waiting: el.dataset.waiting === 'true' }
}

// Mede o que desceu de linha na faixa do Pista (regra em overflow.ts). Remede
// quando a faixa muda de tamanho, quando um item muda de largura (nome, rótulo e
// marca da feature mexem num chip sem mexer na faixa) e quando `layoutKey` muda
// (lista, densidade).
export function usePistaOverflow(layoutKey: unknown) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState<Overflow>(NO_OVERFLOW)

  const measure = useCallback(() => {
    const el = trackRef.current
    const next = el
      ? overflowOf(
          el.getBoundingClientRect(),
          [...el.querySelectorAll<HTMLElement>('[data-strip-chip]')].map((c) => itemOf(c, 1)),
          [...el.querySelectorAll<HTMLElement>('[data-strip-background]')].map((g) =>
            itemOf(g, Number(g.dataset.stripBackground)),
          ),
        )
      : NO_OVERFLOW
    setOverflow((prev) => (sameOverflow(prev, next) ? prev : next))
  }, [])

  useEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    const el = trackRef.current
    const observer = el ? new ResizeObserver(measure) : null
    if (el && observer) {
      observer.observe(el)
      el.querySelectorAll(ITEMS).forEach((item) => observer.observe(item))
    }
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [measure, layoutKey])

  return { trackRef, overflow }
}

// React 18 só tipa `inert` nos tipos experimentais: vai direto no DOM. O item que
// desceu de linha continua no layout (é a quebra que o tira da vista), então sai
// do Tab e do clique por aqui.
export function useInert<T extends HTMLElement>(inert: boolean) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    ref.current?.toggleAttribute('inert', inert)
  }, [inert])
  return ref
}
