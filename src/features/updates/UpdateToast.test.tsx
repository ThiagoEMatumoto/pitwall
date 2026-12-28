import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../shared/types/ipc'

const api = vi.hoisted(() => ({
  onStatus: vi.fn((_handler: (s: UpdateStatus) => void) => () => {}),
  getStatus: vi.fn<() => Promise<UpdateStatus | null>>(),
  check: vi.fn(),
  apply: vi.fn(),
}))
vi.mock('@/lib/ipc', () => ({ updatesApi: api }))

const available = { state: 'available', version: '1.2.3' } as const
const emit = (status: UpdateStatus) => act(() => api.onStatus.mock.calls.at(-1)![0](status))

async function mount() {
  const { UpdateSettings, UpdateToast, useUpdateStatusFeed } = await import('./UpdateToast')
  function Feed() {
    useUpdateStatusFeed()
    return <UpdateToast />
  }
  await act(async () => {
    render(<Feed />)
  })
  return UpdateSettings
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.resetModules()
})

it('recovers a missed boot notice and keeps the action in Settings after dismissal', async () => {
  api.getStatus.mockResolvedValue(available)
  const Settings = await mount()
  expect(await screen.findByText(/v1.2.3 disponível/i)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }))
  emit(available)
  expect(screen.queryByText(/v1.2.3/)).toBeNull()
  render(<Settings />)
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }))
  expect(api.apply).toHaveBeenCalledOnce()
  cleanup()
  await mount()
  emit({ ...available, version: '1.2.4' })
  expect(await screen.findByText(/v1.2.4/)).toBeVisible()
})

it('ignores a late boot snapshot after a progress event', async () => {
  let resolve!: (status: UpdateStatus) => void
  api.getStatus.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await mount()
  emit({ state: 'downloading', percent: 42 })
  await act(async () => resolve(available))
  expect(screen.getByText(/42%/)).toBeVisible()
  expect(screen.queryByText(/v1.2.3/)).toBeNull()
})

it('shows manual check results inline, including offline failures, without download prompts', async () => {
  api.getStatus.mockResolvedValue(null)
  const Settings = await mount()
  render(<Settings />)
  api.check.mockResolvedValueOnce('error').mockResolvedValueOnce('current')
  const button = screen.getByRole('button', { name: 'Verificar atualizações' })
  fireEvent.click(button)
  expect(await screen.findByText(/Não foi possível verificar/)).toBeVisible()
  fireEvent.click(button)
  expect(await screen.findByText(/Pitwall está atualizado/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Atualizar' })).toBeNull()
  expect(api.apply).not.toHaveBeenCalled()
})
