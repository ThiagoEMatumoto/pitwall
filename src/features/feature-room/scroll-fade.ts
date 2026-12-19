import { useCallback, useEffect, useState } from 'react'

// Fade no fim de uma caixa que rola: o último item cortado some aos poucos em vez
// de terminar numa linha seca. Máscara só usa o alfa, por isso `black`. A máscara
// cobre a border-box: o último 1px volta a opaco para a hairline (border-b) ficar.
export const SCROLL_FADE =
  '[mask-image:linear-gradient(to_bottom,black_calc(100%_-_var(--spacing-g10)),transparent_calc(100%_-_1px),black_calc(100%_-_1px))]'

const hasMoreBelow = (el: HTMLElement) => el.scrollTop + el.clientHeight < el.scrollHeight - 1

// Liga enquanto ainda há conteúdo abaixo; desliga quando tudo cabe ou no fim da
// rolagem. Ref por callback: a caixa pode nascer depois do primeiro render.
export function useScrollFade<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null)
  const [more, setMore] = useState(false)
  const measure = useCallback(() => {
    if (el) setMore(hasMoreBelow(el))
  }, [el])

  useEffect(() => {
    if (!el) return
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // A caixa para de crescer no max-h; daí em diante quem muda é o conteúdo.
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [el, measure])

  return { ref: setEl, more, onScroll: measure }
}
