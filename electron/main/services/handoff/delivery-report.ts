// O que a mãe lê sobre uma mensagem à filha. 'queued' nunca é dito como entregue, e
// 'undelivered' sempre vem com o que ela faz a seguir.
import type { SendPromptResult } from '../../../../shared/types/send-prompt'

export interface DeliveryReport {
  delivery: 'delivered' | 'queued' | 'undelivered'
  deliveryDetail?: string
}

export const UNCONFIRMED_DETAIL =
  'O Codex não confirmou se recebeu. Não reenvie: a mensagem ainda pode entrar sozinha. O usuário decide no aviso do Pitwall (Reenviar ou Descartar); acompanhe por handoff_result.'

const HELD: Record<string, string> = {
  'menu-open':
    'A filha está parada numa aprovação ou menu. A mensagem sai depois que o usuário responder lá.',
  'input-dirty': 'Há texto não enviado na caixa de input da filha. A mensagem sai quando ele sair.',
  'thread-ambiguous':
    'O Codex da filha está abrindo ou trocando de conversa. A mensagem sai quando a conversa abrir; numa conversa nova, isso só acontece no primeiro turno dela. Não reenvie: você será avisada se ela expirar.',
  unparsed: 'A tela da filha não mostra a caixa de input livre. A mensagem sai quando mostrar.',
}

const REFUSED: Record<string, string> = {
  'no-screen':
    'Não há canal seguro para a filha agora: sem espelho da tela e, no Codex em Terminal, sem conversa identificada (nenhum turno ainda) ou com a fila da CLI recusando. Peça ao usuário para levar o texto ao terminal dela.',
  'not-running':
    'A sessão da filha não está mais viva. Confira handoff_result e peça ao usuário para retomá-la.',
  'wake-failed': 'A filha dormia e não acordou. Peça ao usuário para abrir a sessão dela.',
  cancelled: 'A mensagem foi descartada da fila no app. Confira com o usuário antes de repetir.',
}

export function deliveryReport(sent: SendPromptResult): DeliveryReport {
  if (!sent.ok) {
    const why = sent.error === 'no-screen' ? sent.detail : undefined
    return {
      delivery: 'undelivered',
      deliveryDetail: why ?? REFUSED[sent.error] ?? `Entrega recusada (${sent.error}).`,
    }
  }
  if (sent.delivered) return { delivery: 'delivered' }
  const { recovery, accepted, heldReason } = sent.queued
  if (recovery === 'maybe-undelivered') {
    return { delivery: 'undelivered', deliveryDetail: UNCONFIRMED_DETAIL }
  }
  return {
    delivery: 'queued',
    deliveryDetail: accepted
      ? 'Aceita pela fila do Codex, ainda não entregue: entra no fim do turno atual da filha. Não reenvie.'
      : heldReason
        ? HELD[heldReason]
        : 'Na fila do Pitwall: entra no fim do turno atual da filha. Não reenvie.',
  }
}
