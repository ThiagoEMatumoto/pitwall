import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/react'
import xtermHeadless from '@xterm/headless'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '../../shared/types/chat'

const { transcript } = vi.hoisted(() => ({ transcript: { messages: [] as ChatMessage[] } }))

vi.mock('@/lib/ipc', () => {
  const inert = new Proxy(
    {},
    {
      get: (_t, key: string) =>
        key.startsWith('on') ? () => () => {} : () => Promise.resolve(null),
    },
  )
  return new Proxy({ chatApi: inert }, { get: () => inert })
})
vi.mock('../../src/features/sessions/chat/useChatTranscript', () => ({
  useChatTranscript: () => ({
    messages: transcript.messages,
    loading: false,
    transcriptExists: true,
    lastPlanFilePath: null,
  }),
  usePlanFile: () => null,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', getVersion: () => '0' } }))

import { parseChatMessages } from '../../electron/main/services/chat-transcript'
import { readBufferTail } from '../../shared/tui/read-tail'
import { gateMenuByStatus, parseTuiMenu, parseTuiMenuFull } from '../../shared/tui/tui-menu-parser'
import { ChatView } from '../../src/features/sessions/chat/ChatView'
import { buildChatRows } from '../../src/features/sessions/chat/chat-rows'
import { summarizeTools } from '../../src/features/sessions/chat/tool-view'
import { permissionView } from '../../src/features/sessions/chat/permission-view'
import {
  SESSION_CHAT_MARKER,
  SESSION_CHAT_PROMPT,
  SESSION_CHAT_TOOL_IDS,
  narrowPermissionScreen,
  narrowQuestionScreen,
  QUESTION_MIN_COLS,
  screenWidth,
  sessionChatJsonl,
} from './session-chat-transcript'

// CJS sem named exports detectáveis pelo Node ESM (mesmo padrão do tui-menu-watch).
const { Terminal: HeadlessTerminal } = xtermHeadless as unknown as {
  Terminal: typeof import('@xterm/headless').Terminal
}

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const FIXTURES = join(__dirname, '../../shared/tui/__fixtures__')
const menuOf = (name: string) =>
  parseTuiMenu(readFileSync(join(FIXTURES, `claude-${name}.txt`), 'utf8'))!

const count = <T>(xs: T[], key: (x: T) => string) =>
  xs.reduce<Record<string, number>>((acc, x) => {
    const k = key(x)
    acc[k] = (acc[k] ?? 0) + 1
    return acc
  }, {})

function renderChat(menuName: string) {
  transcript.messages = parseChatMessages(sessionChatJsonl())
  const menu = menuOf(menuName)
  return render(
    createElement(ChatView, {
      sessionId: 'demo-chat',
      status: 'waiting',
      tuiMenu: menu,
      reparseMenu: () => menu,
      onRespond: vi.fn(),
      onToggleMode: vi.fn(),
    }),
  )
}

describe('transcript sintético da visão Chat (parser real)', () => {
  it('o parser real produz prosa, ferramentas, plano e pergunta respondidos', () => {
    const messages = parseChatMessages(sessionChatJsonl())
    expect(count(messages, (m) => m.kind)).toEqual({
      user: 1,
      assistant: 4,
      tool_use: 4,
      tool_result: 4,
      exit_plan_mode: 1,
      plan_decision: 1,
      ask_user_question: 1,
      ask_user_question_answered: 1,
    })
    expect(messages.find((m) => m.kind === 'plan_decision')).toMatchObject({
      forId: SESSION_CHAT_TOOL_IDS.plan,
      approved: true,
    })

    const rows = buildChatRows(messages)
    expect(count(rows, (r) => r.type)).toEqual({ message: 9, tools: 2 })
    const groups = rows.flatMap((r) =>
      r.type === 'tools' ? [r.entries.map((e) => e.use.name)] : [],
    )
    expect(groups).toEqual([['Read'], ['Bash', 'Read', 'Edit']])
    // Todo tool_result pareou com o seu tool_use (nenhum vira card solto).
    expect(rows.flatMap((r) => (r.type === 'tools' ? r.entries : [])).every((e) => e.result)).toBe(
      true,
    )
  })

  it('ChatView renderiza prosa, ToolCard isolado e em grupo, PlanCard, QuestionCard e PermissionCard', () => {
    const { container } = renderChat('2.1.316-permission-bash-curl')
    const rows = within(screen.getByTestId('chat-rows'))

    // Prosa do assistente: h1/h2, parágrafo, lista, código inline e bloco.
    const prose = container.querySelector('.chat-prose')!
    expect(prose.querySelector('h1')?.textContent).toBe(SESSION_CHAT_MARKER)
    expect(prose.querySelectorAll('h2').length).toBe(2)
    expect(prose.querySelectorAll('li').length).toBe(3)
    expect(prose.querySelector('p code')).not.toBeNull()
    expect(prose.querySelector('pre code')?.textContent).toContain('calcularJuros')
    expect(rows.getByText(SESSION_CHAT_PROMPT)).toBeTruthy()

    // Ferramentas: a isolada é uma linha; o grupo de 3 abre pelo resumo.
    const toolButtons = () =>
      [...container.querySelectorAll('[data-testid="chat-rows"] button[aria-expanded]')].map(
        (b) => b.textContent ?? '',
      )
    const before = toolButtons()
    expect(before.some((t) => t.includes('juros.ts'))).toBe(true)
    const summary = summarizeTools(['Bash', 'Read', 'Edit'])
    const header = [
      ...container.querySelectorAll('[data-testid="chat-rows"] button[aria-expanded]'),
    ].find((b) => (b.textContent ?? '').includes(summary))
    expect(header, `resumo "${summary}" em ${JSON.stringify(before)}`).toBeTruthy()
    fireEvent.click(header!)
    const after = toolButtons()
    expect(after.length).toBe(before.length + 3)
    expect(after.some((t) => t.includes('npm test -- faturas/juros'))).toBe(true)
    expect(after.some((t) => t.includes('juros.test.ts'))).toBe(true)

    // Plano aprovado e pergunta respondida: cards fechados, sem data-pending.
    expect(rows.getByText('Aprovado')).toBeTruthy()
    const answered = rows.getByText('Pergunta respondida')
    expect(answered.closest('[data-pending]')).toBeNull()
    expect(rows.getByTestId('plan-decided').closest('[data-pending]')).toBeNull()

    // Permissão viva (menu da TUI): card pendente com a borda de "sua vez".
    const perm = screen.getByTestId('permission-card')
    expect(perm.getAttribute('data-pending')).toBe('true')
    expect(perm.getAttribute('style') ?? '').toContain('--color-flag-attention-fill')
    expect(within(perm).getByTestId('permission-approve')).toBeTruthy()
  })

  // Mesmo caminho do scanTui (Terminal.tsx): o buffer do xterm lido linha a linha por
  // readBufferTail, parseTuiMenuFull e o gate de status. Os bytes são os do stub: limpa
  // a tela e o scrollback e despeja o arquivo no topo, sem redesenhar na largura. 36
  // linhas como o pane do chat numa janela de 1000 px: abaixo da primeira janela de
  // leitura (TAIL_WINDOWS, 40), então o parse enxerga a tela inteira.
  const scanScreen = async (bytes: string, cols: number) => {
    const term = new HeadlessTerminal({ cols, rows: 36, scrollback: 1000, allowProposedApi: true })
    await new Promise<void>((done) =>
      term.write(`recebido: pedido anterior\r\n\x1b[2J\x1b[3J\x1b[H${bytes}`, done),
    )
    const menu = gateMenuByStatus(
      parseTuiMenuFull((n) => readBufferTail(term, n), term.buffer.active.length),
      'waiting',
    )
    term.dispose()
    return menu
  }
  const permCapture = () =>
    readFileSync(join(FIXTURES, 'claude-2.1.316-permission-bash-curl.txt'), 'utf8')
  const renderPermission = (menu: ReturnType<typeof gateMenuByStatus>) => {
    transcript.messages = parseChatMessages(sessionChatJsonl())
    const { container } = render(
      createElement(ChatView, {
        sessionId: 'demo-chat',
        status: 'waiting',
        tuiMenu: menu,
        reparseMenu: () => menu,
        onRespond: vi.fn(),
        onToggleMode: vi.fn(),
      }),
    )
    const card = within(container).getByTestId('permission-card')
    expect(card.getAttribute('data-pending')).toBe('true')
    return card
  }

  it('a .ansi do 2.1.286 (80 colunas) despejada a 55 perde o comando: por isso a tela vai na largura do pane', async () => {
    const ansi = readFileSync(join(FIXTURES, 'claude-2.1.286-permission-bash.ansi'), 'utf8')
    const at80 = await scanScreen(ansi, 80)
    expect(at80?.request?.command).toBe('touch permissao-fixture.txt')
    expect(permissionView(at80!).command).toBe('touch permissao-fixture.txt')

    const at55 = await scanScreen(ansi, 55)
    expect(at55?.kind).toBe('permission')
    expect(at55?.request?.command).toBeUndefined()
    const view = permissionView(at55!)
    expect(view.notes).toEqual(['/', 'Create empty fixture file', 'touch permissao-fixture.txt'])
    expect(view.always.map((a) => a.scope)).toEqual(['permitir acesso a /tmp/claude-1000/'])
  })

  it('a permissão em 50 colunas (pane de 1600 px) chega ao card com comando, descrição e as 3 opções', async () => {
    // Referência: a captura inteira lida a 120 colunas, como o app a lê da CLI real.
    const ref = permissionView(parseTuiMenu(permCapture())!)
    expect(ref.command).toBe('curl -sI https://example.com')
    const wide = narrowPermissionScreen(permCapture(), 50)
    expect(screenWidth(wide)).toBeLessThanOrEqual(50)
    for (const cols of [50, 55, 60, 120]) {
      const menu = await scanScreen(wide, cols)
      expect(menu?.kind, `cols=${cols}`).toBe('permission')
      expect(menu?.options.map((o) => o.label)).toEqual([
        'Yes',
        'Yes, and don’t ask again for: curl *',
        'No',
      ])
      const view = permissionView(menu!)
      expect(view.command, `cols=${cols}`).toBe(ref.command)
      expect(view.description).toBe(ref.description)
      expect(view.description).toBe('Fetch HTTP headers from example.com')
      expect(view.notes).toEqual(ref.notes)
      expect(view.always.map((a) => a.scope)).toEqual(ref.always.map((a) => a.scope))
      expect(view.always.map((a) => a.scope)).toEqual(['não perguntar de novo para curl *'])
      expect(view.approve?.optionLabel).toBe('Yes')
      expect(view.deny?.optionLabel).toBe('No')
    }

    const card = renderPermission(await scanScreen(wide, 55))
    expect(within(card).getByTestId('permission-command').textContent).toContain(
      'curl -sI https://example.com',
    )
    expect(within(card).getByTestId('permission-approve')).toBeTruthy()
    expect(within(card).getByTestId('permission-always')).toBeTruthy()
    expect(within(card).getByTestId('permission-deny')).toBeTruthy()
  })

  it('a permissão em 12 colunas (pane de 900 px) é lida como pendente pela cadeia do Terminal', async () => {
    const narrow = narrowPermissionScreen(permCapture(), 12)
    expect(screenWidth(narrow)).toBeLessThanOrEqual(12)
    for (const cols of [12, 13, 14, 16, 55]) {
      const menu = await scanScreen(narrow, cols)
      expect(menu?.kind, `cols=${cols}`).toBe('permission')
      expect(menu?.question, `cols=${cols}`).toMatch(/Do you want to proceed\?/)
      expect(menu?.options.map((o) => o.label)).toEqual(['Yes', 'No'])
      expect(menu?.request?.tool).toBe('Bash')
    }
    const card = renderPermission(await scanScreen(narrow, 13))
    expect(within(card).getByTestId('permission-approve')).toBeTruthy()
    expect(within(card).getByTestId('permission-deny')).toBeTruthy()
  })

  it('a permissão gerada na largura exata do pane mantém o comando inteiro (19 a 80 colunas)', async () => {
    for (let cols = 19; cols <= 80; cols++) {
      const screen = narrowPermissionScreen(permCapture(), cols)
      expect(screenWidth(screen), `cols=${cols}`).toBeLessThanOrEqual(cols)
      const menu = await scanScreen(screen, cols)
      expect(menu?.kind, `cols=${cols}`).toBe('permission')
      expect(menu?.request?.command, `cols=${cols}`).toBe('curl -sI https://example.com')
      expect(permissionView(menu!).command, `cols=${cols}`).toBe('curl -sI https://example.com')
    }
    // A rodada 3: tela de 50 colunas num pane de 41. A régua ╌ quebra em 41 + 9, o
    // pedaço de 9 não é régua para o parser e entra no comando.
    const at41 = await scanScreen(narrowPermissionScreen(permCapture(), 50), 41)
    expect(at41?.request?.command).toMatch(/^╌+ curl -sI https:\/\/example\.com$/)
  })

  it('a pergunta gerada na largura exata do pane é lida como pergunta pendente', async () => {
    const capture = readFileSync(join(FIXTURES, 'claude-2.1.317-question-multi-other.txt'), 'utf8')
    const fits: number[] = []
    for (let cols = 12; cols <= 80; cols++) {
      const screen = narrowQuestionScreen(capture, cols)
      if (screenWidth(screen) > cols) continue
      fits.push(cols)
      const menu = await scanScreen(screen, cols)
      expect(menu?.kind, `cols=${cols}`).toBe('question')
      expect(menu?.multiSelect, `cols=${cols}`).toBe(true)
      expect(menu?.question, `cols=${cols}`).toBe('Quais são as suas cores favoritas?')
      expect(menu?.tabs?.map((t) => t.label), `cols=${cols}`).toEqual(['Cores', 'Submit'])
      expect(menu?.options.map((o) => o.label), `cols=${cols}`).toEqual([
        'Azul',
        'Verde',
        'Vermelho',
        'Type something',
        'Chat about this',
      ])
    }
    // Cabe de QUESTION_MIN_COLS para cima, sem buracos.
    expect(fits[0]).toBe(QUESTION_MIN_COLS)
    expect(fits.length).toBe(80 - QUESTION_MIN_COLS + 1)

    const menu = await scanScreen(narrowQuestionScreen(capture, QUESTION_MIN_COLS), QUESTION_MIN_COLS)
    transcript.messages = parseChatMessages(sessionChatJsonl())
    const { container } = render(
      createElement(ChatView, {
        sessionId: 'demo-chat',
        status: 'waiting',
        tuiMenu: menu,
        reparseMenu: () => menu,
        onRespond: vi.fn(),
        onToggleMode: vi.fn(),
      }),
    )
    const pending = within(container).getByText('Claude perguntou').closest('[data-pending]')
    expect(pending?.getAttribute('data-pending')).toBe('true')
  })

  it('com a pergunta viva da TUI, o QuestionCard pendente aparece ao lado do transcript', () => {
    renderChat('2.1.317-question-multi-other')
    const pending = screen.getByText('Claude perguntou').closest('[data-pending]')
    expect(pending).not.toBeNull()
    expect(pending!.getAttribute('style') ?? '').toContain('--color-flag-attention-fill')
    expect(screen.getByTestId('question-submit-multi')).toBeTruthy()
    // O respondido do transcript continua lá.
    expect(screen.getByText('Pergunta respondida')).toBeTruthy()
  })
})
