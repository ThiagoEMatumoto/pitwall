// @vitest-environment node
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { codexTranscriptPath } from './codex-thread'
import { readCodexDigest, readCodexMessages, codexPromptTitle } from './codex-chat'

vi.mock('./codex-thread', () => ({ codexTranscriptPath: vi.fn() }))
vi.mock('./custom-env', () => ({
  createSecretRedactor: () => (value: string) => value.replaceAll('valor-do-cofre', '[REDACTED]'),
}))

let dir: string
let path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pitwall-chat-'))
  path = join(dir, 'rollout.jsonl')
  vi.mocked(codexTranscriptPath).mockImplementation(async (id) => (id === 'a' ? path : null))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const response = (role: string, text: string, phase?: string) =>
  JSON.stringify({
    type: 'response_item',
    payload: {
      type: 'message',
      role,
      phase,
      content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }],
    },
  })
const event = (type: string, message: string) =>
  JSON.stringify({ type: 'event_msg', payload: { type, message } })

it('projeta somente falas públicas sem duplicar eventos, contexto ou ferramentas', async () => {
  await writeFile(
    path,
    [
      response('user', '# AGENTS.md instructions for /tmp'),
      response('user', '<environment_context>interno</environment_context>'),
      response('developer', 'oculto'),
      response('user', 'Começar'),
      event('user_message', 'Começar'),
      event('agent_reasoning', 'interno'),
      response('assistant', 'pensamento', 'analysis'),
      response('assistant', 'Em andamento', 'commentary'),
      response('assistant', 'Primeiro resultado', 'partial_answer'),
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'function_call_output', output: 'oculto' },
      }),
      response('assistant', 'Concluído', 'final_answer'),
      '{incompleto',
    ].join('\n'),
  )
  expect(await readCodexMessages('a')).toEqual([
    { role: 'user', text: 'Começar' },
    { role: 'assistant', text: 'Em andamento' },
    { role: 'assistant', text: 'Primeiro resultado' },
    { role: 'assistant', text: 'Concluído' },
  ])
  expect(await readCodexMessages('b')).toEqual([])
})

it('filtra credenciais nos eventos antigos e atualiza o cache ao receber novas falas', async () => {
  await writeFile(path, event('user_message', 'olá\npassword=segredo\nvalor-do-cofre'))
  expect(await readCodexMessages('a')).toEqual([
    { role: 'user', text: 'olá\n[oculto]\n[REDACTED]' },
  ])
  await appendFile(path, '\n' + event('agent_message', '\x1b[32mOk\x1b[0m'))
  expect((await readCodexMessages('a')).at(-1)).toEqual({ role: 'assistant', text: 'Ok' })
})

it('limita a leitura final e o tamanho das mensagens sem quebrar o JSONL', async () => {
  await writeFile(
    path,
    [
      response('user', 'antigo'),
      'x'.repeat(2 ** 21),
      response('assistant', 'a'.repeat(30_000)),
      response('user', 'recente'),
    ].join('\n'),
  )
  const messages = await readCodexMessages('a')
  expect(messages).toHaveLength(2)
  expect(messages[0].text).toHaveLength(16_000)
  expect(messages[1].text).toBe('recente')
})

it('não expõe caminho do arquivo no erro de leitura', async () => {
  await expect(readCodexMessages('a')).rejects.toThrow(
    /^Não foi possível ler a conversa do Codex\.$/,
  )
  await expect(readCodexDigest('a', String)).rejects.toThrow(
    /^Não foi possível ler a conversa do Codex\.$/,
  )
  vi.mocked(codexTranscriptPath).mockRejectedValueOnce(new Error('private path'))
  await expect(readCodexDigest('a', String)).rejects.toThrow('Histórico local')
})

it('keeps event-only turns and repeated requests without replaying hook context', async () => {
  await writeFile(
    path,
    [
      response('user', '[Memória compartilhada] Contexto anterior'),
      event('user_message', 'Pedido antigo'),
      response('user', 'Continuar'),
      event('user_message', 'Continuar\n[Memória compartilhada] Contexto anterior'),
      response('user', 'Continuar'),
      response('assistant', 'interno', 'analysis'),
      response('assistant', 'Validação\naim_example1234\nvalor-do-cofre'),
      '{incompleto',
    ].join('\n'),
  )
  const { digest, sampled } = await readCodexDigest('a', (s) =>
    s.replaceAll('valor-do-cofre', '[REDACTED]'),
  )
  expect(sampled).toBe(false)
  expect(digest.userPrompts).toEqual(['Pedido antigo', 'Continuar', 'Continuar'])
  expect(digest.assistantNotes).toEqual(['Validação\n[oculto]\n[REDACTED]'])
})

it('rejects a rollout with no public messages', async () => {
  await writeFile(path, response('developer', 'interno'))
  await expect(readCodexDigest('a', String)).rejects.toThrow('Histórico local')
})

it('aceita eventos públicos item_completed e descarta raciocínio e canais privados', async () => {
  const item = (type: string, channel?: string) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type, channel, content: [{ type: 'Text', text: 'Resultado' }] },
      },
    })
  await writeFile(
    path,
    [
      response('user', 'Teste'),
      item('Reasoning'),
      item('AgentMessage', 'analysis'),
      item('AgentMessage', 'final'),
    ].join('\n'),
  )
  expect(await readCodexMessages('a')).toEqual([
    { role: 'user', text: 'Teste' },
    { role: 'assistant', text: 'Resultado' },
  ])
})

it('selects a useful human request instead of generated instructions or secrets', async () => {
  await writeFile(
    path,
    [
      response('user', '# AGENTS.md instructions for /workspace'),
      response('user', '<environment_context>setup</environment_context>'),
      response('user', 'password=segredo'),
      response('assistant', 'Pronto'),
      response('user', 'Por favor, revise o login no Safari.'),
      response('user', 'continue'),
    ].join('\n'),
  )
  expect(codexPromptTitle(await readCodexMessages('a'))).toBe('Revise o login no Safari')
  expect(codexPromptTitle([{ role: 'user', text: '<pitwall-handoff-update>private' }])).toBeNull()
  expect(codexPromptTitle([{ role: 'user', text: 'token=segredo' }])).toBeNull()
  expect(codexPromptTitle([{ role: 'user', text: '/model' }])).toBeNull()
})

it('keeps addresses and private links out of visible titles', () => {
  const text = 'Revise o acesso de pessoa@example.org em https://example.org/private'
  expect(codexPromptTitle([{ role: 'user', text }])).toBe('Revise o acesso de [email] em [link]')
})
