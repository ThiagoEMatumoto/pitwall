import { afterEach, describe, it, expect } from 'vitest'
import { focusableIn } from './focusable'

function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

const ids = (els: HTMLElement[]) => els.map((el) => el.id)

afterEach(() => {
  document.body.innerHTML = ''
})

describe('focusableIn', () => {
  it('visível: devolve os focáveis na ordem do documento', () => {
    const root = mount(`
      <button id="a">a</button>
      <div><a id="b" href="#">b</a></div>
      <input id="c" />
      <button id="d" disabled>d</button>
      <div id="e" tabindex="-1">e</div>
    `)
    expect(ids(focusableIn(root))).toEqual(['a', 'b', 'c'])
  })

  it('exclui quem tem ancestral com hidden', () => {
    const root = mount(`
      <button id="a">a</button>
      <div hidden><button id="b">b</button></div>
    `)
    expect(ids(focusableIn(root))).toEqual(['a'])
  })

  it('exclui quem tem ancestral inert', () => {
    const root = mount(`
      <section inert><button id="a">a</button></section>
      <button id="b">b</button>
    `)
    expect(ids(focusableIn(root))).toEqual(['b'])
  })

  it('exclui quem tem ancestral com display:none (estilo computado)', () => {
    const root = mount(`
      <div style="display: none"><span><button id="a">a</button></span></div>
      <button id="b">b</button>
    `)
    expect(ids(focusableIn(root))).toEqual(['b'])
  })

  it('visibility:hidden no ancestral esconde; filho que volta a visible conta', () => {
    const root = mount(`
      <div style="visibility: hidden">
        <button id="a">a</button>
        <button id="b" style="visibility: visible">b</button>
      </div>
    `)
    expect(ids(focusableIn(root))).toEqual(['b'])
  })

  it('o próprio container escondido esconde tudo', () => {
    const root = mount('<button id="a">a</button>')
    root.hidden = true
    expect(focusableIn(root)).toEqual([])
  })

  it('não olha acima do container', () => {
    const outer = mount('<div id="inner"><button id="a">a</button></div>')
    outer.setAttribute('inert', '')
    const inner = outer.querySelector<HTMLElement>('#inner')!
    expect(ids(focusableIn(inner))).toEqual(['a'])
  })
})
