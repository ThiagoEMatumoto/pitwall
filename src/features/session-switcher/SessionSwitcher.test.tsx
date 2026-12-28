import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { LiveSessionInfo } from '../../../shared/types/ipc'

const listEndedGlobal = vi.fn<() => Promise<LiveSessionInfo[]>>()
const resumeCodexFromHistory = vi.fn().mockResolvedValue(undefined)
const resumeSession = vi.fn().mockResolvedValue(undefined)
const onClose = vi.fn()

const empty = async () => []
Object.assign(window, {
  api: {
    sessions: { listEndedGlobal, listFeatureIndex: empty },
    sessionGraph: {
      onUpdated: () => () => {},
      get: async () => ({ nodes: [], lanes: [], edges: [] }),
    },
    motherPins: { onUpdated: vi.fn(), onRestart: vi.fn(), list: empty },
    features: { listWithStats: empty, list: empty },
    projects: { list: empty },
    tasks: { list: empty },
    ccConfigs: { listLauncherItems: empty },
    prefs: { get: vi.fn() },
  },
})
HTMLElement.prototype.scrollIntoView = vi.fn()

const { SessionSwitcher } = await import('./SessionSwitcher')
const { CommandPalette } = await import('../command-palette/CommandPalette')
const { useAppStore } = await import('@/store/appStore')
const { useToastStore } = await import('@/features/notifications/toast-store')

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ resumeCodexFromHistory, resumeSession })
  useToastStore.setState({ toasts: [] })
})

function ended(id: string, overrides: Partial<LiveSessionInfo> = {}): LiveSessionInfo {
  return {
    id,
    ccSessionId: 'cc-' + id,
    status: 'ended',
    name: id,
    title: null,
    repo: null,
    projectName: 'Pitwall',
    projectColor: null,
    projectIcon: null,
    lastActivityAt: null,
    lastText: null,
    isResumable: true,
    ...overrides,
  }
}

const child = ended('Revisão', { provider: 'codex', isChild: true, motherTitle: 'Projeto X' })
const mother = ended('Projeto X', { provider: 'claude', isMother: true })
const unavailable = ended('Sem histórico', { provider: 'codex', isResumable: false })
const firstPage = Array.from({ length: 50 }, (_, i) => ended('Item ' + i))

function showHistory() {
  render(<SessionSwitcher open onClose={onClose} />)
  expect(listEndedGlobal).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Encerradas' }))
  return screen.getByRole('textbox')
}

it('filters all pages by provider and role, then resumes Codex by internal id', async () => {
  listEndedGlobal.mockResolvedValue([...firstPage, mother, child, unavailable])
  const input = showHistory()
  await screen.findByText('Mostrar mais')
  expect(screen.getAllByRole('listitem')).toHaveLength(50)
  expect(screen.queryByText(child.id)).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Provedor'), { target: { value: 'codex' } })
  expect(screen.queryByText(mother.id)).not.toBeInTheDocument()
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  fireEvent.change(screen.getByLabelText('Papel'), { target: { value: 'child' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(screen.getByRole('listitem')).toHaveTextContent(/Codex.*Filha/i)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(resumeCodexFromHistory).toHaveBeenCalledWith(child.id)
  expect(resumeSession).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalledOnce()
  expect(listEndedGlobal).toHaveBeenCalledOnce()
})

it('keeps keyboard navigation aligned when more results are revealed', async () => {
  listEndedGlobal.mockResolvedValue([...firstPage, unavailable, mother])
  const input = showHistory()
  fireEvent.click(await screen.findByText('Mostrar mais'))
  expect(screen.getByText(unavailable.id).closest('button')).toBeDisabled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onClose).not.toHaveBeenCalled()
  expect(resumeCodexFromHistory).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(resumeSession).toHaveBeenCalledWith(null, 'Pitwall', null, null, mother.ccSessionId)
})

it('offers a retry on failure and ignores a stale response after switching tabs', async () => {
  let resolveFirst!: (items: LiveSessionInfo[]) => void
  listEndedGlobal
    .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([child])
  showHistory()
  fireEvent.click(screen.getByText('Ativas'))
  fireEvent.click(screen.getByText('Encerradas'))
  fireEvent.click(await screen.findByText('Tentar novamente'))
  await screen.findByText(child.id)
  await act(async () => resolveFirst([mother]))
  expect(screen.getByText(child.id)).toBeInTheDocument()
})

it('limits palette results after matching, skips unavailable items and reports resume errors', async () => {
  listEndedGlobal.mockResolvedValue([...firstPage, unavailable, child])
  resumeCodexFromHistory.mockRejectedValueOnce(new Error('Conversa já aberta.'))
  render(<CommandPalette open onClose={onClose} onOpenSettings={vi.fn()} onNewSession={vi.fn()} />)
  await screen.findByText(firstPage[0].id)
  expect(screen.queryByText(child.id)).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'codex' } })
  expect(screen.queryByText(unavailable.id)).not.toBeInTheDocument()
  fireEvent.click(screen.getByText(child.id))
  expect(resumeCodexFromHistory).toHaveBeenCalledWith(child.id)
  await waitFor(() => expect(useToastStore.getState().toasts[0]?.body).toBe('Conversa já aberta.'))
})
