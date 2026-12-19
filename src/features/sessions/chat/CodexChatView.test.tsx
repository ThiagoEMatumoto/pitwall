import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexMessage } from '../../../../shared/codex-chat'
import { sessionsApi } from '@/lib/ipc'
import { CodexChatView } from './CodexChatView'

vi.mock('@/lib/ipc', () => ({ sessionsApi: { codexMessages: vi.fn() } }))
vi.mock('@/components/ui/MarkdownViewer', () => ({
  MarkdownViewer: ({ content }: { content: string }) => <p>{content}</p>,
}))

const read = vi.mocked(sessionsApi.codexMessages)
beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
})

it('abre o terminal para permissões e acompanha o chat sem ccSessionId', async () => {
  const toggle = vi.fn()
  read.mockResolvedValueOnce([]).mockResolvedValue([{ role: 'assistant', text: 'Pronto' }])
  render(<CodexChatView sessionId="a" status="waiting" onToggleMode={toggle} />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(read).toHaveBeenCalledWith('a')
  expect(screen.getByText(/aguardando uma confirmação/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Abrir terminal' }))
  expect(toggle).toHaveBeenCalledOnce()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(screen.getByRole('log')).toHaveTextContent('Pronto')
})

it('pausa fora da tela e nunca mostra uma resposta atrasada de outra sessão', async () => {
  let finish!: (messages: CodexMessage[]) => void
  const pending = new Promise<CodexMessage[]>((resolve) => {
    finish = resolve
  })
  read.mockReturnValueOnce(pending).mockResolvedValue([{ role: 'user', text: 'Nova sessão' }])
  const view = render(<CodexChatView sessionId="a" paused />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(read).not.toHaveBeenCalled()
  view.rerender(<CodexChatView sessionId="a" />)
  view.rerender(<CodexChatView sessionId="b" />)
  await act(async () => finish([{ role: 'assistant', text: 'Sessão antiga' }]))
  expect(screen.getByRole('log')).toHaveTextContent('Nova sessão')
  expect(screen.queryByText('Sessão antiga')).toBeNull()
  view.unmount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(read).toHaveBeenCalledTimes(2)
})

it('retenta uma leitura com erro sem revelar mensagens internas do IPC', async () => {
  read
    .mockRejectedValueOnce(new Error('privado'))
    .mockResolvedValue([{ role: 'user', text: 'Olá' }])
  render(<CodexChatView sessionId="a" status="working" />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(screen.getByText(/Não foi possível atualizar/)).toBeVisible()
  expect(screen.queryByText(/privado/)).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200)
  })
  expect(screen.getByRole('log')).toHaveTextContent('Olá')
})
