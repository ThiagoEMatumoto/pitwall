import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { CodexHistoryItem } from '../../../shared/types/ipc'

const { codexHistory, resumeCodexFromHistory } = vi.hoisted(() => ({
  codexHistory: vi.fn(),
  resumeCodexFromHistory: vi.fn(),
}))

vi.mock('@/lib/ipc', () => ({ sessionsApi: { codexHistory } }))
vi.mock('@/store/appStore', () => ({
  useAppStore: { getState: () => ({ resumeCodexFromHistory }) },
}))

import { CodexHistory } from './CodexHistory'

function item(i: number): CodexHistoryItem {
  return {
    sessionId: String(i),
    title: 'Sessão ' + i,
    project: 'Revisão',
    startedAt: Date.now(),
    available: true,
    isMother: i === 50,
    isChild: i === 1,
  }
}

function openHistory() {
  fireEvent.click(screen.getByRole('button', { name: 'Retomar Codex' }))
}

beforeEach(() => vi.clearAllMocks())

it('pesquisa por projeto ou título, filtra o papel e retoma uma conversa após as primeiras 50', async () => {
  codexHistory.mockResolvedValue(Array.from({ length: 51 }, (_, i) => item(i)))
  render(
    <StrictMode>
      <CodexHistory />
    </StrictMode>,
  )
  openHistory()
  expect(await screen.findAllByRole('listitem')).toHaveLength(50)
  expect(screen.queryByLabelText('Provedor')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /Mostrar mais/ }))
  expect(screen.getAllByRole('listitem')).toHaveLength(51)
  const search = screen.getByLabelText('Buscar sessões do Codex')
  fireEvent.change(search, { target: { value: 'sessao 50' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  fireEvent.change(search, { target: { value: 'revisao' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(50)
  fireEvent.change(screen.getByLabelText('Papel'), { target: { value: 'mother' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /Sessão 50.*Retomar/ }))
  expect(resumeCodexFromHistory).toHaveBeenCalledWith('50')
  await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument())
  expect(codexHistory).toHaveBeenCalledTimes(1)
})

it('mantém a consulta atual se a anterior terminar após reabrir o histórico', async () => {
  let finish!: (rows: CodexHistoryItem[]) => void
  codexHistory.mockReturnValueOnce(
    new Promise<CodexHistoryItem[]>((resolve) => {
      finish = resolve
    }),
  )
  codexHistory.mockResolvedValueOnce([{ ...item(2), available: false }])
  render(<CodexHistory />)
  openHistory()
  await waitFor(() => expect(codexHistory).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
  openHistory()
  expect(await screen.findByRole('button', { name: /Sessão 2.*Indisponível/ })).toBeDisabled()
  await act(async () => finish([item(1)]))
  expect(screen.queryByText('Sessão 1')).not.toBeInTheDocument()
  expect(screen.getByText('Sessão 2')).toBeInTheDocument()
})

it('avisa quando a consulta falha sem ficar carregando', async () => {
  codexHistory.mockRejectedValueOnce(new Error('IPC')).mockResolvedValueOnce([item(4)])
  render(<CodexHistory />)
  openHistory()
  expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível consultar')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  expect(await screen.findByText('Sessão 4')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
