import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ipc', () => ({
  sessionGraphApi: { onUpdated: () => () => {}, get: () => new Promise(() => {}) },
  sessionsApi: {},
  prefsApi: { get: () => Promise.resolve(null), set: () => Promise.resolve() },
  windowApi: {
    isMaximized: () => new Promise(() => {}),
    onMaximizeChange: () => () => {},
    toggleMaximize: vi.fn(),
    minimize: vi.fn(),
    close: vi.fn(),
  },
}))
vi.mock('./UsageWidget', () => ({ UsageWidget: () => null }))

const { TitleBar } = await import('./TitleBar')
const { useAppStore } = await import('@/store/appStore')
const { startAreaHistory, useAreaHistoryStore } = await import('@/app/area-history')

type LiveSessionInfo = import('../../../shared/types/ipc').LiveSessionInfo

describe('TitleBar (toolbar unificada)', () => {
  let stop: () => void
  beforeEach(() => {
    useAppStore.setState({ area: 'overview', liveSessions: [] })
    useAreaHistoryStore.setState({ entries: [], index: -1 })
    stop = startAreaHistory()
  })
  afterEach(() => stop())

  it('o campo de busca abre a Command Palette e mostra o atalho dela', () => {
    const onOpenPalette = vi.fn()
    render(<TitleBar onOpenPalette={onOpenPalette} />)
    const search = screen.getByTestId('titlebar-search')
    expect(search).toHaveTextContent('Buscar ações, projetos, repos…')
    expect(search.querySelector('kbd')?.textContent).toMatch(/K$/)
    fireEvent.click(search)
    expect(onOpenPalette).toHaveBeenCalledTimes(1)
  })

  it('voltar/avançar andam pelo histórico de áreas', () => {
    render(<TitleBar onOpenPalette={() => {}} />)
    const back = screen.getByTestId('titlebar-back')
    const forward = screen.getByTestId('titlebar-forward')
    expect(back).toBeDisabled()
    expect(forward).toBeDisabled()

    fireEvent.click(screen.getByTestId('titlebar-search')) // não mexe no histórico
    act(() => useAppStore.getState().setArea('tasks'))
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent('Tarefas')
    expect(back).toBeEnabled()

    fireEvent.click(back)
    expect(useAppStore.getState().area).toBe('overview')
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent('Home')
    expect(forward).toBeEnabled()

    fireEvent.click(forward)
    expect(useAppStore.getState().area).toBe('tasks')
    expect(forward).toBeDisabled()
  })

  it('em Projetos o breadcrumb leva o projeto e a sessão em foco', () => {
    const live = {
      id: 's1',
      ccSessionId: 'cc1',
      title: 'fix janela da claim',
      name: null,
      repo: null,
    } as unknown as LiveSessionInfo
    useAppStore.setState({ area: 'projects', liveSessions: [live] })
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: 's1', sessionTitle: null }}
      />,
    )
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent(
      'Projetos/legal-core/fix janela da claim',
    )
  })

  it('aba dormindo (fora das vivas) usa o título do store', () => {
    useAppStore.setState({ area: 'projects', liveSessions: [] })
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: null, sessionTitle: 'dormindo' }}
      />,
    )
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent(
      'Projetos/legal-core/dormindo',
    )
  })

  it('encolhe por container sem sobrepor: busca cede, controles da janela nunca', () => {
    const { container } = render(<TitleBar onOpenPalette={() => {}} />)
    // O header não pode ser container: no Chromium 128 container-type vira stacking
    // context e o popover da fila ficaria por baixo do conteúdo.
    expect(container.querySelector('[data-titlebar]')?.className).not.toMatch(/@container/)

    const search = screen.getByTestId('titlebar-search')
    expect(search.parentElement).toHaveClass('@container/search', 'flex-[0_3_25rem]')
    expect(search.querySelector('span')).toHaveClass('@max-[15rem]/search:hidden')
    expect(search.querySelector('kbd')).toHaveClass('@max-[6rem]/search:hidden')

    // A direita não encolhe abaixo do conteúdo (sem min-w-0) e os controles, nunca.
    expect(screen.getByTestId('titlebar-trailing')).not.toHaveClass('min-w-0')
    expect(screen.getByRole('button', { name: 'Fechar' }).parentElement).toHaveClass('shrink-0')
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveClass('min-w-0', 'overflow-hidden')
  })

  it('fora de Projetos o foco da aba não aparece no breadcrumb', () => {
    render(
      <TitleBar
        onOpenPalette={() => {}}
        projectFocus={{ projectName: 'legal-core', sessionId: null, sessionTitle: 'x' }}
      />,
    )
    expect(screen.getByTestId('titlebar-breadcrumb')).toHaveTextContent(/^Home$/)
  })
})
