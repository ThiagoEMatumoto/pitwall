import { describe, expect, it } from 'vitest'
import { isOutside, NO_OVERFLOW, overflowOf, sameOverflow, type Item } from './overflow'

// Faixa de 64px; a 2ª linha começa depois do vão (64 + 64).
const track = { top: 100, bottom: 164 }
const line = (n: number, over: Partial<Item> = {}): Item => ({
  top: 100 + n * 128,
  bottom: 164 + n * 128,
  count: 1,
  waiting: false,
  ...over,
})

describe('isOutside', () => {
  it('fora = numa linha abaixo da faixa; a 1ª linha (inclusive item centralizado) fica', () => {
    expect(isOutside(track, line(0))).toBe(false)
    expect(isOutside(track, { top: 120, bottom: 144 })).toBe(false)
    expect(isOutside(track, line(1))).toBe(true)
  })

  it('sem layout (tudo zero, como no jsdom) nada está fora', () => {
    expect(isOutside({ top: 0, bottom: 0 }, { top: 0, bottom: 0 })).toBe(false)
  })

  it('tolerância de 1px de arredondamento', () => {
    expect(isOutside(track, { top: 164.5, bottom: 200 })).toBe(false)
  })
})

describe('overflowOf', () => {
  it('conta os cards e as filhas dos chips agregados que desceram de linha', () => {
    const cards = [line(0), line(0), line(1), line(1)]
    const groups = [line(0, { count: 3 }), line(1, { count: 2 })]
    expect(overflowOf(track, cards, groups)).toEqual({
      cards: [2, 3],
      groups: [1],
      count: 4,
      waiting: false,
    })
  })

  it('avisa quando quem ficou fora espera você (card ou filha em 2º plano)', () => {
    expect(overflowOf(track, [line(0, { waiting: true }), line(1)], []).waiting).toBe(false)
    expect(overflowOf(track, [line(0), line(1, { waiting: true })], []).waiting).toBe(true)
    expect(overflowOf(track, [line(0)], [line(1, { count: 2, waiting: true })]).waiting).toBe(true)
  })

  it('tudo na faixa: nada fora', () => {
    expect(sameOverflow(overflowOf(track, [line(0), line(0)], [line(0)]), NO_OVERFLOW)).toBe(true)
  })
})
