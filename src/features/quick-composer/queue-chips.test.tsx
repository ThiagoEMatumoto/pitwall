import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptQueueSnapshot, QueuedPrompt } from '../../../shared/types/send-prompt'

const cancel = vi.fn(() => Promise.resolve(true))
vi.mock('@/lib/ipc', () => ({
  sendToApi: { cancel },
  sessionsApi: {},
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
}))
vi.mock('@/store/appStore', () => ({
  pendingEndSessionIds: () => new Set<string>(),
  useAppStore: (sel: (s: unknown) => unknown) => sel({ liveSessions: [], panes: [] }),
}))

const { QueueChips } = await import('./QuickComposer')

const item = (over: Partial<QueuedPrompt> = {}): QueuedPrompt => ({
  id: 'q1',
  sessionId: 's1',
  text: 'segue',
  createdAt: 1,
  expiresAt: 2,
  heldByMenu: 0,
  heldReason: null,
  ...over,
})
const show = (q: QueuedPrompt) =>
  render(<QueueChips queue={{ items: [q] } as PromptQueueSnapshot} targets={[]} />)
const cancelButton = () => screen.queryByRole('button', { name: 'Cancelar mensagem na fila' })

beforeEach(() => cancel.mockClear())

describe('QueueChips', () => {
  it('item na fila do Pitwall pode ser cancelado', () => {
    show(item())
    fireEvent.click(cancelButton()!)
    expect(cancel).toHaveBeenCalledWith('q1')
    expect(screen.queryByText('Codex já recebeu')).toBeNull()
  })

  it('item aceito pelo Codex não tem X e diz por quê', () => {
    show(item({ accepted: true }))
    expect(cancelButton()).toBeNull()
    expect(screen.getByText('Codex já recebeu')).toBeInTheDocument()
  })
})
