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

const { UsageWidget, usageText, useUsageStatus } = await import('./UsageWidget')

// Os formatos que electron/main/services/usage-monitor.ts devolve: 'ok' com as
// janelas e 'no-token' só com fetchedAt.
const OK: UsageStatus = {
  state: 'ok',
  fiveHour: { utilization: 42, resetsAt: '2099-01-01T00:00:00Z' },
  sevenDay: { utilization: 13, resetsAt: '2099-01-03T00:00:00Z' },
  fetchedAt: 1,
}
const NO_TOKEN: UsageStatus = { state: 'no-token', fetchedAt: 1 }

function Connected() {
  return <UsageWidget status={useUsageStatus()} />
}

describe('UsageWidget (inteiro ou fora da toolbar)', () => {
  afterEach(() => {
    cleanup()
    current = null
  })

  it('lê o status do cache do main e mostra os números inteiros, sem encolher', async () => {
    current = OK
    render(<Connected />)
    expect(await screen.findByTestId('usage-5h')).toHaveTextContent('5h 42%')
    expect(screen.getByTestId('usage-7d')).toHaveTextContent('7d 13%')

    const slot = screen.getByTestId('usage-widget')
    expect(slot).toBeVisible()
    expect(slot).toHaveAttribute('title', '5h 42% · 7d 13%')
    expect(slot).toHaveClass('shrink-0', 'whitespace-nowrap', 'text-label')
    expect(slot).not.toHaveClass('shrink', '@container/usage')
    expect(screen.getByRole('group', { name: 'Uso do Claude' })).toBe(slot)
  })

  it('números na fonte da UI com algarismos tabulares, não em mono', () => {
    render(<UsageWidget status={OK} />)
    const numbers = screen.getByTestId('usage-5h').parentElement!
    expect(numbers).toHaveClass('numeric-tabular')
    expect(numbers).not.toHaveClass('font-mono')
  })

  it('sem modo só-ícone: hidden tira o medidor inteiro', () => {
    render(<UsageWidget status={OK} hidden />)
    expect(screen.getByTestId('usage-widget')).not.toBeVisible()
    expect(screen.queryByRole('img')).toBeNull()
    expect(document.querySelector('svg')).toBeNull()
  })

  it('sem login, o aviso no lugar dos números', () => {
    render(<UsageWidget status={NO_TOKEN} />)
    expect(screen.getByText('Entre no Claude Code')).toBeVisible()
    expect(screen.queryByTestId('usage-5h')).toBeNull()
  })

  it('usageText é o texto à vista (a toolbar mede de novo quando ele muda)', () => {
    expect(usageText(null)).toBe('—')
    expect(usageText(NO_TOKEN)).toBe('Entre no Claude Code')
    expect(usageText({ state: 'ok', fetchedAt: 1 })).toBe('Indisponível')
    expect(usageText(OK)).toBe('5h 42% · 7d 13%')
    expect(usageText({ ...OK, stale: true })).toBe('5h 42% · 7d 13% (desatualizado)')
  })
})
