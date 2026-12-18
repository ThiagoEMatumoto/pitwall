import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IDockviewPanelHeaderProps } from 'dockview'

Object.assign(window, {
  api: new Proxy(
    {},
    {
      get: () =>
        new Proxy(
          {},
          {
            get: (_t, prop) =>
              typeof prop === 'string' && prop.startsWith('on')
                ? () => () => {}
                : () => Promise.resolve([]),
          },
        ),
    },
  ),
})

const linkedChildren = new Set<string>()
const closeChildTab = vi.fn()
vi.mock('@/features/handoffs/end-child', () => ({
  useIsLinkedChild: (id: string | null | undefined) => (id ? linkedChildren.has(id) : false),
  closeChildTab: (paneId: string) => closeChildTab(paneId),
}))

const { useAppStore } = await import('@/store/appStore')
const { useSessionFeatureStore } = await import('@/store/sessionFeatureStore')
const { TerminalTab } = await import('./TerminalTab')
type ActivePane = import('@/store/appStore').ActivePane
type PaneParams = import('./pane-params').PaneParams

const basePane: ActivePane = {
  paneId: 'pane-1',
  session: {
    id: 's-1',
    repoId: 'r1',
    ccSessionId: 'cc-1',
    title: 'infra',
    titleSource: null,
    paneId: 'pane-1',
    status: 'running',
    startedAt: 1,
    endedAt: null,
    provider: 'claude',
  },
  repo: { id: 'r1', label: 'infra', path: '/tmp/infra' } as ActivePane['repo'],
  projectName: 'Infra',
  projectIcon: null,
  projectColor: '#ff3b30',
  mode: 'terminal',
}

function renderTab(pane: ActivePane) {
  useAppStore.setState({ panes: [pane] })
  const api = {
    id: pane.paneId,
    title: 'infra',
    onDidTitleChange: () => ({ dispose: () => {} }),
    close: vi.fn(),
  }
  const props = {
    api,
    containerApi: {},
    params: { pane },
    tabLocation: 'header',
  } as unknown as IDockviewPanelHeaderProps<PaneParams>
  const utils = render(<TerminalTab {...props} />)
  return { ...utils, api }
}

function closeButton(container: HTMLElement): HTMLElement {
  const btn = container.querySelector<HTMLElement>('.dv-default-tab-action')
  if (!btn) throw new Error('sem botão de fechar')
  return btn
}

beforeEach(() => {
  linkedChildren.clear()
  closeChildTab.mockClear()
  useSessionFeatureStore.setState({
    bySessionId: {},
    sessionIdsByCc: {},
    featureTitles: {},
    hydrated: true,
    hydrate: vi.fn().mockResolvedValue(undefined),
  })
})

describe('TerminalTab', () => {
  it('renderiza o título, o dot na cor do projeto e o DOM .dv-default-tab', () => {
    const { container } = renderTab(basePane)
    expect(screen.getByText('infra')).toBeInTheDocument()
    expect(container.querySelector('.dv-default-tab')).not.toBeNull()
    const dot = container.querySelector<HTMLElement>('span.rounded-full')
    expect(dot?.style.background).toBe('rgb(255, 59, 48)')
  })

  it('o X de uma sessão comum só tira a aba da tela', () => {
    const { container, api } = renderTab(basePane)
    expect(container.querySelector('.dv-default-tab')).toHaveAttribute(
      'title',
      expect.stringContaining('só tira a aba da tela'),
    )
    fireEvent.click(closeButton(container))
    expect(api.close).toHaveBeenCalledTimes(1)
    expect(closeChildTab).not.toHaveBeenCalled()
  })

  it('o X da aba de uma filha encerra a filha pelo paneId', () => {
    linkedChildren.add('s-1')
    const { container, api } = renderTab(basePane)
    expect(container.querySelector('.dv-default-tab')).toHaveAttribute(
      'title',
      expect.stringContaining('encerra a filha'),
    )
    fireEvent.click(closeButton(container))
    expect(closeChildTab).toHaveBeenCalledWith('pane-1')
    expect(api.close).not.toHaveBeenCalled()
  })

  it('marca a aba dormindo e a hibernada', () => {
    const dormant: ActivePane = {
      ...basePane,
      session: { ...basePane.session, id: 'dormant:cc-1', status: 'exited' },
      dormant: true,
    }
    const { unmount } = renderTab(dormant)
    expect(screen.getByRole('img', { name: 'Dormindo' })).toBeInTheDocument()
    unmount()
    renderTab({ ...dormant, dormantReason: 'hibernated' })
    expect(screen.getByRole('img', { name: 'Hibernada' })).toBeInTheDocument()
  })

  it('não marca dormindo quando o restore falhou', () => {
    renderTab({
      ...basePane,
      session: { ...basePane.session, id: 'dormant:cc-1', status: 'exited' },
      dormant: true,
      restoreError: 'aberta em outro processo',
    })
    expect(screen.queryByRole('img', { name: 'Dormindo' })).toBeNull()
  })
})
