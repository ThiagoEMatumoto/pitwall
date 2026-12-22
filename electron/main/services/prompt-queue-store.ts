import type Database from 'better-sqlite3'
import { writeDurably } from './durable-write'
import { codexRolloutPath } from './codex-thread'
import { findTranscriptPath } from './transcript-path'
import { createAppendScanner } from './jsonl-append-scan'

// Persistência da PromptQueue no app.db (tabela prompt_queue_items, migration 062).
// Toda escrita é FULL: um 'queued' respondido ao chamador e um 'delivering' antes
// do write no PTY precisam sobreviver a kill -9 E a queda de energia.

export type PersistedState = 'queued' | 'delivering' | 'uncertain'

export interface PersistedPrompt {
  id: string
  sessionId: string
  ccSessionId: string | null
  text: string
  fromSessionId: string | null
  bypassAttention: boolean
  // Bytes crus do PTY (input segurado na hibernação), sem o paste + \r da injeção.
  raw: boolean
  state: PersistedState
  createdAt: number
  deliveringAt: number | null
}

export interface PromptQueueStore {
  insert(item: PersistedPrompt): void
  // ccSessionId: a conversa em que a mensagem entra de fato (o boot confere nela).
  markDelivering(id: string, at: number, ccSessionId: string | null): void
  setState(id: string, state: PersistedState): void
  updateText(id: string, text: string): void
  rebind(id: string, sessionId: string): void
  remove(id: string): void
  loadAll(): PersistedPrompt[]
  ccSessionOf(sessionId: string): string | null
}

interface Row {
  id: string
  session_id: string
  cc_session_id: string | null
  text: string
  from_session_id: string | null
  bypass_attention: number
  raw: number
  state: PersistedState
  created_at: number
  delivering_at: number | null
}

// getDb é lazy: a fila nasce no import do módulo, antes de o app abrir o banco.
// Toda escrita que falha LANÇA (e conta): quem chama decide — a fila não entrega
// sem o registro durável e retenta (ver PromptQueue.persist).
let persistFailures = 0

export function promptQueuePersistFailures(): number {
  return persistFailures
}

export function createPromptQueueStore(db: () => Database.Database): PromptQueueStore {
  const run = (sql: string, ...args: unknown[]): void => {
    try {
      writeDurably(db(), () => {
        db()
          .prepare(sql)
          .run(...args)
      })
    } catch (err) {
      persistFailures += 1
      throw err
    }
  }
  return {
    insert: (i) =>
      run(
        `INSERT INTO prompt_queue_items
           (id, session_id, cc_session_id, text, from_session_id, bypass_attention, raw, state, created_at, delivering_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        i.id,
        i.sessionId,
        i.ccSessionId,
        i.text,
        i.fromSessionId,
        i.bypassAttention ? 1 : 0,
        i.raw ? 1 : 0,
        i.state,
        i.createdAt,
        i.deliveringAt,
      ),
    markDelivering: (id, at, cc) =>
      run(
        `UPDATE prompt_queue_items SET state = 'delivering', delivering_at = ?,
           cc_session_id = COALESCE(?, cc_session_id) WHERE id = ?`,
        at,
        cc,
        id,
      ),
    setState: (id, state) => run('UPDATE prompt_queue_items SET state = ? WHERE id = ?', state, id),
    updateText: (id, text) => run('UPDATE prompt_queue_items SET text = ? WHERE id = ?', text, id),
    rebind: (id, sessionId) =>
      run('UPDATE prompt_queue_items SET session_id = ? WHERE id = ?', sessionId, id),
    remove: (id) => run('DELETE FROM prompt_queue_items WHERE id = ?', id),
    loadAll: () =>
      (
        db()
          .prepare('SELECT * FROM prompt_queue_items ORDER BY created_at ASC, rowid ASC')
          .all() as Row[]
      ).map((r) => ({
        id: r.id,
        sessionId: r.session_id,
        ccSessionId: r.cc_session_id,
        text: r.text,
        fromSessionId: r.from_session_id,
        bypassAttention: r.bypass_attention === 1,
        raw: r.raw === 1,
        state: r.state,
        createdAt: r.created_at,
        deliveringAt: r.delivering_at,
      })),
    ccSessionOf: (sessionId) => {
      const row = db().prepare('SELECT cc_session_id FROM sessions WHERE id = ?').get(sessionId) as
        { cc_session_id: string | null } | undefined
      return row?.cc_session_id ?? null
    },
  }
}

// ---- prova de entrega pelo transcript ----

// 'found' = a mensagem entrou na conversa; 'absent' = o transcript existe e
// nenhuma mensagem do usuário depois do write parece com ela; 'unknown' = sem
// transcript, ou algo parecido mas não igual (formatação divergiu).
export type TranscriptVerdict = 'found' | 'absent' | 'unknown'

// Folga de relógio entre o delivering_at (main) e o timestamp que o claude grava.
const CLOCK_SLACK_MS = 2_000
const PREFIX_CHARS = 120

const exact = (s: string) => s.replace(/\r\n?/g, '\n').trim()
const loose = (s: string) => s.replace(/\s+/g, ' ').trim()

const tag = (s: string, name: string): string | null =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)?.[1] ?? null

// Formas alternativas que o claude grava para o que foi digitado: '/cmd args'
// vira <command-name>/cmd</command-name>…<command-args>args</command-args> (com
// ou sem a barra, skill com <command-message> antes), e '!cmd' vira
// <bash-input>cmd</bash-input>. Volta ao texto digitado para comparar.
// Colagem: o claude 2.1.316 grava o texto colado (o wake da mãe, por exemplo) como
// <pasted_content id="N">\n…\n</pasted_content id="N">. Volta ao texto colado.
const PASTE_OPEN_RE = /<pasted_content\b[^>]*>\n?/g
const PASTE_CLOSE_RE = /\n?<\/pasted_content\b[^>]*>/g

function typedForm(raw: string): string {
  const content = raw.replace(PASTE_OPEN_RE, '').replace(PASTE_CLOSE_RE, '')
  const name = tag(content, 'command-name')
  if (name != null) {
    const cmd = name.trim().startsWith('/') ? name.trim() : `/${name.trim()}`
    const args = tag(content, 'command-args')?.trim()
    return args ? `${cmd} ${args}` : cmd
  }
  const bash = tag(content, 'bash-input')
  if (bash != null) return `!${bash.trim()}`
  return content
}

// O texto que a fila escreveu, na mesma forma de typedForm ('! cmd' = '!cmd').
function sentForm(text: string): string {
  const t = text.trim()
  return t.startsWith('!') ? `!${t.slice(1).trim()}` : t
}

interface UserPrompt {
  text: string
  // queued_command: o claude registra a mensagem que chegou com ele trabalhando —
  // é a fila entregando, não alguém digitando o mesmo texto.
  queued: boolean
}

// O que o usuário (ou o paste) mandou: a linha 'user' com texto, ou o
// queued_command que o claude grava quando a mensagem chega com ele trabalhando.
// tool_result e isMeta (comandos/skills) não são mensagem digitada.
function userPrompt(obj: Record<string, unknown>): UserPrompt | null {
  if (obj.type === 'attachment') {
    const a = obj.attachment as { type?: unknown; prompt?: unknown } | undefined
    return a?.type === 'queued_command' && typeof a.prompt === 'string'
      ? { text: typedForm(a.prompt), queued: true }
      : null
  }
  if (obj.type !== 'user' || obj.isMeta === true) return null
  const content = (obj.message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return { text: typedForm(content), queued: false }
  if (!Array.isArray(content)) return null
  const texts = content
    .filter(
      (c): c is { type: 'text'; text: string } => c?.type === 'text' && typeof c.text === 'string',
    )
    .map((c) => c.text)
  return texts.length > 0 ? { text: typedForm(texts.join('\n')), queued: false } : null
}

// Prova de entrega: o veredito e se a conversa já andou depois da mensagem (uma
// linha do assistant gravada depois dela). Só o 'answered' sobrevive a uma queda
// de energia com mais confiança: o claude não faz fsync do JSONL.
export interface TranscriptProof {
  verdict: TranscriptVerdict
  answered: boolean
}

// Mensagem no rollout do Codex (shape conferido na 0.179.0): a do usuário sai como
// response_item e como item_completed/UserMessage. O texto é o enviado, sem as tags
// do claude. AGENTS.md e contexto vêm com role user, mas não casam com o texto.
function rolloutLine(obj: Record<string, unknown>): { role: string; text: string } | null {
  const payload = obj.payload as Record<string, unknown> | undefined
  const item = (
    obj.type === 'event_msg' && payload?.type === 'item_completed'
      ? payload.item
      : obj.type === 'response_item' && payload?.type === 'message'
        ? payload
        : null
  ) as { type?: unknown; role?: unknown; content?: unknown } | null
  if (!item) return null
  const role =
    item.type === 'UserMessage' ? 'user' : item.type === 'AgentMessage' ? 'assistant' : item.role
  if ((role !== 'user' && role !== 'assistant') || !Array.isArray(item.content)) return null
  const text = item.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n')
  return { role, text }
}

// Uma linha do JSONL reduzida ao que a prova lê. As demais (meta, tool_result,
// system…) não mudam o veredito em nenhuma posição.
type ProofLine =
  | { kind: 'assistant' }
  | { kind: 'broken'; raw: string }
  | { kind: 'prompt'; ts: number; prompt: UserPrompt }

function proofLine(line: string): ProofLine | null {
  if (!line.trim()) return null
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(line) as Record<string, unknown>
  } catch {
    return { kind: 'broken', raw: line }
  }
  const codex = rolloutLine(obj)
  if (obj.type === 'assistant' || codex?.role === 'assistant') return { kind: 'assistant' }
  const prompt = codex ? { text: sentForm(codex.text), queued: false } : userPrompt(obj)
  if (prompt == null) return null
  const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN
  return { kind: 'prompt', ts, prompt }
}

function proofOf(lines: Iterable<ProofLine>, text: string, since: number): TranscriptProof {
  const want = exact(sentForm(text))
  const wantLoose = loose(sentForm(text))
  const wantPrefix = wantLoose.slice(0, PREFIX_CHARS)
  let similar = false
  let found = false
  for (const line of lines) {
    if (line.kind === 'broken') {
      // Linha cortada no meio (o claude morreu escrevendo): pode ser a nossa.
      if (!found && line.raw.includes(wantPrefix.slice(0, 40))) similar = true
      continue
    }
    if (found) {
      if (line.kind === 'assistant') return { verdict: 'found', answered: true }
      continue
    }
    if (line.kind === 'assistant') continue
    const { ts, prompt } = line
    if (Number.isFinite(ts) && ts < since - CLOCK_SLACK_MS) continue
    const got = prompt.text
    if (exact(got) === want) {
      // Depois do delivering_at = prova. Na folga de relógio (antes dele) ou sem
      // timestamp, texto igual pode ser a mensagem anterior idêntica ('ok', 'ok'):
      // só vale com o queued_command; sem ele é ambíguo — 'unknown' (visível).
      if ((Number.isFinite(ts) && ts >= since) || prompt.queued) found = true
      else similar = true
      continue
    }
    const gotLoose = loose(got)
    if (
      gotLoose === wantLoose ||
      gotLoose.includes(wantPrefix) ||
      wantLoose.includes(gotLoose.slice(0, PREFIX_CHARS))
    ) {
      similar = true
    }
  }
  if (found) return { verdict: 'found', answered: false }
  return { verdict: similar ? 'unknown' : 'absent', answered: false }
}

function* proofLines(lines: Iterable<string>): Generator<ProofLine> {
  for (const raw of lines) {
    const line = proofLine(raw)
    if (line) yield line
  }
}

export function transcriptProof(
  jsonl: string | null,
  text: string,
  since: number,
): TranscriptProof {
  if (jsonl == null) return { verdict: 'unknown', answered: false }
  return proofOf(proofLines(jsonl.split('\n')), text, since)
}

// O tick da fila prova a entrega a cada poucos segundos enquanto ela não se
// confirma: cada chamada lê só o que o claude acrescentou desde a anterior.
// Assistants seguidos viram um: a prova só pergunta se houve algum depois.
const proofScanner = createAppendScanner<ProofLine[]>(
  () => [],
  (lines, raw) => {
    const line = proofLine(raw)
    if (!line) return
    if (line.kind === 'assistant' && lines.at(-1)?.kind === 'assistant') return
    lines.push(line)
  },
  64,
)

function* withTail(lines: ProofLine[], tail: ProofLine | null): Generator<ProofLine> {
  yield* lines
  if (tail) yield tail
}

export function transcriptVerdict(
  jsonl: string | null,
  text: string,
  since: number,
): TranscriptVerdict {
  return transcriptProof(jsonl, text, since).verdict
}

export function deliveryProof(
  ccSessionId: string | null,
  text: string,
  since: number,
): TranscriptProof {
  if (!ccSessionId) return { verdict: 'unknown', answered: false }
  const rollout = codexRolloutPath(ccSessionId)
  const path = rollout ?? findTranscriptPath(ccSessionId)
  if (!path) return { verdict: 'unknown', answered: false }
  const scan = proofScanner.scan(path)
  if (!scan) return { verdict: 'unknown', answered: false }
  // A linha sem '\n' no fim conta, como no split('\n'), mas não fica no cache.
  const proof = proofOf(withTail(scan.state, proofLine(scan.partial)), text, since)
  // A fila do Codex pode estar segurando a mensagem: não estar no rollout não prova
  // que ela não vai entrar, e 'absent' autorizaria o boot a reenviar.
  return rollout && proof.verdict === 'absent' ? { ...proof, verdict: 'unknown' } : proof
}
