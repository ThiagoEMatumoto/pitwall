import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionActivity } from '../../../shared/types/ipc'

vi.mock('@/lib/ipc', () => ({
  featuresApi: { listWithStats: vi.fn().mockResolvedValue([]), get: vi.fn() },
  sessionsApi: {
    setFeature: vi.fn().mockResolvedValue(undefined),
    listFeatureIndex: vi.fn().mockResolvedValue([]),
  },
  loopApi: { onUpdated: vi.fn(() => () => {}) },
  motherPinsApi: new Proxy(
    {},
    {
      get: (_t, k: string) => (k.startsWith('on') ? () => () => {} : vi.fn().mockResolvedValue([])),
    },
  ),
  sessionGraphApi: {
    get: vi.fn().mockResolvedValue({ nodes: [], lanes: [], edges: [] }),
    onUpdated: vi.fn(() => () => {}),
  },
}))
vi.mock('@/lib/nav', () => ({
  navigateToFeature: vi.fn(),
  navigateToObjective: vi.fn(),
  navigateToTask: vi.fn(),
  navigateToProject: vi.fn(),
  navigateToDiagram: vi.fn(),
}))

const { SessionHeader } = await import('./SessionHeader')

let paneWidth = 1200
beforeEach(() => {
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe() {
      this.cb(
        [{ contentRect: { width: paneWidth } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      )
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const activity = {
  status: 'working',
  model: 'claude-opus-5-5',
  // opus = janela de 1M: 410k = 41%.
  tokens: { output: 0, context: 410_000 },
  lastActivityAt: Date.now() - 12_000,
} as SessionActivity

function mount(width: number, over: Partial<Parameters<typeof SessionHeader>[0]> = {}) {
  paneWidth = width
  const onToggleMode = vi.fn()
  render(
    <SessionHeader
      projectName="pitwall"
      repoLabel="claude-manager"
      repoPath="/repo"
      displayTitle="redesign apple-like"
      nameValue="redesign apple-like"
      isNamed
      canRename
      onCommitRename={() => {}}
      exited={false}
      activity={activity}
      claudeNotFound={false}
      exitCode={null}
      error={null}
      mode="chat"
      onToggleMode={onToggleMode}
      onMinimize={() => {}}
      onEndSession={() => {}}
      onPassBaton={() => {}}
      {...over}
    />,
  )
  return { onToggleMode }
}

describe('SessionHeader como faixa de telemetria', () => {
  it('painel largo: título grande e rótulo sobre valor (contexto, modelo, atividade)', () => {
    mount(1200)
    expect(screen.getByTestId('session-header')).toHaveAttribute('data-layout', 'hero')
    expect(screen.getByRole('button', { name: 'redesign apple-like' }).className).toContain(
      'text-headline',
    )
    const telemetry = screen.getByTestId('header-telemetry')
    expect(within(telemetry).getByText('Contexto')).toBeVisible()
    expect(within(telemetry).getByRole('meter', { name: 'Contexto' })).toHaveAttribute(
      'aria-valuenow',
      '41',
    )
    expect(within(telemetry).getByText('Modelo')).toBeVisible()
    expect(within(telemetry).getByText('Opus 5.5')).toBeInTheDocument()
    expect(within(telemetry).getByText('Atividade')).toBeVisible()
    expect(within(telemetry).getByText(/^há \d+s$/)).toBeInTheDocument()
    expect(telemetry.className).toContain('numeric-tabular')
  })

  it('o status aparece por extenso no hero', () => {
    mount(1200)
    expect(within(screen.getByRole('status')).getByText('Trabalhando')).toBeInTheDocument()
  })

  it('720px: uma linha só, com o modelo e o tempo na linha', () => {
    mount(720)
    expect(screen.getByTestId('session-header')).toHaveAttribute('data-layout', 'strip')
    const telemetry = screen.getByTestId('header-telemetry')
    expect(within(telemetry).getByText('Opus 5.5')).toBeInTheDocument()
    expect(within(telemetry).getByText(/^há \d+s$/)).toBeInTheDocument()
  })

  it('480px: o modelo sai da linha mas segue no tooltip do contexto', () => {
    mount(480)
    const telemetry = screen.getByTestId('header-telemetry')
    expect(within(telemetry).queryByText('Opus 5.5')).toBeNull()
    expect(within(telemetry).getByTitle(/Janela de contexto · Opus 5\.5 · /)).toBeInTheDocument()
  })

  it('o segmented do header mostra o modo atual e troca pelo outro', () => {
    const { onToggleMode } = mount(1200)
    const group = screen.getByRole('group', { name: 'Modo da sessão' })
    expect(within(group).getByRole('button', { name: 'Chat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(within(group).getByRole('button', { name: 'Mudar para Terminal' }))
    expect(onToggleMode).toHaveBeenCalledTimes(1)
  })

  it('sem caixa alta: rótulos em sentence case', () => {
    mount(1200)
    expect(screen.getByTestId('session-header').querySelector('.uppercase')).toBeNull()
  })

  it('sessão encerrada não mostra telemetria, mas segue podendo trocar de modo', () => {
    mount(1200, { exited: true, exitCode: 0 })
    expect(screen.queryByTestId('header-telemetry')).toBeNull()
    expect(screen.getByRole('group', { name: 'Modo da sessão' })).toBeInTheDocument()
    expect(screen.getByText('encerrada (0)')).toBeInTheDocument()
  })

  it('Chat indisponível segue explicado mesmo no painel mais estreito', () => {
    mount(320, { onToggleMode: undefined, toggleDisabledReason: 'só Claude Code' })
    expect(screen.getByTestId('chat-toggle-disabled')).toHaveAttribute(
      'aria-label',
      'Chat indisponível: só Claude Code',
    )
  })

  it('sem contexto abaixo de 720px, a faixa não deixa um bloco vazio', () => {
    mount(480, { activity: { ...activity, tokens: undefined } as SessionActivity })
    expect(screen.queryByTestId('header-telemetry')).toBeNull()
  })

  it('a barra de contexto do header é discreta: preenchido em text-dim abaixo de 85%', () => {
    mount(1200)
    const bar = screen.getByLabelText('Contexto')
    expect(bar.innerHTML).toContain('var(--color-text-dim)')
    expect(bar.innerHTML).not.toContain('var(--color-accent)')
  })

  it('na linha, sem frente, o vincular vem depois do nome e só como ícone', () => {
    mount(720, { sessionId: 's-1', repoId: 'r1' })
    const name = screen.getByRole('button', { name: /redesign apple-like/ })
    const link = screen.getByTestId('header-feature-link')
    expect(name.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(link).not.toHaveTextContent('vincular a uma frente')
  })

  it('a linha do título do hero não muda de altura ao renomear', () => {
    mount(1200)
    const row = screen.getByRole('button', { name: 'redesign apple-like' }).parentElement!
    expect(row.className).toContain('min-h-g6')
  })
})

// Na linha compacta o nome é o que importa: pasta, "Projeto · repo /", lápis e
// "vincular" saem da linha (o contexto fica no tooltip, as ações no "…").
describe('SessionHeader — o nome manda na linha compacta', () => {
  it('404px: sem pasta nem prefixo; o nome sozinho, sem lápis nem vincular na linha', () => {
    mount(404, { sessionId: 's-1', repoId: 'r1' })
    const identity = screen.getByTestId('header-identity')
    expect(screen.queryByTestId('header-project-mark')).toBeNull()
    const name = within(identity).getByRole('button', { name: 'redesign apple-like' })
    expect(name).toHaveTextContent(/^redesign apple-like$/)
    expect(within(identity).queryByText('pitwall')).toBeNull()
    expect(within(identity).queryByText('claude-manager')).toBeNull()
    expect(screen.queryByLabelText('Renomear sessão')).toBeNull()
    expect(screen.queryByTestId('header-feature-link')).toBeNull()
    // O contexto que saiu da vista vive no tooltip do nome.
    expect(name.getAttribute('title')).toContain('pitwall / claude-manager')
  })

  it('202px (narrow): o nome volta, depois do ponto de status', () => {
    mount(202)
    const name = screen.getByRole('button', { name: 'redesign apple-like' })
    const dot = screen.getByRole('status')
    expect(dot.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(name).toHaveTextContent(/^redesign apple-like$/)
  })

  it('404px: o "…" tem Renomear e Vincular a uma frente; Renomear abre o campo', () => {
    mount(404, { sessionId: 's-1', repoId: 'r1' })
    fireEvent.click(screen.getByTestId('header-overflow'))
    // Por texto: o item do menu, não o gatilho da linha (que só tem aria-label).
    expect(screen.getByText('Vincular a uma frente')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Renomear' }))
    expect(screen.getByDisplayValue('redesign apple-like')).toBeInTheDocument()
  })

  it('404px: Vincular a uma frente pelo "…" abre o seletor de frentes', async () => {
    mount(404, { sessionId: 's-1', repoId: 'r1' })
    expect(screen.queryByTestId('header-feature-link')).toBeNull()
    fireEvent.click(screen.getByTestId('header-overflow'))
    fireEvent.click(screen.getByText('Vincular a uma frente'))
    expect(await screen.findByTestId('header-feature-picker')).toBeInTheDocument()
  })

  it('202px: Renomear também está no "…"', () => {
    mount(202)
    fireEvent.click(screen.getByTestId('header-overflow'))
    expect(screen.getByRole('button', { name: 'Renomear' })).toBeInTheDocument()
  })

  it('sem poder renomear e já com frente, o "…" não oferece nenhum dos dois', () => {
    mount(404, {
      sessionId: 's-1',
      canRename: false,
      feature: { id: 'f-1', title: 'Frente', liveness: null, lastActivityAt: null, issues: [] },
    })
    expect(screen.getByTestId('header-feature-chip')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('header-overflow'))
    expect(screen.queryByRole('button', { name: 'Renomear' })).toBeNull()
    expect(screen.queryByText('Vincular a uma frente')).toBeNull()
  })

  it('1200px: a pasta é neutra (text-text-dim); a cor do projeto fica na barra', () => {
    mount(1200, { projectColor: '#ff0000' })
    const mark = screen.getByTestId('header-project-mark')
    expect(mark.className).toContain('text-text-dim')
    expect(mark.getAttribute('style') ?? '').not.toContain('color')
  })
})
