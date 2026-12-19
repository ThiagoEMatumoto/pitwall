import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Prefs em memória: o mesmo get/set que o main expõe, sem IPC.
const { prefs } = vi.hoisted(() => ({ prefs: new Map<string, unknown>() }))
vi.mock('@/lib/ipc', () => ({
  gpuApi: { status: () => new Promise(() => {}) },
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
  sessionsApi: {},
  prefsApi: {
    get: (key: string) => Promise.resolve(prefs.has(key) ? prefs.get(key) : null),
    set: (key: string, value: unknown) => {
      prefs.set(key, value)
      return Promise.resolve()
    },
  },
}))

// Quantas sessões esperam você (ponto dos Projetos); 0 nos demais casos.
const { waiting } = vi.hoisted(() => ({ waiting: { count: 0 } }))
vi.mock('@/features/session-switcher/useWaitingCount', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/session-switcher/useWaitingCount')>()),
  useWaitingCount: () => waiting.count,
}))

const { Sidebar } = await import('./Sidebar')
const { useShellSidebarStore, SIDEBAR_COLLAPSED_KEY } = await import('./sidebar-store')
const { useAppStore } = await import('@/store/appStore')

function resetSidebarStore() {
  useShellSidebarStore.setState({ collapsed: false, loaded: false })
}

describe('Sidebar', () => {
  beforeEach(() => {
    prefs.clear()
    resetSidebarStore()
    useAppStore.setState({ area: 'overview', liveSessions: [] })
  })

  // O pulso do Ápice oscila a opacidade (0.75–1) e desbotava o âmbar (#C89D40 no
  // Claro): o ponto é estático e cheio, na mesma cor de atenção do resto do shell.
  it.each([false, true])(
    'aguardando você: ponto cheio em flag-attention-fill, sem pulso (recolhida=%s)',
    (collapsed) => {
      waiting.count = 2
      useShellSidebarStore.setState({ collapsed, loaded: true })
      try {
        render(<Sidebar onOpenSettings={() => {}} />)
        const dot = screen.getByRole('img', { name: '2 aguardando você' })
        expect(dot.querySelector('.pw-pulse, .pw-ring')).toBeNull()
        const fill = dot.querySelector('span')
        expect(fill?.getAttribute('style')).toContain('var(--color-flag-attention-fill)')
      } finally {
        waiting.count = 0
      }
    },
  )

  it('reabrir a barra compacta não grava nem substitui a preferência da janela larga', () => {
    useShellSidebarStore.setState({ collapsed: false, loaded: true })
    const temporary = { collapsed: true, toggle: vi.fn() }
    const { rerender } = render(<Sidebar onOpenSettings={() => {}} temporary={temporary} />)
    fireEvent.click(screen.getByRole('button', { name: 'Expandir barra lateral' }))
    expect(temporary.toggle).toHaveBeenCalledOnce()
    expect(prefs.has(SIDEBAR_COLLAPSED_KEY)).toBe(false)
    rerender(<Sidebar onOpenSettings={() => {}} />)
    expect(screen.getByRole('button', { name: 'Recolher barra lateral' })).toBeInTheDocument()
  })

  it('mostra as 12 áreas atuais, nas 4 seções e na ordem do contrato', () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    const order = (section: string) =>
      within(screen.getByTestId(`sidebar-section-${section}`))
        .getAllByRole('button')
        .map((b) => b.dataset.testid)
    expect(order('work')).toEqual(['rail-overview', 'rail-room', 'rail-projects'])
    expect(order('plan')).toEqual([
      'rail-features',
      'rail-objectives',
      'rail-tasks',
      'rail-handoffs',
    ])
    expect(order('create')).toEqual(['rail-design', 'rail-diagrams', 'rail-architecture'])
    expect(order('system')).toEqual(['rail-cc-configs', 'rail-metrics'])
    for (const title of ['Trabalho', 'Planejar', 'Criar', 'Sistema']) {
      expect(screen.getByText(title)).toBeInTheDocument()
    }
  })

  it('clicar num item troca a área e marca o item ativo', () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    fireEvent.click(screen.getByTestId('rail-metrics'))
    expect(useAppStore.getState().area).toBe('metrics')
    expect(screen.getByTestId('rail-metrics')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByTestId('rail-overview')).not.toHaveAttribute('aria-current')
  })

  it('rótulo de grupo é o único caps: caption semibold dim, uppercase + tracking-caps', () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    const label = screen.getByTestId('sidebar-section-label-work')
    expect(label).toHaveTextContent('Trabalho')
    expect(label).toHaveClass(
      'text-caption',
      'font-semibold',
      'text-text-dim',
      'uppercase',
      'tracking-caps',
    )
    expect(label.className).not.toMatch(/font-display|tracking-\[/)
  })

  it('item ativo: só o preenchimento e o ícone em accent, sem a barra laranja', () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    const active = screen.getByTestId('rail-overview')
    expect(active).toHaveClass('bg-fill-active')
    expect(active.className).not.toMatch(/shadow-\[inset/)
    expect(active.querySelector('svg')).toHaveClass('text-accent')
    const idle = screen.getByTestId('rail-metrics')
    expect(idle).not.toHaveClass('bg-fill-active')
    expect(idle.querySelector('svg')).not.toHaveClass('text-accent')
  })

  it('a lista não rola na horizontal (badge que escapa não vira pílula no rodapé)', () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    expect(screen.getByTestId('sidebar-scroll')).toHaveClass('overflow-x-hidden', 'overflow-y-auto')
  })

  it('recolher vira rail de ícones com tooltip e grava a escolha nas prefs', async () => {
    render(<Sidebar onOpenSettings={() => {}} />)
    await waitFor(() => expect(useShellSidebarStore.getState().loaded).toBe(true))
    expect(screen.getByText('Features')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('sidebar-collapse'))

    expect(screen.getByTestId('shell-sidebar')).toHaveAttribute('data-collapsed')
    expect(screen.queryByText('Features')).toBeNull()
    expect(screen.getByTestId('rail-features')).toHaveAttribute('title', 'Features')
    // O nome acessível segue o rótulo mesmo sem o texto à vista.
    expect(screen.getByRole('button', { name: 'Features' })).toBe(
      screen.getByTestId('rail-features'),
    )
    await waitFor(() => expect(prefs.get(SIDEBAR_COLLAPSED_KEY)).toBe(true))
  })

  it('abre recolhida quando as prefs dizem que estava recolhida', async () => {
    prefs.set(SIDEBAR_COLLAPSED_KEY, true)
    render(<Sidebar onOpenSettings={() => {}} />)
    await waitFor(() =>
      expect(screen.getByTestId('shell-sidebar')).toHaveAttribute('data-collapsed'),
    )
    expect(screen.queryByText('Métricas')).toBeNull()
  })

  it('um clique antes de as prefs chegarem não é desfeito pelo load', async () => {
    prefs.set(SIDEBAR_COLLAPSED_KEY, false)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { prefsApi } = await import('@/lib/ipc')
    const realGet = prefsApi.get
    // O valor lido é o do momento da chamada (false); só a resposta atrasa.
    prefsApi.get = ((key: string) => {
      const pending = realGet(key)
      return gate.then(() => pending)
    }) as typeof prefsApi.get
    try {
      const loading = useShellSidebarStore.getState().load()
      await act(() => useShellSidebarStore.getState().toggle())
      release()
      await loading
      expect(useShellSidebarStore.getState().collapsed).toBe(true)
      expect(prefs.get(SIDEBAR_COLLAPSED_KEY)).toBe(true)
    } finally {
      prefsApi.get = realGet
    }
  })

  it('Configurações abre pelo callback', () => {
    const onOpenSettings = vi.fn()
    render(<Sidebar onOpenSettings={onOpenSettings} />)
    fireEvent.click(screen.getByRole('button', { name: 'Configurações' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })
})
