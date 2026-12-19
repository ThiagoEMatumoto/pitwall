import { act, render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LiveSessionInfo, Repo } from '../../../shared/types/ipc'

// O diálogo puxa features por IPC e prefs persistidas; aqui só interessa a
// SAÍDA nova: "abrir como sessão filha" e o payload que ela entrega ao caller.
vi.mock('@/lib/ipc', () => ({
  featuresApi: { listWithStats: vi.fn().mockResolvedValue([]) },
}))
vi.mock('@/lib/session-prefs-store', () => ({
  loadRepoSessionDefaults: vi.fn().mockResolvedValue(null),
  saveRepoSessionDefaults: vi.fn(),
  clearRepoSessionDefaults: vi.fn(),
  useSessionPrefsStore: {
    getState: () => ({
      load: () => Promise.resolve(),
      defaultModel: '',
      defaultEffort: '',
      defaultPermission: 'default',
      defaultAdvisor: '',
      defaultPaneMode: 'terminal',
    }),
  },
}))

const liveSessions: LiveSessionInfo[] = [
  {
    id: 'sess-mother',
    ccSessionId: 'cc-1',
    name: null,
    title: 'orquestrador',
    status: 'idle',
    repo: { label: 'legal-core' } as Repo,
    projectName: 'lexter',
    projectIcon: null,
    projectColor: null,
    lastActivityAt: null,
    lastText: null,
  },
]
vi.mock('@/store/appStore', () => ({
  useAppStore: (selector: (s: { liveSessions: LiveSessionInfo[] }) => unknown) =>
    selector({ liveSessions }),
}))

const { SpawnSessionDialog } = await import('./SpawnSessionDialog')

const repo = { id: 'repo-1', label: 'legal-core' } as Repo

// act assíncrono: o diálogo resolve prefs/features no mount, e sem esperar esse
// tick o React reclama de update fora de act.
async function setup(onConfirmChild?: ReturnType<typeof vi.fn>, initialFeatureId?: string) {
  const onConfirm = vi.fn()
  await act(async () => {
    render(
      <SpawnSessionDialog
        open
        onClose={() => {}}
        repo={repo}
        onConfirm={onConfirm}
        onConfirmChild={onConfirmChild}
        initialFeatureId={initialFeatureId}
      />,
    )
  })
  return { onConfirm }
}

describe('SpawnSessionDialog — abrir como sessão filha', () => {
  it('não oferece a opção quando o caller não sabe criar filha', async () => {
    await setup(undefined)
    expect(screen.queryByTestId('as-child-toggle')).toBeNull()
  })

  it('marcada, revela campo de tarefa e picker da mãe', async () => {
    await setup(vi.fn())
    expect(screen.queryByTestId('child-task')).toBeNull()
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    expect(screen.getByTestId('child-task')).toBeInTheDocument()
    expect(screen.getByTestId('mother-session-picker')).toBeInTheDocument()
  })

  it('confirma pela saída de filha, com tarefa e mãe escolhida', async () => {
    const onConfirmChild = vi.fn()
    const { onConfirm } = await setup(onConfirmChild)
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    fireEvent.change(screen.getByTestId('child-task'), {
      target: { value: 'refatorar o auth' },
    })
    fireEvent.change(screen.getByTestId('mother-session-picker'), {
      target: { value: 'sess-mother' },
    })
    fireEvent.click(screen.getByText('Abrir como filha'))

    expect(onConfirmChild).toHaveBeenCalledWith({
      task: 'refatorar o auth',
      motherSessionId: 'sess-mother',
      featureId: undefined,
      permission: 'default',
    })
    // A saída normal (abrir aba) NÃO dispara: filha nasce no painel lateral.
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('sem mãe escolhida não confirma (escolha explícita, sem inferir do foco)', async () => {
    const onConfirmChild = vi.fn()
    await setup(onConfirmChild)
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    fireEvent.change(screen.getByTestId('child-task'), { target: { value: 'refatorar' } })
    fireEvent.click(screen.getByText('Abrir como filha'))
    expect(onConfirmChild).not.toHaveBeenCalled()
  })

  it('sem tarefa o botão fica desabilitado (apelido sem escopo não existe)', async () => {
    await setup(vi.fn())
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    expect(screen.getByText('Abrir como filha')).toBeDisabled()
  })
})

describe('SpawnSessionDialog — trocar de provider e voltar', () => {
  it('olhar o Codex e voltar ao Claude restaura a permissão e o "abrir como filha"', async () => {
    const { onConfirm } = await setup(vi.fn())
    fireEvent.click(screen.getByText('Aceitar edições'))
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    fireEvent.click(document.querySelector('[data-provider="codex"]')!)
    fireEvent.click(document.querySelector('[data-provider="claude"]')!)
    expect(screen.getByTestId('as-child-toggle')).toBeChecked()
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ provider: 'claude', permissionMode: 'acceptEdits' })
  })
})

describe('SpawnSessionDialog — nova sessão comum', () => {
  it('oferece Codex sem fluxo de filha e mantém nome, feature e somente leitura', async () => {
    const { onConfirm } = await setup(undefined, 'feat-42')
    fireEvent.click(screen.getByText('Bypass'))
    fireEvent.click(screen.getByRole('button', { name: 'Codex (experimental)' }))
    fireEvent.click(screen.getByText('Somente leitura'))
    fireEvent.change(screen.getByPlaceholderText('opcional'), { target: { value: ' Meu projeto ' } })
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm).toHaveBeenCalledWith({
      name: 'Meu projeto',
      featureId: 'feat-42',
      provider: 'codex',
      paneMode: 'terminal',
      permissionMode: 'plan',
    })
  })

  it('trocar para Codex nunca herda bypass ou opções de filha do Claude', async () => {
    const onConfirmChild = vi.fn()
    const { onConfirm } = await setup(onConfirmChild)
    fireEvent.click(screen.getByText('Bypass'))
    fireEvent.click(screen.getByTestId('as-child-toggle'))
    fireEvent.click(screen.getByRole('button', { name: 'Codex (experimental)' }))
    expect(screen.queryByTestId('as-child-toggle')).toBeNull()
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirmChild).not.toHaveBeenCalled()
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      provider: 'codex',
      paneMode: 'terminal',
      permissionMode: 'default',
    })
  })

  it('ao alternar duas vezes preserva a restrição do Codex', async () => {
    const { onConfirm } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'Codex (experimental)' }))
    fireEvent.click(screen.getByText('Somente leitura'))
    fireEvent.click(screen.getByText('Claude Code'))
    fireEvent.click(screen.getByRole('button', { name: 'Codex (experimental)' }))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0].permissionMode).toBe('plan')
  })
})
