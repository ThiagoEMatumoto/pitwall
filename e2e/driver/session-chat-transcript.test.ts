import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fireEvent, render, screen, within } from '@testing-library/react'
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
import { parseTuiMenu } from '../../shared/tui/tui-menu-parser'
import { ChatView } from '../../src/features/sessions/chat/ChatView'
import { buildChatRows } from '../../src/features/sessions/chat/chat-rows'
import { summarizeTools } from '../../src/features/sessions/chat/tool-view'
import {
  SESSION_CHAT_MARKER,
  SESSION_CHAT_PROMPT,
  SESSION_CHAT_TOOL_IDS,
  narrowQuestionScreen,
  sessionChatJsonl,
} from './session-chat-transcript'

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
    expect(perm.getAttribute('style') ?? '').toContain('--color-flag-attention')
    expect(within(perm).getByTestId('permission-approve')).toBeTruthy()
  })

  it('a tela estreita da pergunta (a que o stub desenha) cabe em 36 colunas e é uma pergunta', () => {
    const screen36 = narrowQuestionScreen(
      readFileSync(join(FIXTURES, 'claude-2.1.317-question-multi-other.txt'), 'utf8'),
    )
    const lines = screen36.split('\r\n')
    expect(Math.max(...lines.map((l) => [...l].length))).toBeLessThanOrEqual(36)
    const menu = parseTuiMenu(lines.join('\n'))
    expect(menu?.kind).toBe('question')
    expect(menu?.multiSelect).toBe(true)
    expect(menu?.options.map((o) => o.label)).toEqual(
      expect.arrayContaining(['Azul', 'Verde', 'Vermelho']),
    )

    transcript.messages = parseChatMessages(sessionChatJsonl())
    render(
      createElement(ChatView, {
        sessionId: 'demo-chat',
        status: 'waiting',
        tuiMenu: menu,
        reparseMenu: () => menu,
        onRespond: vi.fn(),
        onToggleMode: vi.fn(),
      }),
    )
    expect(screen.getByText('Claude perguntou').closest('[data-pending]')).not.toBeNull()
  })

  it('com a pergunta viva da TUI, o QuestionCard pendente aparece ao lado do transcript', () => {
    renderChat('2.1.317-question-multi-other')
    const pending = screen.getByText('Claude perguntou').closest('[data-pending]')
    expect(pending).not.toBeNull()
    expect(pending!.getAttribute('style') ?? '').toContain('--color-flag-attention')
    expect(screen.getByTestId('question-submit-multi')).toBeTruthy()
    // O respondido do transcript continua lá.
    expect(screen.getByText('Pergunta respondida')).toBeTruthy()
  })
})
