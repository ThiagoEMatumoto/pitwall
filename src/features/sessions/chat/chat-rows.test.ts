import { describe, expect, it } from 'vitest'
import type { ChatMessage } from '../../../../shared/types/ipc'
import { parseChatMessages } from '../../../../electron/main/services/chat-transcript'
import { buildChatRows, rowRhythm, rowSpacing, sameToolEntries, type ToolEntry } from './chat-rows'

// Linhas no formato que a CLI grava no JSONL: o shape vem do parser real.
function line(obj: unknown): string {
  return JSON.stringify(obj)
}
function assistantTools(msgId: string, tools: Array<{ id: string; name: string; input: unknown }>) {
  return line({
    type: 'assistant',
    message: {
      id: msgId,
      role: 'assistant',
      content: tools.map((t) => ({ type: 'tool_use', ...t })),
    },
  })
}
function results(items: Array<{ id: string; text: string; error?: boolean }>) {
  return line({
    type: 'user',
    message: {
      role: 'user',
      content: items.map((r) => ({
        type: 'tool_result',
        tool_use_id: r.id,
        content: r.text,
        is_error: r.error === true,
      })),
    },
  })
}

describe('buildChatRows (transcript real do parser)', () => {
  const jsonl = [
    line({ type: 'user', message: { role: 'user', content: 'arruma o teste' } }),
    assistantTools('m1', [
      { id: 't1', name: 'Read', input: { file_path: '/r/a.ts' } },
      { id: 't2', name: 'Read', input: { file_path: '/r/b.ts' } },
    ]),
    results([
      { id: 't1', text: 'conteúdo a' },
      { id: 't2', text: 'conteúdo b' },
    ]),
    assistantTools('m2', [{ id: 't3', name: 'Bash', input: { command: 'npm test' } }]),
    results([{ id: 't3', text: 'falhou', error: true }]),
    line({
      type: 'assistant',
      message: { id: 'm3', role: 'assistant', content: [{ type: 'text', text: 'Pronto.' }] },
    }),
  ].join('\n')
  const messages = parseChatMessages(jsonl)

  it('pareia cada resultado com a sua chamada e agrupa a sequência', () => {
    const rows = buildChatRows(messages)
    expect(rows.map((r) => r.type)).toEqual(['message', 'tools', 'message'])
    const group = rows[1]
    if (group.type !== 'tools') throw new Error('esperava grupo')
    const tools = group.entries
    expect(tools.map((t) => t.use.name)).toEqual(['Read', 'Read', 'Bash'])
    expect(tools.map((t) => t.result?.content)).toEqual(['conteúdo a', 'conteúdo b', 'falhou'])
    expect(tools[2].result?.isError).toBe(true)
  })

  it('nenhum tool_result pareado sobra como linha solta', () => {
    const rows = buildChatRows(messages)
    const loose = rows.filter(
      (r) => r.type === 'message' && messages[r.index].kind === 'tool_result',
    )
    expect(loose).toHaveLength(0)
  })
})

describe('sameToolEntries (transcript real do parser)', () => {
  const calls = assistantTools('m1', [
    { id: 't1', name: 'Read', input: { file_path: '/r/a.ts' } },
    { id: 't2', name: 'Read', input: { file_path: '/r/b.ts' } },
  ])
  const firstResult = results([{ id: 't1', text: 'conteúdo a' }])
  const group = (messages: ChatMessage[]): ToolEntry[] => {
    const row = buildChatRows(messages)[0]
    if (row.type !== 'tools') throw new Error('esperava grupo')
    return row.entries
  }

  it('linhas refeitas sobre as mesmas mensagens são o mesmo grupo', () => {
    const messages = parseChatMessages([calls, firstResult].join('\n'))
    const a = group(messages)
    const b = group(messages)
    expect(a).not.toBe(b)
    expect(sameToolEntries(a, b)).toBe(true)
  })

  it('resultado que chega para uma chamada já vista muda o grupo', () => {
    const pending = parseChatMessages(calls)
    const answered = [...pending, ...parseChatMessages(firstResult)]
    expect(sameToolEntries(group(pending), group(answered))).toBe(false)
  })

  it('chamada nova no fim muda o grupo', () => {
    const one = parseChatMessages(calls)
    const more = [
      ...one,
      ...parseChatMessages(
        assistantTools('m2', [{ id: 't3', name: 'Bash', input: { command: 'ls' } }]),
      ),
    ]
    expect(sameToolEntries(group(one), group(more))).toBe(false)
  })

  it('transcript relido por inteiro troca a identidade e não casa', () => {
    const jsonl = [calls, firstResult].join('\n')
    expect(sameToolEntries(group(parseChatMessages(jsonl)), group(parseChatMessages(jsonl)))).toBe(
      false,
    )
  })
})

describe('buildChatRows (casos de borda)', () => {
  const use = (id: string, name = 'Read'): ChatMessage => ({
    kind: 'tool_use',
    id,
    name,
    input: {},
  })
  const res = (forId: string): ChatMessage => ({
    kind: 'tool_result',
    forId,
    content: 'ok',
    isError: false,
  })

  it('resultado sem chamada correspondente continua visível', () => {
    const rows = buildChatRows([res('órfão')])
    expect(rows).toEqual([{ type: 'message', index: 0 }])
  })

  it('raciocínio entre chamadas quebra o grupo e fica à vista; sozinho, não vira grupo', () => {
    const msgs: ChatMessage[] = [
      use('a'),
      { kind: 'thinking', text: 'hmm' },
      use('b'),
      res('a'),
      res('b'),
    ]
    const rows = buildChatRows(msgs)
    expect(rows.map((r) => [r.type, r.index])).toEqual([
      ['tools', 0],
      ['message', 1],
      ['tools', 2],
    ])
    expect(buildChatRows([{ kind: 'thinking', text: 'só pensei' }])).toEqual([
      { type: 'message', index: 0 },
    ])
  })

  it('raciocínio antes da primeira e depois da última chamada fica fora do grupo', () => {
    const think = (t: string): ChatMessage => ({ kind: 'thinking', text: t })
    const msgs: ChatMessage[] = [think('antes'), use('a'), use('b'), think('depois')]
    const rows = buildChatRows(msgs)
    expect(rows.map((r) => [r.type, r.index])).toEqual([
      ['message', 0],
      ['tools', 1],
      ['message', 3],
    ])
  })

  it('índices de artefato não entram em grupo e os escondidos somem', () => {
    const msgs: ChatMessage[] = [
      use('a'),
      use('art', 'mcp__pitwall__diagram_get'),
      res('art'),
      use('b'),
    ]
    const rows = buildChatRows(msgs, new Set([2]), new Set([1]))
    expect(rows.map((r) => r.type)).toEqual(['tools', 'message', 'tools'])
    expect(rows[1]).toEqual({ type: 'message', index: 1 })
  })
})

describe('ritmo vertical', () => {
  it('turno novo do humano ganha o maior respiro; partes da resposta ficam juntas', () => {
    expect(rowSpacing(null, 'turn')).toBe('')
    expect(rowSpacing('assistant', 'turn')).toBe('mt-g10')
    expect(rowSpacing('turn', 'tools')).toBe('mt-g7')
    expect(rowSpacing('turn', 'assistant')).toBe('mt-g7')
    expect(rowSpacing('tools', 'assistant')).toBe('mt-g6')
    expect(rowSpacing('assistant', 'aside')).toBe('mt-g6')
    expect(rowSpacing('tools', 'aside')).toBe('mt-g4')
    expect(rowSpacing('aside', 'tools')).toBe('mt-g4')
  })

  it('todo espaçamento cai na grade de 4 (gN), nunca na escala numérica do Tailwind', () => {
    const kinds = ['turn', 'tools', 'assistant', 'aside'] as const
    for (const prev of kinds) {
      for (const cur of kinds) expect(rowSpacing(prev, cur)).toMatch(/^mt-g\d+$/)
    }
  })

  it('classifica as linhas pelo papel', () => {
    const msgs: ChatMessage[] = [
      { kind: 'user', text: 'oi' },
      { kind: 'assistant', text: 'olá' },
    ]
    expect(rowRhythm({ type: 'message', index: 0 }, msgs)).toBe('turn')
    expect(rowRhythm({ type: 'message', index: 1 }, msgs)).toBe('assistant')
    expect(rowRhythm({ type: 'tools', index: 0, entries: [] }, msgs)).toBe('tools')
  })
})
