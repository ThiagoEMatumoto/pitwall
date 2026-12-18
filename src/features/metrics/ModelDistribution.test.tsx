import { render, screen, within } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import type { MetricsSnapshot, MetricsTotals } from '../../../shared/types/ipc'
import { ModelDistribution } from './ModelDistribution'

const ZERO_TOTALS: MetricsTotals = {
  sessions: 0,
  turns: 0,
  subagentTurns: 0,
  agentCalls: 0,
  skillCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  cacheHitRate: 0,
  parallelizationRatio: 0,
  inlineExploreCalls: 0,
  inlineDelegationRatio: 0,
  managerModeScore: 0,
}

// Mesmo shape que electron/main/services/metrics-service.ts devolve:
// modelDistribution já em ordem desc de sessões, e uma sessão multi-modelo conta
// em cada modelo (a soma passa de totals.sessions).
function makeSnapshot(
  modelDistribution: MetricsSnapshot['modelDistribution'],
  sessions: number,
): MetricsSnapshot {
  return {
    window: '30d',
    generatedAt: 1_700_000_000_000,
    scanned: true,
    totals: { ...ZERO_TOTALS, sessions },
    perDay: [],
    perSession: [],
    perProject: [],
    sessionTypeDistribution: [],
    subagentTypeDistribution: [],
    modelDistribution,
    topTools: [],
    unknownModels: [],
  }
}

function renderBlock(snapshot: MetricsSnapshot) {
  return render(
    <ModelDistribution
      models={snapshot.modelDistribution}
      totalSessions={snapshot.totals.sessions}
    />,
  )
}

describe('ModelDistribution', () => {
  it('mostra o top 5 por sessões com o nome formatado e resume o resto em "+N outros"', () => {
    renderBlock(
      makeSnapshot(
        [
          { model: 'claude-opus-4-5-20251101', sessions: 40 },
          { model: 'claude-sonnet-4-5-20250929', sessions: 25 },
          { model: 'claude-haiku-4-5-20251001', sessions: 12 },
          { model: 'claude-opus-5-5', sessions: 8 },
          { model: 'claude-sonnet-5-5', sessions: 5 },
          { model: 'claude-fable-5-2', sessions: 2 },
          { model: 'claude-3-5-haiku-20241022', sessions: 1 },
        ],
        50,
      ),
    )

    const rows = screen.getAllByTestId('model-row')
    expect(rows).toHaveLength(5)
    const expected = [
      ['opus-4-5', '40 sessões'],
      ['sonnet-4-5', '25 sessões'],
      ['haiku-4-5', '12 sessões'],
      ['opus-5-5', '8 sessões'],
      ['sonnet-5-5', '5 sessões'],
    ]
    expected.forEach(([name, count], i) => {
      expect(within(rows[i]).getByText(name)).toBeTruthy()
      expect(within(rows[i]).getByText(count)).toBeTruthy()
    })
    expect(screen.queryByText('fable-5-2')).toBeNull()
    expect(screen.getByText('+2 outros')).toBeTruthy()
  })

  it('desenha a barra como fração das sessões da janela', () => {
    renderBlock(makeSnapshot([{ model: 'claude-opus-4-5-20251101', sessions: 40 }], 50))

    const bar = screen.getByTestId('model-row').querySelector('[aria-hidden] > span')
    expect((bar as HTMLElement).style.width).toBe('80%')
  })

  it('usa singular para 1 sessão e 1 modelo oculto', () => {
    renderBlock(
      makeSnapshot(
        [
          { model: 'claude-opus-5-5', sessions: 6 },
          { model: 'claude-sonnet-5-5', sessions: 5 },
          { model: 'claude-haiku-5-5', sessions: 4 },
          { model: 'claude-fable-5-2', sessions: 3 },
          { model: 'claude-opus-4-5-20251101', sessions: 2 },
          { model: 'claude-sonnet-4-5-20250929', sessions: 1 },
        ],
        10,
      ),
    )

    expect(screen.getByText('+1 outro')).toBeTruthy()

    renderBlock(makeSnapshot([{ model: 'claude-haiku-5-5', sessions: 1 }], 1))
    expect(screen.getByText('1 sessão')).toBeTruthy()
  })

  it('com nenhum modelo mantém o bloco e mostra o estado vazio', () => {
    renderBlock(makeSnapshot([], 0))

    const block = screen.getByRole('region', { name: 'Modelos' })
    expect(within(block).getByText('Nenhum modelo registrado na janela.')).toBeTruthy()
    expect(screen.queryAllByTestId('model-row')).toHaveLength(0)
    expect(screen.queryByText(/outros?$/)).toBeNull()
  })
})
