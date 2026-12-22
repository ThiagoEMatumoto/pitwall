// Escrita na filha de handoff com a mesma prova da prompt-queue: só com a caixa de
// input livre na tela relida agora. O paste termina em \r, e um \r sobre um menu de
// permissão (claude) ou sobre o overlay de aprovação (Codex, sem espelho) o aprova.
// Não passa pelo gate 'attention' da fila: responder o handoff_ask é justamente o
// papel deste canal.
// Sem espelho não há tela que prove nada, e nada é digitado: a mensagem vai pela
// PromptQueue, que fala com o Codex por turn/start (Chat) ou pela fila da CLI (Terminal).

import { deliveryVerdict } from '../prompt-queue'
import { tuiMenuWatch, type TuiMenuWatch } from '../tui-menu-watch'
import { deliveryReport, UNCONFIRMED_DETAIL, type DeliveryReport } from './delivery-report'
import { getWakeQueue } from './handoff-wake'
import { injectIntoChild } from './inject'
import type { QueuedPrompt } from '../../../../shared/types/send-prompt'

// \t e \n ficam (o paste os mantém literais); ESC sai — um ESC[201~ no texto
// fecharia o bracketed-paste e o resto viraria tecla crua.
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f]/g

export type ChildWriteRefusal =
  | 'no-screen'
  | 'menu-open'
  | 'unparsed'
  | 'input-dirty'
  | 'not-running'
  // Pode ter entrado: não é recusa, mas também não autoriza dizer que chegou.
  | 'unconfirmed'

const REASON: Record<ChildWriteRefusal, string> = {
  'no-screen':
    'a filha não tem espelho da tela, e o Enter da mensagem poderia aprovar um overlay que ninguém viu. No Codex em Terminal, isso muda quando a conversa dela tiver o primeiro turno e a CLI aceitar `codex queue`. Acompanhe por handoff_result; quem intervém é o humano, no terminal dela.',
  'menu-open':
    'há um menu aberto na tela da filha (permissão/pergunta): o Enter da mensagem o responderia. Responda o menu no terminal dela primeiro.',
  unparsed:
    'a tela da filha não mostra a caixa de input livre (pode ser um menu não reconhecido); tente de novo em instantes.',
  'input-dirty': 'há texto não enviado na caixa de input da filha; espere ele sair.',
  'not-running': 'a sessão da filha encerrou. Confira handoff_result.',
  unconfirmed: UNCONFIRMED_DETAIL,
}

export class ChildWriteRefusedError extends Error {
  constructor(
    readonly reason: ChildWriteRefusal,
    detail: string = REASON[reason],
    // 'unconfirmed': o item segue na fila, esperando o usuário.
    readonly queued?: QueuedPrompt,
  ) {
    super(reason === 'unconfirmed' ? detail : `Não deu para entregar: ${detail}`)
    this.name = 'ChildWriteRefusedError'
  }
}

// queued = quem chamou acompanha o desfecho (trackQueued).
export interface ChildWriteReport extends DeliveryReport {
  queued?: QueuedPrompt
}

export async function injectIntoChildGuarded(
  childSessionId: string,
  text: string,
  watch: Pick<TuiMenuWatch, 'has' | 'rescan'> = tuiMenuWatch,
): Promise<ChildWriteReport> {
  const clean = text.replace(CONTROL_CHARS, '')
  if (!watch.has(childSessionId)) return sendThroughQueue(childSessionId, clean)
  const verdict = deliveryVerdict(null, await watch.rescan(childSessionId), false, 'now')
  if (verdict !== 'deliver') throw new ChildWriteRefusedError(verdict as ChildWriteRefusal)
  injectIntoChild(childSessionId, clean)
  return { delivery: 'delivered' }
}

async function sendThroughQueue(sessionId: string, text: string): Promise<ChildWriteReport> {
  const sent = await getWakeQueue()?.send({
    sessionId,
    text,
    when: 'on-idle',
    bypassAttention: true,
  })
  if (!sent) throw new ChildWriteRefusedError('no-screen')
  if (!sent.ok) {
    if (sent.error === 'not-running') throw new ChildWriteRefusedError('not-running')
    throw new ChildWriteRefusedError(
      'no-screen',
      sent.error === 'no-screen' ? sent.detail : undefined,
    )
  }
  const report = deliveryReport(sent)
  const queued = sent.delivered ? undefined : sent.queued
  if (report.delivery === 'undelivered')
    throw new ChildWriteRefusedError('unconfirmed', undefined, queued)
  return { ...report, ...(queued && { queued }) }
}
