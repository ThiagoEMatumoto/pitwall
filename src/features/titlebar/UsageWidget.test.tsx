import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsageStatus } from '../../../shared/types/ipc'

const api = vi.hoisted(() => ({
  onStatus: vi.fn((_handler: (status: UsageStatus) => void) => () => {}),
  get: vi.fn<() => Promise<UsageStatus>>(),
  getCodex: vi.fn<() => Promise<UsageStatus>>(),
}))
vi.mock('@/lib/ipc', () => ({ usageApi: api }))

const { UsageWidget, usageText, useUsageStatus } = await import('./UsageWidget')

const OK: UsageStatus = {
  state: 'ok',
  fiveHour: { utilization: 42, resetsAt: '2099-01-01T00:00:00Z' },
  sevenDay: { utilization: 13, resetsAt: '2099-01-03T00:00:00Z' },
  fetchedAt: 1,
}
const WEEK: UsageStatus = {
  state: 'ok',
  sevenDay: { utilization: 5, resetsAt: '2099-01-04T00:00:00Z' },
  fetchedAt: 1,
}
const NO_TOKEN: UsageStatus = { state: 'no-token', fetchedAt: 1 }
const BOTH = { Claude: OK, Codex: WEEK }

function Connected() {
  return <UsageWidget status={useUsageStatus()} />
}

describe('UsageWidget', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('separa os limites dos provedores e alinha o semanal mesmo sem janela curta', async () => {
    api.get.mockResolvedValue(OK)
    api.getCodex.mockResolvedValue(WEEK)
    render(<Connected />)
    const claude = within(screen.getByRole('group', { name: 'Uso do Claude' }))
    const codex = within(screen.getByRole('group', { name: 'Uso do Codex' }))
    expect(await claude.findByTestId('usage-5h')).toHaveTextContent('5h 42%')
    expect(claude.getByTestId('usage-7d')).toHaveTextContent('7d 13%')
    const weekly = await codex.findByTestId('usage-codex-7d')
    expect(weekly).toHaveTextContent('7d 5%')
    expect(weekly).toHaveClass('col-start-3')
    expect(weekly.title).toMatch(/Codex .*renova em/)
    expect(codex.queryByText('5h')).toBeNull()
    const slot = screen.getByTestId('usage-widget')
    expect(slot).toBeVisible()
    expect(slot).toHaveAttribute('title', 'Claude 5h 42% · 7d 13%\nCodex 7d 5%')
    expect(slot).toHaveClass('shrink-0', 'whitespace-nowrap', 'text-label', 'numeric-tabular')
    expect(slot).not.toHaveClass('font-mono')
  })

  it('retira o conjunto inteiro quando falta largura', () => {
    render(<UsageWidget status={BOTH} hidden />)
    expect(screen.getByTestId('usage-widget')).not.toBeVisible()
    expect(screen.queryByRole('img')).toBeNull()
    expect(document.querySelector('svg')).toBeNull()
  })

  it('mantém o Codex sem login no Claude e indica leitura antiga', () => {
    render(<UsageWidget status={{ Claude: NO_TOKEN, Codex: { ...OK, stale: true } }} />)
    expect(screen.getByText('Entre no Claude Code')).toBeVisible()
    expect(screen.queryByTestId('usage-5h')).toBeNull()
    expect(screen.getByTestId('usage-codex-5h').title).toContain('desatualizado')
    expect(screen.getByTestId('usage-codex-7d')).toHaveTextContent('7d 13%')
  })

  it('uma falha de leitura local não substitui o limite do Claude', async () => {
    api.get.mockResolvedValue(OK)
    api.getCodex.mockRejectedValue(new Error('sem arquivos'))
    render(<Connected />)
    expect(await screen.findByText('Sem dados')).toBeVisible()
    expect(screen.getByTestId('usage-7d')).toHaveTextContent('7d 13%')
    expect(screen.queryByTestId('usage-codex-7d')).toBeNull()
  })

  it('atualiza o Codex sem fazer novas chamadas ao Claude e cancela o timer', async () => {
    vi.useFakeTimers()
    api.get.mockResolvedValue(NO_TOKEN)
    api.getCodex.mockResolvedValueOnce(WEEK).mockResolvedValue(OK)
    const view = render(<Connected />)
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByTestId('usage-codex-7d')).toHaveTextContent('7d 5%')
    act(() => api.onStatus.mock.calls[0][0](OK))
    expect(screen.getByTestId('usage-7d')).toHaveTextContent('7d 13%')
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(screen.getByTestId('usage-codex-7d')).toHaveTextContent('7d 13%')
    expect(api.get).toHaveBeenCalledTimes(1)
    view.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.getCodex).toHaveBeenCalledTimes(2)
  })

  it('a medição da barra acompanha as duas linhas, inclusive se o Codex mudar sozinho', () => {
    expect(usageText({ Claude: null, Codex: null })).toBe('Claude —\nCodex —')
    expect(usageText(BOTH)).not.toBe(usageText({ ...BOTH, Codex: OK }))
    expect(usageText({ ...BOTH, Codex: { ...WEEK, stale: true } })).toContain('Codex 7d 5% (desatualizado)')
  })
})
