import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { usageDayKey } from '../../../shared/home-selectors'
import type { MetricsDayPoint, MetricsSnapshot } from '../../../shared/types/ipc'
import { HeroKpis } from './HeroKpis'

const DAY = 24 * 60 * 60 * 1000

// HeroKpis só lê snapshot.perDay (campo obrigatório do MetricsSnapshot); o resto
// do snapshot não entra na conta.
function snapshotWith(perDay: MetricsDayPoint[]): MetricsSnapshot {
  return { perDay } as unknown as MetricsSnapshot
}

function day(daysAgo: number, tokens: number): MetricsDayPoint {
  return { day: usageDayKey(Date.now() - daysAgo * DAY), tokens, costUsd: 0, turns: 0, sessions: 1 }
}

const SPARK = 'Tokens por dia nos últimos 7 dias'

describe('HeroKpis', () => {
  it('rótulos em sentence case; valores estáticos sem mono nem algarismos tabulares', () => {
    render(<HeroKpis snapshot={snapshotWith([day(0, 1200)])} loading={false} />)
    const kpis = screen.getByTestId('home-kpis')
    for (const label of ['Custo hoje', 'Tokens 7d', 'Sessões 7d']) {
      expect(within(kpis).getByText(label)).toBeInTheDocument()
    }
    const value = within(kpis).getByText('1.2k')
    expect(value).not.toHaveClass('numeric-tabular')
    expect(value).not.toHaveClass('font-mono')
  })

  it('sparkline some quando a semana não tem token (n=0)', () => {
    render(<HeroKpis snapshot={snapshotWith([day(0, 0), day(3, 0)])} loading={false} />)
    expect(screen.queryByRole('img', { name: SPARK })).toBeNull()
  })

  it('sparkline aparece com algum token na semana', () => {
    render(<HeroKpis snapshot={snapshotWith([day(2, 500)])} loading={false} />)
    expect(screen.getByRole('img', { name: SPARK })).toBeInTheDocument()
  })
})
