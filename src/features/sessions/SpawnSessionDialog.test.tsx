import { act, render, screen, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexModel } from '../../../shared/codex-native'
import type { LiveSessionInfo, Repo } from '../../../shared/types/ipc'

const codexModels = vi.fn().mockResolvedValue([])
const getPref = vi.fn().mockResolvedValue(null)
const setPref = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc', () => ({
  sessionsApi: { codexModels },
  prefsApi: { get: getPref, set: setPref },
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
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      provider: 'claude',
      permissionMode: 'acceptEdits',
    })
  })
})

describe('SpawnSessionDialog — nova sessão comum', () => {
  async function selectCodex() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    })
  }

  it('oferece Codex sem fluxo de filha e mantém nome, feature e somente leitura', async () => {
    const { onConfirm } = await setup(undefined, 'feat-42')
    fireEvent.click(screen.getByText('Bypass'))
    await selectCodex()
    fireEvent.click(screen.getByText('Somente leitura'))
    fireEvent.change(screen.getByPlaceholderText('opcional'), {
      target: { value: ' Meu projeto ' },
    })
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
    await selectCodex()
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
    await selectCodex()
    fireEvent.click(screen.getByText('Somente leitura'))
    fireEvent.click(screen.getByText('Claude Code'))
    await selectCodex()
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0].permissionMode).toBe('plan')
  })
})

describe('SpawnSessionDialog — Codex', () => {
  const models: CodexModel[] = [
    { id: 'fast', name: 'Rápido', efforts: ['low', 'medium'], defaultEffort: 'low' },
    {
      id: 'deep',
      name: 'Detalhado',
      efforts: ['medium', 'xhigh', 'ultra'],
      defaultEffort: 'medium',
    },
  ]

  beforeEach(() => {
    codexModels.mockReset().mockResolvedValue(models)
    getPref.mockReset().mockResolvedValue(null)
    setPref.mockClear()
  })

  async function openChat() {
    const { onConfirm } = await setup(undefined, 'feat-42')
    fireEvent.click(screen.getByText('Plano'))
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    expect(screen.getByText('Edita o workspace')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Terminal')).toHaveAttribute('aria-pressed', 'true')
    await act(async () => {
      fireEvent.click(screen.getByText('Chat nativo'))
    })
    expect(codexModels).toHaveBeenCalledTimes(1)
    return onConfirm
  }

  it('deixa modelo e esforço a cargo do Codex sem gravar preferências', async () => {
    const onConfirm = await openChat()
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('')
    expect(screen.getByTestId('spawn-codex-effort')).toBeDisabled()
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toEqual({
      featureId: 'feat-42',
      provider: 'codex',
      paneMode: 'chat',
      codexNative: true,
      permissionMode: 'default',
    })
    expect(setPref).not.toHaveBeenCalled()
  })

  it('usa só os esforços do modelo escolhido e salva o padrão sem permissão por repo', async () => {
    const onConfirm = await openChat()
    const model = await screen.findByTestId('spawn-codex-model')
    fireEvent.change(model, { target: { value: 'fast' } })
    const effort = screen.getByTestId('spawn-codex-effort')
    expect(effort).toHaveValue('')
    fireEvent.change(effort, { target: { value: 'low' } })
    fireEvent.change(model, { target: { value: 'deep' } })
    expect(effort).toHaveValue('')
    expect(screen.queryByRole('option', { name: 'Baixo' })).toBeNull()
    fireEvent.change(effort, { target: { value: 'xhigh' } })
    fireEvent.change(screen.getByPlaceholderText('opcional'), { target: { value: ' Plano ' } })
    fireEvent.click(screen.getByText('Somente leitura'))
    fireEvent.click(screen.getByTestId('spawn-codex-defaults'))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toEqual({
      name: 'Plano',
      featureId: 'feat-42',
      provider: 'codex',
      paneMode: 'chat',
      codexNative: true,
      model: 'deep',
      codexEffort: 'xhigh',
      permissionMode: 'plan',
    })
    expect(setPref).toHaveBeenCalledWith('codex.defaults.repo-1', {
      paneMode: 'chat',
      model: 'deep',
      effort: 'xhigh',
    })
  })

  it('restaura o modelo e esforço salvos apenas no repo atual', async () => {
    getPref.mockImplementation(async (key) =>
      key === 'codex.defaults.repo-1' ? { paneMode: 'chat', model: 'deep', effort: 'xhigh' } : null,
    )
    await setup()
    expect(codexModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Codex'))
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('deep')
    expect(screen.getByTestId('spawn-codex-effort')).toHaveValue('xhigh')
    expect(screen.getByTestId('spawn-codex-defaults')).not.toBeChecked()
  })

  it('abre o Terminal com os padrões da CLI enquanto o catálogo carrega', async () => {
    let finish!: (result: typeof models) => void
    codexModels.mockReturnValueOnce(
      new Promise<typeof models>((resolve) => {
        finish = resolve
      }),
    )
    const onConfirm = await openChat()
    expect(screen.getByText('Abrir')).toBeDisabled()
    fireEvent.click(screen.getByText('Terminal'))
    fireEvent.click(screen.getByTestId('spawn-codex-defaults'))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ paneMode: 'terminal' })
    expect(setPref).toHaveBeenCalledWith('codex.defaults.repo-1', { paneMode: 'terminal' })
    expect(onConfirm.mock.calls[0][0].model).toBeUndefined()
    expect(onConfirm.mock.calls[0][0].codexEffort).toBeUndefined()
    await act(async () => finish(models))
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('')
  })

  it('preserves the configured effort when selecting a model in Chat', async () => {
    const onConfirm = await openChat()
    fireEvent.change(await screen.findByTestId('spawn-codex-model'), { target: { value: 'deep' } })
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0].model).toBe('deep')
    expect(onConfirm.mock.calls[0][0].codexEffort).toBeUndefined()
  })

  it('saves Terminal model and effort but never the auto-review opt-in', async () => {
    const { onConfirm } = await setup()
    expect(screen.queryByTestId('spawn-codex-model')).toBeNull()
    fireEvent.click(screen.getByText('Codex'))
    fireEvent.change(await screen.findByTestId('spawn-codex-model'), { target: { value: 'deep' } })
    fireEvent.change(screen.getByTestId('spawn-codex-effort'), { target: { value: 'ultra' } })
    const review = screen.getByTestId('spawn-codex-auto-review')
    expect(review).not.toBeChecked()
    fireEvent.click(review)
    fireEvent.click(screen.getByTestId('spawn-codex-defaults'))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toEqual({
      provider: 'codex',
      permissionMode: 'default',
      paneMode: 'terminal',
      model: 'deep',
      codexEffort: 'ultra',
      codexAutoReview: true,
    })
    expect(setPref).toHaveBeenCalledWith('codex.defaults.repo-1', {
      paneMode: 'terminal',
      model: 'deep',
      effort: 'ultra',
    })
  })

  it('restores Terminal defaults, shares selections with Chat and resets review on mode change', async () => {
    getPref.mockResolvedValue({ paneMode: 'terminal', model: 'deep', effort: 'ultra' })
    const { onConfirm } = await setup()
    fireEvent.click(screen.getByText('Codex'))
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('deep')
    expect(screen.getByTestId('spawn-codex-effort')).toHaveValue('ultra')
    fireEvent.click(screen.getByTestId('spawn-codex-auto-review'))
    fireEvent.click(screen.getByText('Somente leitura'))
    expect(screen.queryByTestId('spawn-codex-auto-review')).toBeNull()
    fireEvent.click(screen.getByText('Edita o workspace'))
    expect(screen.getByTestId('spawn-codex-auto-review')).not.toBeChecked()
    fireEvent.click(screen.getByTestId('spawn-codex-auto-review'))
    fireEvent.click(screen.getByText('Chat nativo'))
    expect(screen.queryByTestId('spawn-codex-auto-review')).toBeNull()
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      codexNative: true,
      model: 'deep',
      codexEffort: 'ultra',
    })
    expect(onConfirm.mock.calls[0][0].codexAutoReview).toBeUndefined()
  })

  it('aplica o padrão do Codex só ao abrir o agente e descarta modelo removido', async () => {
    getPref.mockResolvedValue({ paneMode: 'chat', model: 'retired', effort: 'high' })
    const { onConfirm } = await setup()
    expect(codexModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Codex'))
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('')
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ codexNative: true, paneMode: 'chat' })
    expect(onConfirm.mock.calls[0][0].model).toBeUndefined()
    expect(onConfirm.mock.calls[0][0].codexEffort).toBeUndefined()
  })

  it('em falha da CLI permite abrir o terminal e bloqueia Enter no chat indisponível', async () => {
    codexModels.mockRejectedValueOnce(new Error('offline'))
    const onConfirm = await openChat()
    expect(await screen.findByRole('alert')).toHaveTextContent(/Terminal/)
    expect(screen.getByText('Abrir')).toBeDisabled()
    fireEvent.keyDown(screen.getByPlaceholderText('opcional'), { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Terminal'))
    fireEvent.click(screen.getByText('Abrir'))
    expect(onConfirm.mock.calls[0][0]).toEqual({
      provider: 'codex',
      featureId: 'feat-42',
      paneMode: 'terminal',
      permissionMode: 'default',
    })
  })

  it('permite consultar de novo quando o catálogo vem vazio', async () => {
    codexModels.mockResolvedValueOnce([])
    await openChat()
    fireEvent.click(await screen.findByText('Tentar novamente'))
    expect(await screen.findByTestId('spawn-codex-model')).toHaveValue('')
    expect(screen.getByText('Abrir')).toBeEnabled()
  })
})
