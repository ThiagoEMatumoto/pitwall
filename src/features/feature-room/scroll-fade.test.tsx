import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SCROLL_FADE, useScrollFade } from './scroll-fade'

function Box() {
  const fade = useScrollFade<HTMLDivElement>()
  return (
    <div
      data-testid="box"
      ref={fade.ref}
      onScroll={fade.onScroll}
      className={fade.more ? SCROLL_FADE : ''}
    >
      <p>conteúdo</p>
    </div>
  )
}

// jsdom não faz layout: a geometria da rolagem vem por defineProperty.
function setGeometry(
  el: HTMLElement,
  g: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  for (const [k, v] of Object.entries(g))
    Object.defineProperty(el, k, { configurable: true, value: v })
}

const faded = () => screen.getByTestId('box').className.includes('mask-image')

describe('useScrollFade', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('liga com conteúdo abaixo e desliga no fim da rolagem ou quando tudo cabe', () => {
    render(<Box />)
    const box = screen.getByTestId('box')
    expect(faded()).toBe(false)

    setGeometry(box, { scrollHeight: 300, clientHeight: 100, scrollTop: 0 })
    fireEvent.scroll(box)
    expect(faded()).toBe(true)
    expect(box.className).toBe(SCROLL_FADE)

    setGeometry(box, { scrollHeight: 300, clientHeight: 100, scrollTop: 200 })
    fireEvent.scroll(box)
    expect(faded()).toBe(false)

    setGeometry(box, { scrollHeight: 300, clientHeight: 100, scrollTop: 150 })
    fireEvent.scroll(box)
    expect(faded()).toBe(true)

    setGeometry(box, { scrollHeight: 100, clientHeight: 100, scrollTop: 0 })
    fireEvent.scroll(box)
    expect(faded()).toBe(false)
  })

  it('remede quando a caixa ou o conteúdo mudam de tamanho (ResizeObserver)', () => {
    const observed: Element[] = []
    let onResize: () => void = () => {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          onResize = cb
        }
        observe(el: Element) {
          observed.push(el)
        }
        disconnect() {}
      },
    )
    render(<Box />)
    const box = screen.getByTestId('box')
    expect(observed).toEqual([box, box.firstElementChild])
    expect(faded()).toBe(false)

    setGeometry(box, { scrollHeight: 240, clientHeight: 120, scrollTop: 0 })
    act(() => onResize())
    expect(faded()).toBe(true)

    setGeometry(box, { scrollHeight: 120, clientHeight: 120, scrollTop: 0 })
    act(() => onResize())
    expect(faded()).toBe(false)
  })
})
