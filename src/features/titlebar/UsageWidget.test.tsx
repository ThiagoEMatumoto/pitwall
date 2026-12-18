import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsageStatus } from '../../../shared/types/ipc'

let current: UsageStatus | null = null
vi.mock('@/lib/ipc', () => ({
  usageApi: {
    onStatus: () => () => {},
    get: () => Promise.resolve(current),
  },
}))

const { UsageWidget } = await import('./UsageWidget')

// Os formatos que electron/main/services/usage-monitor.ts devolve: 'ok' com as
// janelas e 'no-token' só com fetchedAt.
const OK: UsageStatus = {
  state: 'ok',
  fiveHour: { utilization: 42, resetsAt: '2099-01-01T00:00:00Z' },
  sevenDay: { utilization: 13, resetsAt: '2099-01-03T00:00:00Z' },
  fetchedAt: 1,
}

describe('UsageWidget (encolhe na toolbar)', () => {
  afterEach(() => {
    cleanup()
    current = null
  })

  it('com pouca largura perde o texto e fica o ícone, com o texto no title/aria-label', async () => {
    current = OK
    render(<UsageWidget />)
    expect(await screen.findByTestId('usage-5h')).toHaveTextContent('5h 42%')

    const slot = screen.getByTestId('usage-widget')
    expect(slot).toHaveClass('@container/usage', 'shrink')
    expect(slot).toHaveAttribute('title', '5h 42% · 7d 13%')
    expect(slot).toHaveClass('basis-g32', 'min-w-g6')
    expect(screen.getByRole('img', { name: 'Uso do Claude: 5h 42% · 7d 13%' })).toHaveClass(
      'hidden',
      '@max-[112px]/usage:flex',
    )
    expect(screen.getByTestId('usage-5h').closest('.min-w-0')).toHaveClass(
      '@max-[112px]/usage:hidden',
    )
    // Números em tabular-nums, sem mono (mono só em código e kbd).
    const numbers = screen.getByTestId('usage-5h').parentElement!
    expect(numbers).toHaveClass('tabular-nums')
    expect(numbers).not.toHaveClass('font-mono')
  })

  it('sem login, o aviso também vai para o ícone', async () => {
    current = { state: 'no-token', fetchedAt: 1 }
    render(<UsageWidget />)
    expect(await screen.findByText('Entre no Claude Code')).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'Uso do Claude: Entre no Claude Code' }),
    ).toBeInTheDocument()
  })
})
