import { describe, expect, it } from 'vitest'
import { contrastRatio, mixHex } from './contrast'

describe('contrastRatio', () => {
  it('black on white is 21:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
  })

  it('is symmetric', () => {
    expect(contrastRatio('#9D8CFF', '#08080B')).toBeCloseTo(contrastRatio('#08080B', '#9D8CFF'), 10)
  })

  it('same color is 1:1', () => {
    expect(contrastRatio('#7fa7e8', '#7FA7E8')).toBe(1)
  })

  it('matches the WCAG reference for #777 on white (~4.48)', () => {
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
  })
})

describe('mixHex', () => {
  it('weight 1 returns A and weight 0 returns B', () => {
    expect(mixHex('#102030', '#ffffff', 1)).toBe('#102030')
    expect(mixHex('#102030', '#ffffff', 0)).toBe('#ffffff')
  })

  it('mixes channel by channel and rounds', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#ff0000', '#0000ff', 0.25)).toBe('#4000bf')
  })

  it('accepts hex without #', () => {
    expect(mixHex('000000', 'ffffff', 0.5)).toBe('#808080')
  })
})
