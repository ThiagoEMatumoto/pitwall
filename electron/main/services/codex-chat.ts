import { normalizeAutoTitle } from '../../../shared/session-title'
import type { CodexNativeMessage } from '../../../shared/codex-native'
import { cleanPrompt } from './session-purpose'
import { open } from 'node:fs/promises'
import type { CodexMessage } from '../../../shared/codex-chat'
import { localDigest, scrubHistory } from './baton/local-briefing'
import { codexTranscriptPath } from './codex-thread'
import { createSecretRedactor } from './custom-env'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_MESSAGES = 100
const MAX_TEXT = 16_000
const MAX_TOTAL = 120_000

// A própria CLI pode colocar instruções e contexto na role user.
const GENERATED =
  /^(?:# AGENTS\.md instructions\b|\[Memória compartilhada\]|<(?:environment_context|permissions[ _]instructions|skills_instructions|system-reminder|multi_agent_role|turn_aborted|subagent_notification|user_instructions|system_reminder|developer_instructions|collaboration_mode|image|local_image)\b)/i

function readLine(line: string): { message: CodexMessage; event: boolean } | null {
  let row
  try {
    row = JSON.parse(line)
  } catch {
    // Uma escrita ainda incompleta no fim do arquivo é normal.
    return null
  }
  const event = row?.type === 'event_msg'
  const item = event && row.payload?.type === 'item_completed'
  const payload = item ? row.payload.item : row?.payload
  if (!payload || (payload.channel != null && !['commentary', 'final'].includes(payload.channel)))
    return null
  let message: CodexMessage
  if (item || (row.type === 'response_item' && payload.type === 'message')) {
    const { content } = payload
    if (!Array.isArray(content)) return null
    let role: CodexMessage['role']
    let kind: string
    if (item) {
      if (payload.type !== 'UserMessage' && payload.type !== 'AgentMessage') return null
      role = payload.type === 'UserMessage' ? 'user' : 'assistant'
      kind = role === 'user' ? 'text' : 'Text'
    } else {
      if (payload.role !== 'user' && payload.role !== 'assistant') return null
      role = payload.role
      kind = role === 'user' ? 'input_text' : 'output_text'
    }
    const text = content
      .filter((part) => part?.type === kind && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter((value) => !GENERATED.test(value))
      .join('\n')
    message = { role, text }
  } else if (event && (payload.type === 'user_message' || payload.type === 'agent_message')) {
    if (typeof payload.message !== 'string') return null
    message = {
      role: payload.type === 'user_message' ? 'user' : 'assistant',
      text: payload.message.trim(),
    }
  } else return null
  if (
    payload.phase != null &&
    !['commentary', 'partial_answer', 'final_answer'].includes(payload.phase)
  )
    return null
  if (message.role === 'user') {
    message.text = message.text.split(/\n\[Memória compartilhada\]/i, 1)[0].trimEnd()
  }
  if (!message.text || GENERATED.test(message.text)) return null
  return { message, event }
}

// Both the native client and the terminal reader already redact configured secrets.
// Never send Codex prompts to the Claude title generator.
export function codexPromptTitle(messages: readonly CodexNativeMessage[]): string | null {
  for (const { role, text } of messages) {
    if (role !== 'user' || GENERATED.test(text.trim())) continue
    const cleaned = cleanPrompt(scrubHistory(text))
    if (!cleaned || /^(?:<|\/\w|\[oculto\]|\[REDACTED\]|https?:\/\/)/i.test(cleaned)) continue
    const request = cleaned
      .replace(/https?:\/\/\S+/gi, '[link]')
      .replace(/(?<!\S)\S+@\S+/g, '[email]')
      .replace(/^(?:(?:oi|olá)[,!]?\s+)?(?:por favor[, ]+|você pode\s+|poderia\s+|please\s+)/i, '')
    const title = normalizeAutoTitle(request.split(/[.!?](?:\s|$)/, 1)[0])
    if (title && !/^(?:\[email\]|oi|olá|sim|ok|continue|pode seguir)$/i.test(title))
      return title.charAt(0).toUpperCase() + title.slice(1)
  }
  return null
}

function parseMessages(tail: string): CodexMessage[] {
  // O mesmo turno pode ser registrado como resposta e como evento. Prefira
  // mensagens canônicas por papel, preservando as repetições do usuário.
  const records = []
  const roles = new Set<CodexMessage['role']>()
  for (const line of tail.split('\n')) {
    const record = readLine(line)
    if (!record) continue
    records.push(record)
    if (!record.event) roles.add(record.message.role)
  }
  if (!records.length) return []
  const redact = createSecretRedactor()
  let remaining = MAX_TOTAL
  const messages: CodexMessage[] = []
  for (let i = records.length - 1; i >= 0 && messages.length < MAX_MESSAGES && remaining > 0; i--) {
    const { role, text } = records[i].message
    if (records[i].event && roles.has(role)) continue
    // Remova segredos ANTES de cortar para não exibir parte de uma credencial.
    const clean = scrubHistory(redact(text)).trim()
    if (!clean) continue
    const limit = Math.min(remaining, MAX_TEXT)
    const visible = clean.length <= limit ? clean : clean.slice(0, limit - 1) + '…'
    messages.push({ role, text: visible })
    remaining -= visible.length
  }
  return messages.reverse()
}

// Only a baton request scans the full rollout. A single large tool result
// can push the entire public conversation out of the chat window.
export async function readCodexDigest(sessionId: string, redact: (text: string) => string) {
  const path = await codexTranscriptPath(sessionId).catch(() => null)
  if (!path) throw new Error('Histórico local do Codex indisponível.')
  let previous: ReturnType<typeof readLine> = null
  const result = await localDigest(path, (line) => {
    const record = readLine(line)
    if (!record) return []
    const { role, text } = record.message
    // CLI rollouts may mirror each response_item in an adjacent event_msg.
    // Preserve repeated requests and older turns recorded only as events.
    if (
      previous &&
      previous.event !== record.event &&
      previous.message.role === role &&
      previous.message.text === text
    ) {
      previous = null
      return []
    }
    previous = record
    return [{ message: { role, content: scrubHistory(redact(text)) } }]
  }).catch(() => {
    throw new Error('Não foi possível ler a conversa do Codex.')
  })
  if (!result.digest.userPrompts.length && !result.digest.assistantNotes.length) {
    throw new Error('Histórico local do Codex indisponível.')
  }
  return result
}

// Cache pequeno, somente com texto já filtrado. Não releia/decripte as
// preferências nem analise o mesmo JSONL a cada tick do chat ocioso.
const snapshots = new Map<string, { stamp: string; messages: CodexMessage[] }>()

export async function readCodexMessages(sessionId: string): Promise<CodexMessage[]> {
  try {
    const path = await codexTranscriptPath(sessionId)
    if (!path) return []
    const file = await open(path, 'r')
    try {
      const { size, mtimeMs, ino } = await file.stat()
      const stamp = `${ino}:${mtimeMs}:${size}`
      const cached = snapshots.get(path)
      if (cached?.stamp === stamp) return cached.messages
      // Um byte extra permite distinguir o começo de uma linha inteira de
      // uma linha truncada. Nunca trate um fragmento como evento independente.
      const start = Math.max(0, size - MAX_BYTES - 1)
      const buffer = Buffer.alloc(size - start)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
      const first = start === 0 ? 0 : buffer.indexOf(10) + 1
      const messages =
        start > 0 && !first ? [] : parseMessages(buffer.toString('utf8', first, bytesRead))
      if (snapshots.size >= 12) snapshots.delete(snapshots.keys().next().value!)
      snapshots.set(path, { stamp, messages })
      return messages
    } finally {
      await file.close()
    }
  } catch {
    // Não exponha o caminho local de origem em mensagens de erro do IPC.
    throw new Error('Não foi possível ler a conversa do Codex.')
  }
}
