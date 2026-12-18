import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  NO_OUTSIDE,
  outsideOf,
  sameOutside,
  summarize,
  type Box,
  type Outside,
  type Weight,
} from './overflow'

const ITEMS = '[data-strip-chip], [data-strip-background]'

function boxOf(el: Element): Box {
  const { top, bottom } = el.getBoundingClientRect()
  return { top, bottom }
}

// Mede o que desceu de linha na faixa do Pista (regra em overflow.ts). A medição
// roda só no callback do ResizeObserver (a faixa ou um item mudou de tamanho) ou
// num rAF único, agendado quando muda a forma da faixa (`shapeKey`: ids na ordem,
// densidade, grupos). Cada push de sessões traz objetos novos: com a mesma forma,
// não re-mede. Quantas e se alguém espera você saem dos dados (`weights`), não
// do DOM: virar "Sua vez" fora da faixa acende o "+N" sem medir de novo.
export function usePistaOverflow(shapeKey: string, weights: { cards: Weight[]; groups: Weight[] }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [outside, setOutside] = useState<Outside>(NO_OUTSIDE)
  const observer = useRef<ResizeObserver | null>(null)
  const observed = useRef(new Set<Element>())
  const frame = useRef(0)

  const measure = useCallback(() => {
    const el = trackRef.current
    const next = el
      ? outsideOf(
          boxOf(el),
          [...el.querySelectorAll('[data-strip-chip]')].map(boxOf),
          [...el.querySelectorAll('[data-strip-background]')].map(boxOf),
        )
      : NO_OUTSIDE
    setOutside((prev) => (sameOutside(prev, next) ? prev : next))
  }, [])

  // Um observer por montagem: só some no desmonte.
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      observer.current?.disconnect()
      observer.current = null
      observed.current.clear()
    },
    [],
  )

  // A forma mudou: observa o que entrou, solta o que saiu e re-mede uma vez no
  // próximo quadro. Sair ou trocar de ordem move os vizinhos sem mudar o tamanho
  // de ninguém, e isso o observer não vê. Criado só quando há faixa: o Pista vazio
  // não tem o que observar.
  useEffect(() => {
    const track = trackRef.current
    const current = new Set<Element>(track ? [track, ...track.querySelectorAll(ITEMS)] : [])
    if (current.size > 0 && !observer.current) observer.current = new ResizeObserver(measure)
    for (const el of observed.current) {
      if (current.has(el)) continue
      observer.current?.unobserve(el)
      observed.current.delete(el)
    }
    for (const el of current) {
      if (observed.current.has(el)) continue
      observer.current?.observe(el)
      observed.current.add(el)
    }
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(measure)
  }, [shapeKey, measure])

  return { trackRef, overflow: summarize(outside, weights.cards, weights.groups) }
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
