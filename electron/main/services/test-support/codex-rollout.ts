// Linhas de rollout com o shape conferido num arquivo real da codex-cli 0.179.0
// (~/.codex/sessions, 2026-12-22): cada mensagem do usuário sai como response_item
// (input_text) E como event_msg item_completed/UserMessage (text), e o turno aberto
// pela fila traz turn_trigger 'queue'. O conteúdo é sintético.
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'

const line = (at: number, type: string, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: new Date(at).toISOString(), ordinal: 1, type, payload }) + '\n'

export const contextLine = (at: number) =>
  line(at, 'response_item', {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: '# AGENTS.md instructions\n\nregras' }],
  })

export const queuedTurn = (at: number, text: string) =>
  line(at, 'event_msg', {
    type: 'task_started',
    turn_attribution: { turn_id: 't', turn_trigger: 'queue', root_turn_id: 't' },
    turn_id: 't',
  }) +
  line(at, 'response_item', {
    type: 'message',
    id: 'm1',
    role: 'user',
    content: [{ type: 'input_text', text }],
  }) +
  line(at, 'event_msg', {
    type: 'item_completed',
    thread_id: 'th',
    turn_id: 't',
    item: { type: 'UserMessage', id: 'm1', content: [{ type: 'text', text, text_elements: [] }] },
  })

export const assistantLine = (at: number, text: string) =>
  line(at, 'response_item', {
    type: 'message',
    role: 'assistant',
    content: [{ type: 'output_text', text }],
    phase: 'final_answer',
  })

// Rollout de uma conversa aberta em `at`: o id é UUIDv7 e a pasta é o dia dele.
export function createRollout(codexHome: string, at: number) {
  const hex = at.toString(16).padStart(12, '0')
  const threadId = `${hex.slice(0, 8)}-${hex.slice(8)}-7b81-ad41-c0c4fe979432`
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  const dir = join(
    codexHome,
    'sessions',
    String(d.getFullYear()),
    two(d.getMonth() + 1),
    two(d.getDate()),
  )
  mkdirSync(dir, { recursive: true })
  const stamp = new Date(at).toISOString().slice(0, 19).replaceAll(':', '-')
  const path = join(dir, `rollout-${stamp}-${threadId}.jsonl`)
  writeFileSync(path, contextLine(at))
  return { threadId, path, append: (lines: string) => appendFileSync(path, lines) }
}
