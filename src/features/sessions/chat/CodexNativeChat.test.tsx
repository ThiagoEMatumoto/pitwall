import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { CodexNativeState } from '../../../../shared/codex-native'
import type { LiveSessionInfo, Session } from '../../../../shared/types/ipc'

const api = vi.hoisted(() => {
  const inert = new Proxy(
    {},
    {
      get: (_, key: string) => (key.startsWith('on') ? () => () => {} : async () => null),
    },
  )
  const listeners = new Set<(id: string) => void>()
  const sessions = {
    codexNativeState: vi.fn<() => Promise<CodexNativeState | null>>(),
    onCodexNativeChanged: (listener: (id: string) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    rename: vi.fn(async () => {}),
    codexSend: vi.fn(async () => {}),
    codexInterrupt: vi.fn(async () => {}),
    codexAnswer: vi.fn(async () => {}),
    write: vi.fn(),
  }
  Object.assign(window, {
    api: new Proxy(
      { sessions: Object.assign(Object.create(inert), sessions) },
      {
        get: (target, key) => Reflect.get(target, key) ?? inert,
      },
    ),
  })
  return { ...sessions, listeners }
})
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {} }))
vi.mock('@/features/quick-composer/quick-composer-store', () => ({ useSendTargets: () => [] }))
vi.mock('@/components/ui/MarkdownViewer', () => ({
  MarkdownViewer: ({ content }: { content: string }) => <p>{content}</p>,
}))
vi.mock('../useSessionFeature', () => ({ useSessionFeature: () => null }))
vi.mock('../useSession', () => ({
  useSession: () => {
    throw new Error('unexpected PTY')
  },
}))
vi.mock('../BatonDialog', () => ({ BatonDialog: () => null }))
vi.mock('@/features/handoffs/AdoptSessionDialog', () => ({
  AdoptSessionDialog: ({ open, codex }: { open: boolean; codex?: boolean }) =>
    open ? <p>adotar {codex ? 'codex' : 'claude'}</p> : null,
}))
vi.mock('../SessionHeader', () => ({
  SessionHeader: (props: React.ComponentProps<typeof import('../SessionHeader').SessionHeader>) => (
    <>
      {props.isNamed && (
        <button
          title={props.titleHint ?? undefined}
          onClick={() => props.onCommitRename('Meu título')}
        >
          {props.displayTitle}
        </button>
      )}
      {props.onToggleMode && <button>Terminal</button>}
      {props.onAdopt && <button onClick={props.onAdopt}>Tornar sessão filha</button>}
    </>
  ),
}))
import { Terminal } from '../Terminal'
import { useAppStore } from '@/store/appStore'

const session: Session = {
  id: 'native',
  provider: 'codex',
  codexNative: true,
  title: null,
  titleSource: null,
  ccSessionId: null,
  paneId: null,
  repoId: null,
  status: 'running',
  startedAt: 0,
  endedAt: null,
}
const live: LiveSessionInfo = {
  id: session.id,
  ccSessionId: session.id,
  provider: 'codex',
  codexNative: true,
  name: null,
  title: null,
  status: 'idle',
  repo: null,
  projectName: null,
  projectIcon: null,
  projectColor: null,
  lastActivityAt: null,
  lastText: null,
}
const idle: CodexNativeState = {
  status: 'idle',
  model: 'demo-model',
  messages: [{ role: 'user', text: 'Olá' }],
  approvals: [],
  error: null,
  activityAt: 1,
}
function pane(chrome: 'full' | 'bare' = 'full', onTitleChange?: (title: string) => void) {
  return (
    <Terminal
      session={session}
      mode="terminal"
      chrome={chrome}
      onTitleChange={onTitleChange}
      repoLabel="repo"
      repoPath="/tmp"
      projectName="demo"
      onClose={vi.fn()}
      onToggleMode={vi.fn()}
    />
  )
}
async function update(state: CodexNativeState, id = session.id) {
  api.codexNativeState.mockResolvedValue(state)
  await act(async () => {
    for (const listener of api.listeners) listener(id)
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ liveSessions: [] })
  api.codexNativeState.mockResolvedValue(idle)
})

it('shows measured tokens and the actual Codex context window when reported', async () => {
  render(pane())
  await screen.findByText('Olá')
  await update({ ...idle, usage: { total: 8020, output: 20, context: 420, limit: 10000 } })
  expect(screen.getByText('8.0k tokens · 4% de contexto')).toBeVisible()
})

it('gives the tab the session name on open, without repeating it when the host re-renders', async () => {
  const onTitleChange = vi.fn()
  const named = (title: string) => (
    <Terminal
      session={{ ...session, title }}
      repoLabel="repo"
      repoPath="/tmp"
      projectName="demo"
      onClose={vi.fn()}
      onTitleChange={(next) => onTitleChange(next)}
    />
  )
  const view = render(named('otavio-revise-entrega'))
  await screen.findByText('Olá')
  view.rerender(named('otavio-revise-entrega'))
  expect(onTitleChange.mock.calls).toEqual([['otavio-revise-entrega']])
  view.rerender(named('marina-revise-entrega'))
  expect(onTitleChange).toHaveBeenLastCalledWith('marina-revise-entrega')
})

it('updates the native header and tab when Codex gets a title, then honors a manual rename', async () => {
  const onTitleChange = vi.fn()
  render(pane('full', onTitleChange))
  await screen.findByText('Olá')
  expect(onTitleChange).toHaveBeenLastCalledWith('repo')
  act(() => useAppStore.setState({ liveSessions: [{ ...live, autoTitle: 'Ajustar filtros' }] }))
  const rename = screen.getByRole('button', { name: 'Ajustar filtros' })
  expect(rename).toHaveAttribute('title', expect.stringContaining('automático'))
  expect(onTitleChange).toHaveBeenLastCalledWith('Ajustar filtros')
  fireEvent.click(rename)
  await screen.findByRole('button', { name: 'Meu título' })
  expect(api.rename).toHaveBeenCalledWith(session.id, 'Meu título')
  act(() => useAppStore.setState({ liveSessions: [{ ...live, autoTitle: 'Novo tema' }] }))
  expect(screen.getByRole('button', { name: 'Meu título' })).not.toHaveAttribute('title')
  expect(onTitleChange).toHaveBeenLastCalledWith('Meu título')
})

it('keeps the manual name or child alias even when an earlier automatic title is present', async () => {
  useAppStore.setState({ liveSessions: [{ ...live, autoTitle: 'Título anterior' }] })
  render(
    <Terminal
      session={{ ...session, title: 'otavio-revise-entrega', titleSource: 'manual' }}
      repoLabel="repo"
      repoPath="/tmp"
      projectName="demo"
      onClose={vi.fn()}
    />,
  )
  await screen.findByText('Olá')
  expect(screen.getByRole('button', { name: 'otavio-revise-entrega' })).not.toHaveAttribute('title')
  expect(screen.queryByText('Título anterior')).toBeNull()
})

it('opens in chat even when the host requests a terminal, and sends a native turn', async () => {
  const view = render(pane())
  expect(await screen.findByText('Olá')).toBeVisible()
  expect(screen.getByTestId('session-pane')).toHaveAttribute('data-pane-mode', 'chat')
  expect(screen.queryByRole('button', { name: 'Terminal' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Inserir sem enviar' })).toBeNull()
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: 'revisar alterações' } })
  fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
  await waitFor(() => expect(box).toHaveValue(''))
  expect(api.codexSend).toHaveBeenCalledWith('native', 'revisar alterações')
  expect(api.write).not.toHaveBeenCalled()
  view.unmount()
  expect(api.listeners.size).toBe(0)
})

it.each(['accept', 'decline'] as const)(
  'requires an explicit decision for a specific approval (%s)',
  async (decision) => {
    render(pane('bare'))
    await screen.findByText('Olá')
    expect(screen.getByText('demo-model')).toBeVisible()
    await update({
      ...idle,
      status: 'waiting',
      approvals: [
        {
          kind: decision === 'accept' ? 'command' : 'file',
          id: 'request-1',
          detail: 'demo action',
          reason: 'Rodar a suíte',
          cwd: '/tmp/demo',
        },
      ],
    })
    expect(screen.getByText('demo action')).toBeVisible()
    expect(screen.getByText(/Rodar a suíte/)).toBeVisible()
    expect(screen.getByText(/\/tmp\/demo/)).toBeVisible()
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'aguardar' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(api.codexSend).not.toHaveBeenCalled()
    expect(api.codexAnswer).not.toHaveBeenCalled()
    expect(box).toHaveValue('aguardar')
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: decision === 'accept' ? 'Permitir uma vez' : 'Recusar',
        }),
      )
    })
    expect(api.codexAnswer).toHaveBeenCalledWith('native', 'request-1', decision)
    expect(api.write).not.toHaveBeenCalled()
  },
)

it('ignores another session and interrupts a working turn without sending Ctrl+C', async () => {
  render(pane('bare'))
  await screen.findByText('Olá')
  await update({ ...idle, status: 'working' }, 'other')
  expect(screen.queryByRole('button', { name: 'Interromper' })).toBeNull()
  await update({ ...idle, status: 'working' })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Interromper' }))
  })
  expect(api.codexInterrupt).toHaveBeenCalledWith('native')
  expect(api.write).not.toHaveBeenCalled()
})

it('keeps an unsent draft and allows a retry after a rejected turn', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    api.codexSend.mockRejectedValueOnce(new Error('IPC error'))
    render(pane())
    await screen.findByText('Olá')
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: 'revisar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    expect(await screen.findByText(/rascunho foi mantido/)).toBeVisible()
    expect(box).toHaveValue('revisar')
    expect(screen.queryByText(/IPC error/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await waitFor(() => expect(box).toHaveValue(''))
    expect(api.codexSend).toHaveBeenCalledTimes(2)
  } finally {
    log.mockRestore()
  }
})

it('disables stale approval actions on a read failure and keeps messages on exit', async () => {
  render(pane())
  await screen.findByText('Olá')
  await update({
    ...idle,
    status: 'waiting',
    approvals: [
      {
        kind: 'command',
        id: 'request-2',
        detail: 'ls',
        reason: null,
        cwd: null,
      },
    ],
  })
  api.codexNativeState.mockRejectedValueOnce(new Error('IPC error'))
  await update(idle)
  expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível atualizar')
  expect(screen.getByRole('button', { name: 'Permitir uma vez' })).toBeDisabled()
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: 'draft' } })
  api.codexNativeState.mockResolvedValueOnce(null)
  await update(idle)
  expect(screen.getByRole('alert')).toHaveTextContent('encerrada')
  expect(box).toHaveValue('draft')
  expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled()
  expect(screen.queryByTestId('codex-approval')).toBeNull()
  expect(screen.getByRole('log')).toHaveTextContent('Olá')
})

it('offers to turn an idle session into a child', async () => {
  render(pane())
  await screen.findByText('Olá')
  fireEvent.click(screen.getByText('Tornar sessão filha'))
  expect(screen.getByText('adotar codex')).toBeInTheDocument()
})

it('records in the conversation what Pitwall decided by itself', async () => {
  render(pane())
  await screen.findByText('Olá')
  await update({
    ...idle,
    messages: [...idle.messages, { role: 'notice', text: 'Permitido automaticamente: git add a' }],
  })
  expect(within(screen.getByRole('log')).getByTestId('codex-notice')).toHaveTextContent('git add a')
})

it('names the host and protocol of a network request before the user decides', async () => {
  render(pane())
  await screen.findByText('Olá')
  await update({
    ...idle,
    status: 'waiting',
    approvals: [
      {
        kind: 'command',
        id: 'request-net',
        detail: 'git push origin feat/x',
        reason: null,
        cwd: null,
        network: { host: 'github.com', protocol: 'https' },
      },
    ],
  })
  const approval = screen.getByTestId('codex-approval')
  expect(approval).toHaveTextContent('Permitir acesso à rede?')
  expect(approval).toHaveTextContent('github.com')
  expect(approval).toHaveTextContent('https')
  fireEvent.click(screen.getByRole('button', { name: 'Permitir uma vez' }))
  await waitFor(() =>
    expect(api.codexAnswer).toHaveBeenCalledWith(expect.any(String), 'request-net', 'accept'),
  )
})
