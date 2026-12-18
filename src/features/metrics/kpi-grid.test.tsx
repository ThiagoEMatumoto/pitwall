import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { computeTotals } from '@main/services/metrics-totals'
import { AgentOrchestrationMetrics } from './AgentOrchestrationMetrics'
import { TotalsCards } from './TotalsCards'

// O jsdom não faz layout, então a grade é conferida pelas classes: em cada
// breakpoint, as células ocupadas pelos cards têm de fechar linhas inteiras.
const BREAKPOINTS = ['', 'sm', 'md', 'lg', 'xl', '2xl'] as const
type Breakpoint = (typeof BREAKPOINTS)[number]

// Valor de grid-cols-N / col-span-N num breakpoint, mobile-first: vale o prefixo
// mais largo que ainda se aplica.
function utilityAt(el: Element, utility: string, bp: Breakpoint): number | null {
  const classes = Array.from(el.classList)
  let value: number | null = null
  for (const name of BREAKPOINTS.slice(0, BREAKPOINTS.indexOf(bp) + 1)) {
    const prefix = name ? `${name}:${utility}-` : `${utility}-`
    const hit = classes.find((c) => c.startsWith(prefix))
    if (hit) value = Number(hit.slice(prefix.length))
  }
  return value
}

function expectNoEmptyCell(grid: Element) {
  for (const bp of BREAKPOINTS) {
    const label = bp || 'base'
    const cols = utilityAt(grid, 'grid-cols', bp)
    expect(cols, label).not.toBeNull()
    const spans = Array.from(grid.children).map((child) => utilityAt(child, 'col-span', bp) ?? 1)
    for (const span of spans) expect(span, label).toBeLessThanOrEqual(cols!)
    const cells = spans.reduce((sum, span) => sum + span, 0)
    expect(cells % cols!, `${label}: ${cells} células em ${cols} colunas`).toBe(0)
  }
}

describe('grade de KPIs', () => {
  it('totais: 2 colunas a 900 px (faixa md) e nenhuma célula vazia em largura alguma', () => {
    render(<TotalsCards totals={computeTotals([])} />)
    const grid = screen.getByTestId('totals-grid')
    expect(grid.children).toHaveLength(5)
    expect(utilityAt(grid, 'grid-cols', 'md')).toBe(2)
    expect(utilityAt(grid, 'grid-cols', 'lg')).toBe(3)
    expect(utilityAt(grid, 'grid-cols', '2xl')).toBe(5)
    expectNoEmptyCell(grid)
  })

  it('orquestração: 2 colunas a 900 px (faixa md) e nenhuma célula vazia em largura alguma', () => {
    render(
      <AgentOrchestrationMetrics
        totals={computeTotals([])}
        subagentTypeDistribution={[]}
      />,
    )
    const grid = screen.getByTestId('orchestration-kpi-grid')
    expect(grid.children).toHaveLength(3)
    expect(utilityAt(grid, 'grid-cols', 'md')).toBe(2)
    expectNoEmptyCell(grid)
  })
})
