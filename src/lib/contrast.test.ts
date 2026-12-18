import { describe, expect, it } from 'vitest'
import { contrastRatio, deltaE2000, deltaE2000Lab, hexToLab, mixHex, type Lab } from './contrast'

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

describe('deltaE2000', () => {
  // Pares de referência de Sharma, Wu & Dalal (2005), tabela 1 (nº do par).
  const SHARMA: [number, Lab, Lab, number][] = [
    [1, [50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [7, [50, 0, 0], [50, -1, 2], 2.3669],
    [13, [50, 2.49, -0.001], [50, -2.49, 0.0009], 7.1792],
    [17, [50, 2.5, 0], [73, 25, -18], 27.1492],
    [20, [50, 2.5, 0], [58, 24, 15], 19.4535],
    [25, [60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  ]

  for (const [n, a, b, expected] of SHARMA) {
    it(`matches Sharma pair ${n} (${expected}) in both orders`, () => {
      expect(Math.abs(deltaE2000Lab(a, b) - expected)).toBeLessThan(1e-4)
      expect(Math.abs(deltaE2000Lab(b, a) - expected)).toBeLessThan(1e-4)
    })
  }

  it('converts sRGB white and black to Lab (D65)', () => {
    const [L, a, b] = hexToLab('#ffffff')
    expect(L).toBeCloseTo(100, 3)
    expect(a).toBeCloseTo(0, 3)
    expect(b).toBeCloseTo(0, 3)
    expect(hexToLab('#000000')).toEqual([0, 0, 0])
  })

  it('is zero for the same color and grows with the difference', () => {
    expect(deltaE2000('#FF8A50', '#ff8a50')).toBe(0)
    expect(deltaE2000('#FF8A50', '#FF8A51')).toBeLessThan(deltaE2000('#FF8A50', '#FFD23F'))
  })
})
