import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import BatonMemory from './BatonMemory'

const query = vi.hoisted(() => vi.fn())
vi.mock('@/lib/ipc', () => ({ aiMemoryApi: { query } }))

it('só busca por iniciativa do usuário e inclui apenas o trecho marcado, com fonte e data', async () => {
  const onAppend = vi.fn()
  query.mockResolvedValueOnce({
    status: 'ok',
    queriedAt: '2026-10-19T19:00:00.000Z',
    hits: [
      { source: 'demo/app/notes/a.md', snippet: 'primeiro' },
      { source: 'demo/app/notes/b.md', snippet: 'segundo' },
    ],
  })
  render(<BatonMemory sessionId="s1" onAppend={onAppend} />)
  fireEvent.click(screen.getByText('Consultar memória do projeto'))
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '  sincronizar  ' } })
  expect(query).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  const boxes = await screen.findAllByRole('checkbox')
  expect(query).toHaveBeenCalledWith('s1', 'sincronizar')
  expect(screen.getByRole('button', { name: /Adicionar/ })).toBeDisabled()
  expect(boxes[1]).not.toBeChecked()
  fireEvent.click(boxes[1])
  expect(onAppend).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Adicionar/ }))
  const text = onAppend.mock.calls[0][0]
  expect(text).toContain('2026-10-19')
  expect(text).toContain('demo/app/notes/b.md\n> segundo')
  expect(text).not.toContain('primeiro')
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('mantém a passagem disponível sem expor a exceção do IPC', async () => {
  const onAppend = vi.fn()
  query.mockRejectedValueOnce(new Error('credencial privada'))
  render(<BatonMemory sessionId="s2" onAppend={onAppend} />)
  fireEvent.click(screen.getByText('Consultar memória do projeto'))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'erro' } })
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }))
  expect(await screen.findByText(/continuar com o briefing/)).toBeVisible()
  expect(screen.queryByText(/credencial privada/)).toBeNull()
  expect(onAppend).not.toHaveBeenCalled()
})
