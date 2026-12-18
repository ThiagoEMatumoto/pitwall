import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import type { MetricsTotals } from '../../../shared/types/ipc'
import { computeTotals, type TotalsRow } from '@main/services/metrics-totals'
import { AgentOrchestrationMetrics } from './AgentOrchestrationMetrics'

function makeRow(overrides: Partial<TotalsRow> = {}): TotalsRow {
  return {
    turns: 0,
    subagent_turns: 0,
    agent_calls: 0,
    skill_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0,
    agent_rounds: 0,
    parallel_rounds: 0,
    inline_explore_calls: 0,
    ...overrides,
  }
}

function makeTotals(overrides: Partial<MetricsTotals> = {}): MetricsTotals {
  return {
    sessions: 0,
    turns: 0,
    agentCalls: 0,
    skillCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    cacheHitRate: 0,
    parallelizationRatio: 0,
    inlineDelegationRatio: 0,
    subagentTurns: 0,
    managerModeScore: 0,
    ...overrides,
  }
}

describe('AgentOrchestrationMetrics', () => {
  it('valor abaixo da meta usa cor de danger', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ agentCalls: 10, parallelizationRatio: 0.1 })}
        subagentTypeDistribution={[]}
      />,
    )
    const value = screen.getAllByTestId('kpi-value')[0]
    expect(value.style.color).toContain('--color-danger')
  })

  it('valor acima/igual à meta usa cor de success', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ agentCalls: 10, parallelizationRatio: 0.3 })}
        subagentTypeDistribution={[]}
      />,
    )
    const value = screen.getAllByTestId('kpi-value')[0]
    expect(value.style.color).toContain('--color-success')
  })

  it('com previousTotals menor que o atual mostra chip de delta para cima', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ agentCalls: 10, parallelizationRatio: 0.2 })}
        previousTotals={makeTotals({ agentCalls: 10, parallelizationRatio: 0.1 })}
        subagentTypeDistribution={[]}
      />,
    )
    const delta = screen.getAllByTestId('kpi-delta')[0]
    expect(delta.textContent).toContain('▲')
    expect(delta.textContent).toContain('pp')
  })

  it('sem previousTotals não renderiza chip de delta', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ parallelizationRatio: 0.2 })}
        subagentTypeDistribution={[]}
      />,
    )
    expect(screen.queryByTestId('kpi-delta')).toBeNull()
  })

  it('exibe a meta do KPI', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ parallelizationRatio: 0.2 })}
        subagentTypeDistribution={[]}
      />,
    )
    const target = screen.getAllByTestId('kpi-target')[0]
    expect(target.textContent).toContain('Meta >')
  })

  it('card manager-mode usa cor de warning na band watch (>=0.15 e <0.30)', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ turns: 10, subagentTurns: 2, managerModeScore: 0.2 })}
        subagentTypeDistribution={[]}
      />,
    )
    const value = screen.getAllByTestId('kpi-value')[2]
    expect(value.style.color).toContain('--color-warning')
  })

  it('card manager-mode usa cor de success na band good (>=0.30)', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ turns: 20, subagentTurns: 7, managerModeScore: 0.35 })}
        subagentTypeDistribution={[]}
      />,
    )
    const value = screen.getAllByTestId('kpi-value')[2]
    expect(value.style.color).toContain('--color-success')
  })

  it('marca o baseline no track', () => {
    render(
      <AgentOrchestrationMetrics
        totals={makeTotals({ parallelizationRatio: 0.2 })}
        subagentTypeDistribution={[]}
      />,
    )
    expect(screen.getAllByTestId('kpi-baseline-marker').length).toBeGreaterThan(0)
  })

  it('0.0% sem amostra (n=0) fica em text-dim, não em danger, e sem delta', () => {
    render(
      <AgentOrchestrationMetrics
        totals={computeTotals([])}
        previousTotals={makeTotals({ agentCalls: 10, parallelizationRatio: 0.2 })}
        subagentTypeDistribution={[]}
      />,
    )
    for (const value of screen.getAllByTestId('kpi-value')) {
      expect(value.textContent).toBe('0.0%')
      expect(value.style.color).toContain('--color-text-dim')
      expect(value.style.color).not.toContain('--color-danger')
    }
    expect(screen.queryByTestId('kpi-delta')).toBeNull()
  })

  it('totais do produtor com turns e sem Agent: só o manager-mode tem amostra e fica em danger', () => {
    // Mesmo shape da captura de revisão: 2 sessões, turns, nenhuma ferramenta.
    const totals = computeTotals([makeRow({ turns: 1 }), makeRow({ turns: 1 })])
    render(
      <AgentOrchestrationMetrics totals={totals} subagentTypeDistribution={[]} />,
    )
    const [parallel, delegation, manager] = screen.getAllByTestId('kpi-value')
    expect(parallel.style.color).toContain('--color-text-dim')
    expect(delegation.style.color).toContain('--color-text-dim')
    expect(manager.style.color).toContain('--color-danger')
  })

  it('delegação com exploração inline e zero Agent tem amostra e fica em danger', () => {
    const totals = computeTotals([makeRow({ turns: 4, inline_explore_calls: 5 })])
    render(
      <AgentOrchestrationMetrics
        totals={totals}
        subagentTypeDistribution={[]}
      />,
    )
    const delegation = screen.getAllByTestId('kpi-value')[1]
    expect(delegation.textContent).toBe('0.0%')
    expect(delegation.style.color).toContain('--color-danger')
  })
})
