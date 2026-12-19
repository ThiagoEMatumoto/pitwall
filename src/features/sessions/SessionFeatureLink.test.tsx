import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc', () => ({
  featuresApi: { listWithStats: vi.fn().mockResolvedValue([]), get: vi.fn() },
  sessionsApi: {
    setFeature: vi.fn().mockResolvedValue(undefined),
    listFeatureIndex: vi.fn().mockResolvedValue([]),
  },
  loopApi: { onUpdated: vi.fn(() => () => {}) },
}))
vi.mock('@/lib/nav', () => ({ navigateToFeature: vi.fn() }))

const { SessionFeatureLink } = await import('./SessionFeatureLink')

// Gatilho fora da linha (header compacto): quem abre o seletor é o "…", por sinal.
describe('SessionFeatureLink sem gatilho', () => {
  it('não mostra o vincular na linha', () => {
    render(<SessionFeatureLink feature={null} sessionId="s-1" hideTrigger />)
    expect(screen.queryByTestId('header-feature-link')).toBeNull()
  })

  it('abre o seletor quando o sinal muda', async () => {
    const { rerender } = render(
      <SessionFeatureLink feature={null} sessionId="s-1" hideTrigger openSignal={0} />,
    )
    expect(screen.queryByTestId('header-feature-picker')).toBeNull()
    rerender(<SessionFeatureLink feature={null} sessionId="s-1" hideTrigger openSignal={1} />)
    expect(await screen.findByTestId('header-feature-picker')).toBeInTheDocument()
  })

  it('montar com um sinal já disparado não reabre o seletor', () => {
    render(<SessionFeatureLink feature={null} sessionId="s-1" hideTrigger openSignal={3} />)
    expect(screen.queryByTestId('header-feature-picker')).toBeNull()
  })
})
