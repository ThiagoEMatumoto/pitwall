// O que a mãe mandou e a filha não recebeu. A fila responde 'queued' na hora, e o
// desfecho vem até 30 min depois, sem ninguém esperando por ele.
//
// Sem tabela nova: o desfecho de cada item já mora em handoff_wake_deliveries (wake_id =
// id do item), e a trilha do handoff guarda o que falta: 'message_queued' liga o item ao
// texto e ao pedido que ele respondia, e 'message_undelivered' diz quando e por quê.
import { getDb } from '../db'
import * as handoffStore from '../handoff-store'

export const LOSS_TEXT_CAP = 1500
const EXCERPT = 200
const SHOWN = 5
// Perdas que chegam juntas saem no mesmo aviso. Bem abaixo dos 30 min da fila: uma perda
// de que a mãe já foi avisada não volta no aviso da seguinte.
const SAME_NOTICE_MS = 5 * 60_000

// A mensagem ainda está guardada e pode entrar: reenviar a duplicaria.
const PARKED = {
  'awaiting-session':
    'a sessão da filha encerrou com a mensagem na fila; ela entra se a conversa voltar',
  'needs-confirmation':
    'ficou tempo demais na fila; o usuário decide no aviso do Pitwall (Enviar ou Descartar)',
  'maybe-undelivered':
    'a filha não confirmou se recebeu; o usuário decide no aviso do Pitwall (Reenviar ou Descartar)',
} as const
const FINAL = {
  expired: 'passou 30 min na fila sem poder entrar',
  'session-gone': 'a sessão da filha encerrou',
  cancelled: 'foi descartada da fila',
  'app-restart': 'o Pitwall reiniciou antes de ela sair',
  // Nem entrou na fila; o motivo específico vai em note.
  refused: 'a entrega foi recusada',
} as const

export type ParkedReason = keyof typeof PARKED
export type LossReason = ParkedReason | keyof typeof FINAL
export const isParked = (why: string | null): why is ParkedReason => why !== null && why in PARKED

export interface MessageLink {
  queueId: string
  text: string
  requestId: string | null
  by: 'mother' | 'human'
}

export interface LostMessage {
  text: string
  requestId: string | null
  reason: string
  at: number
  // false = ainda pode entrar sozinha.
  resend: boolean
}

export function linkMessage(handoffId: string, link: MessageLink): void {
  const text =
    link.text.length > LOSS_TEXT_CAP ? `${link.text.slice(0, LOSS_TEXT_CAP)}…` : link.text
  handoffStore.recordEvent(handoffId, 'message_queued', JSON.stringify({ ...link, text }))
}

export interface RecordedLoss {
  handoffId: string
  link: MessageLink
  // O motivo gravado antes para a mesma mensagem: a mãe já foi avisada dela.
  before: LossReason | null
}

// null = o item não era uma mensagem à filha (aviso à mãe, resposta a quem escalou).
export function recordLoss(queueId: string, why: LossReason, note?: string): RecordedLoss | null {
  const rows = getDb()
    .prepare(
      `SELECT handoff_id, event, detail FROM handoff_events
        WHERE event IN ('message_queued', 'message_undelivered')
          AND json_extract(detail, '$.queueId') = ? ORDER BY at, rowid`,
    )
    .all(queueId) as Array<{ handoff_id: string; event: string; detail: string }>
  const queued = rows.find((r) => r.event === 'message_queued')
  if (!queued) return null
  const previous = rows.filter((r) => r.event === 'message_undelivered').at(-1)
  const before = previous ? (JSON.parse(previous.detail).why as LossReason) : null
  if (before !== why) {
    handoffStore.recordEvent(
      queued.handoff_id,
      'message_undelivered',
      JSON.stringify({ queueId, why, note }),
    )
  }
  return { handoffId: queued.handoff_id, link: JSON.parse(queued.detail) as MessageLink, before }
}

interface Loss extends LostMessage {
  why: LossReason
  by: MessageLink['by']
}

// As últimas de cada handoff, da mais antiga para a mais nova. Sai da lista a que entrou
// depois, a que voltou para a fila e a resposta de um pedido já respondido de novo.
function losses(handoffId: string): Loss[] {
  const rows = getDb()
    .prepare(
      `SELECT json_extract(u.detail, '$.why') AS why, json_extract(u.detail, '$.note') AS note, u.at, q.detail AS link
         FROM handoff_events u
         JOIN handoff_events q ON q.handoff_id = u.handoff_id AND q.event = 'message_queued'
          AND json_extract(q.detail, '$.queueId') = json_extract(u.detail, '$.queueId')
         JOIN handoff_wake_deliveries d ON d.wake_id = json_extract(u.detail, '$.queueId')
         LEFT JOIN handoff_requests r ON r.id = json_extract(q.detail, '$.requestId')
        WHERE u.handoff_id = ? AND u.event = 'message_undelivered'
          AND NOT EXISTS (
            SELECT 1 FROM handoff_events later
             WHERE later.handoff_id = u.handoff_id AND later.event = 'message_undelivered'
               AND json_extract(later.detail, '$.queueId') = json_extract(u.detail, '$.queueId')
               AND later.rowid > u.rowid)
          AND (d.outcome IN ('expired', 'cancelled', 'not_running', 'no_screen', 'wake_failed')
            OR (d.outcome = 'held' AND d.detail = json_extract(u.detail, '$.why')))
          AND (r.resolved_at IS NULL OR r.resolved_at <= u.at)
        ORDER BY u.at DESC, u.rowid DESC LIMIT ${SHOWN}`,
    )
    .all(handoffId) as Array<{ why: LossReason; note: string | null; at: number; link: string }>
  return rows.reverse().map(({ why, note, at, link }) => {
    const { text, requestId, by } = JSON.parse(link) as MessageLink
    const reason = note ?? (isParked(why) ? PARKED[why] : FINAL[why])
    return { text, requestId, reason, at, resend: !isParked(why), why, by }
  })
}

export function lostMessages(handoffId: string, textCap = LOSS_TEXT_CAP + 1): LostMessage[] {
  return losses(handoffId).map(({ text, requestId, reason, at, resend }) => ({
    text: text.length > textCap ? `${text.slice(0, textCap)}…` : text,
    requestId,
    reason,
    at,
    resend,
  }))
}

// O corpo do aviso à mãe. Vazio = nada a dizer mais (entrou, ou foi respondido de novo).
export function lossNotice(handoffId: string): string {
  const open = getDb()
    .prepare(
      `SELECT MIN(created_at) AS at FROM handoff_wake_deliveries
        WHERE handoff_id = ? AND reason = 'undelivered' AND outcome IN ('queued','held','attention')`,
    )
    .get(handoffId) as { at: number | null }
  const all = losses(handoffId).filter((l) => l.why !== 'cancelled')
  if (all.length === 0) return ''
  const since = Math.min(all.at(-1)!.at, open.at ?? Infinity) - SAME_NOTICE_MS
  const lines = all.filter((l) => l.at >= since).map(noticeLine)
  return [...lines, 'Lista completa: undelivered em handoff_result.'].join('\n')
}

function noticeLine(l: Loss): string {
  const text = l.text.length > EXCERPT ? `${l.text.slice(0, EXCERPT)}…` : l.text
  const what = `${l.requestId ? `A resposta ao pedido ${l.requestId}` : 'A mensagem'}${l.by === 'human' ? ' do usuário' : ''}`
  const next = !l.resend
    ? 'Não reenvie.'
    : l.requestId
      ? 'Ela não entra mais. Se o pedido estiver aberto em handoff_result, responda de novo por handoff_answer.'
      : 'Ela não entra mais: se ainda valer, reenvie por handoff_message.'
  const at = new Date(l.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return `${what} não chegou à filha (${at}): ${l.reason.replace(/\.$/, '')}. ${next} Texto: "${text}"`
}
