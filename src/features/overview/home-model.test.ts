import { describe, expect, it } from 'vitest'
import { usageDayKey } from '../../../shared/home-selectors'
import type { UsageDayPoint } from '../../../shared/home-selectors'
import { heroCopy, heroKpis, heroStamp, sparkPath } from './home-model'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 17, 15, 0)

function point(daysAgo: number, over: Partial<UsageDayPoint> = {}): UsageDayPoint {
  return {
    day: usageDayKey(NOW - daysAgo * DAY),
    tokens: 0,
    costUsd: 0,
    turns: 0,
    sessions: 0,
    ...over,
  }
}

describe('heroCopy — plural e destaque', () => {
  it('singular e plural do "espera você"', () => {
    expect(heroCopy(4, 1).waitingLead).toBe('1 espera ')
    expect(heroCopy(4, 3).waitingLead).toBe('3 esperam ')
    expect(heroCopy(4, 1).onTrack).toBe('4 em pista.')
  })

  it('ninguém esperando: sem destaque no "você."', () => {
    expect(heroCopy(0, 0)).toEqual({
      onTrack: 'Ninguém em pista.',
      waitingLead: 'Nada espera ',
      waitingHighlight: false,
    })
    expect(heroCopy(0, 2).waitingHighlight).toBe(true)
  })
})

describe('heroStamp', () => {
  it('"Qui 17 dez · 15:42", em sentence case e sem os pontos do toLocaleDateString', () => {
    expect(heroStamp(new Date(2026, 11, 17, 15, 42))).toBe('Qui 17 dez · 15:42')
    expect(heroStamp(new Date(2026, 0, 4, 9, 5))).toBe('Dom 4 jan · 09:05')
  })
})

describe('heroKpis', () => {
  it('custo de hoje contra a média dos 7 dias anteriores', () => {
    const perDay = [
      point(0, { costUsd: 2 }),
      ...[1, 2, 3, 4, 5, 6, 7].map((d) => point(d, { costUsd: 4 })),
      // 8 dias atrás fica fora da média.
      point(8, { costUsd: 100 }),
    ]
    const kpis = heroKpis(perDay, NOW)
    expect(kpis.costToday).toBe(2)
    expect(kpis.costVsAvgPct).toBeCloseTo(-50)
  })

  it('sem base anterior, o delta é null (não 0%)', () => {
    expect(heroKpis([point(0, { costUsd: 3 })], NOW).costVsAvgPct).toBeNull()
  })

  it('tokens por dia do mais antigo a hoje, dia sem ponto vale 0; sessões por dia arredondadas', () => {
    const perDay = [point(0, { tokens: 70, sessions: 9 }), point(6, { tokens: 10, sessions: 54 })]
    const kpis = heroKpis(perDay, NOW)
    expect(kpis.tokensPerDay).toEqual([10, 0, 0, 0, 0, 0, 70])
    expect(kpis.tokens7d).toBe(80)
    expect(kpis.sessions7d).toBe(63)
    expect(kpis.sessionsPerDay).toBe(9)
  })
})

describe('sparkPath', () => {
  it('série zerada fica na linha de base', () => {
    expect(sparkPath([0, 0, 0], 96, 14)).toBe('M0.0 13.0 L48.0 13.0 L96.0 13.0')
  })

  it('o máximo encosta no topo', () => {
    expect(sparkPath([0, 10], 10, 14)).toBe('M0.0 13.0 L10.0 1.0')
  })
})
