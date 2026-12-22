// A mãe chama a filha concluída que dorme (handoff_message): sem processo, o
// SendMessage nativo não a alcança. Acorda pelo mesmo relance do resume e entrega
// pela fila on-idle, que espera a TUI subir e só escreve com a caixa de input
// livre. Colar logo depois do spawn cairia numa tela ainda sem prompt.
//
// O handoff não é reaberto: segue done, e a filha responde por SendMessage. Um
// handoff_report dela agora seria um reportDuplicate que não acorda ninguém, por
// isso o texto entregue diz a ela como responder. Com Codex numa das pontas não há
// SendMessage: a mãe lê a resposta no lastText do handoff_result.
import { nativeCodex } from '../codex-native'
import { codexTerminalThread } from '../codex-thread'
import { waitPtyReady } from '../dormant-panes'
import * as handoffStore from '../handoff-store'
import { sessionProvider, sessionsHaveSendMessage } from '../session-provider'
import { listOpen } from '../handoff-requests'
import { ptyManager } from '../pty-manager'
import { tuiMenuWatch } from '../tui-menu-watch'
import { trackQueued } from './answer-delivery'
import { deliveryReport } from './delivery-report'
import { attr, sanitizeBody } from './envelope-text'
import { getWakeQueue } from './handoff-wake'
import { wakeHandoffChild } from './spawn-child'
import type { Handoff } from '../../../../shared/types/ipc'

const CODEX_READY_TIMEOUT_MS = 30_000

export interface AsleepChildDelivery {
  childSessionId: string
  childAlias: string | null
  // false = na fila: entra quando a TUI da filha ficar ociosa.
  delivered: boolean
  // Por que ainda não entrou, quando não é só o fim do turno.
  deliveryDetail?: string
}

// O que a filha lê ao acordar. O apelido da mãe é o `to` do SendMessage; sem ele
// vale a regra do briefing (o `from` da mensagem que ela já recebeu). O texto da
// mãe sai sem caracteres de controle: a fila o escreve num bracketed-paste, e um
// ESC[201~ fecharia o paste com o resto virando tecla crua.
export function asleepChildMessage(
  handoffId: string,
  motherAlias: string | null,
  text: string,
  peer = true,
): string {
  const to = motherAlias
    ? `SendMessage({ to: "${attr(motherAlias)}" })`
    : 'SendMessage (o `to` é o `from` das mensagens que ela já te mandou)'
  const how = peer
    ? `responda a ela por ${to}`
    : 'responda aqui mesmo, na conversa (a mãe lê a sua última mensagem por handoff_result)'
  return [
    `[Pitwall] Você dormia e a sua mãe te acordou com a mensagem abaixo. O handoff ${handoffId} já foi entregue e continua concluído: ${how}, não por handoff_report.`,
    '',
    sanitizeBody(text),
  ].join('\n')
}

// Ordem das escritas: primeiro o processo, depois a mensagem. Se só a segunda
// falha, a filha fica acordada e ociosa (o hibernador a põe para dormir de novo)
// e a mãe recebe o motivo e o caminho que agora funciona, o SendMessage.
export async function messageAsleepChild(
  handoff: Handoff,
  text: string,
  fromSessionId: string | null,
): Promise<AsleepChildDelivery> {
  return wakeAndSend(handoff, text, fromSessionId, false)
}

export function messageRestartedChild(handoff: Handoff, text: string) {
  return wakeAndSend(handoff, text, handoff.motherSessionId, true)
}

async function wakeAndSend(
  handoff: Handoff,
  text: string,
  fromSessionId: string | null,
  restarting: boolean,
): Promise<AsleepChildDelivery> {
  let childSessionId: string
  try {
    childSessionId = (await wakeHandoffChild(handoff.id)).id
  } catch (err) {
    throw new Error(
      `Não deu para acordar a filha do handoff ${handoff.id}: ${err instanceof Error ? err.message : String(err)}. Nada foi entregue.`,
    )
  }
  const childAlias = handoffStore.childAlias(childSessionId)
  const peer = sessionsHaveSendMessage(handoff.motherSessionId, childSessionId)
  const undelivered = (why: string, alive: boolean): Error =>
    new Error(
      alive && !restarting
        ? `A filha do handoff ${handoff.id} foi acordada, mas a mensagem não foi entregue (${why}). Ela está viva agora: ${peer ? `mande por SendMessage${childAlias ? `({ to: "${childAlias}" })` : ''}` : 'confira por handoff_result'}.`
        : `A filha do handoff ${handoff.id} foi acordada, mas a mensagem não foi entregue (${why}).`,
    )

  // O Codex não tem tela para esperar. No nativo, quando o wake responde, a conversa já
  // está aberta; no terminal, o processo ainda vai abri-la.
  const terminalCodex = sessionProvider(childSessionId) === 'codex' && !nativeCodex(childSessionId)
  const ready = nativeCodex(childSessionId)
    ? 'ready'
    : await waitPtyReady(childSessionId, {
        isRunning: (id) => ptyManager.isRunning(id),
        ...(terminalCodex
          ? {
              screen: (id) => codexTerminalThread(id, ptyManager.getPid(id)),
              readyTimeoutMs: CODEX_READY_TIMEOUT_MS,
            }
          : {
              screen: (id) =>
                tuiMenuWatch.has(id) ? tuiMenuWatch.rescan(id) : Promise.resolve(null),
            }),
      })
  if (ready === 'exited') throw undelivered('o processo dela saiu logo depois de subir', false)
  if (ready === 'timeout') {
    const why = terminalCodex
      ? 'o Codex dela não abriu a conversa a tempo; pode estar esperando login ou confiança na pasta'
      : 'a TUI dela não ficou pronta a tempo'
    throw undelivered(why, true)
  }

  if (restarting) {
    // A espera acima permite outra passagem de bastão ou uma intervenção humana.
    const current = handoffStore.get(handoff.id)
    if (
      current?.motherSessionId !== fromSessionId ||
      current.childSessionId !== childSessionId ||
      (current.status !== 'running' && current.status !== 'needs_input') ||
      current.endedByUserAt != null ||
      current.dismissedAt != null ||
      listOpen({ handoffId: handoff.id }).some((r) => r.resolver === 'human_only')
    ) {
      throw undelivered('o vínculo ou o estado mudou durante a retomada', true)
    }
  }
  const queue = getWakeQueue()
  if (!queue) throw undelivered('a fila de entrega não está disponível', true)
  const sent = await queue.send({
    sessionId: childSessionId,
    text: restarting
      ? `[Pitwall] Sua mãe retomou o handoff ${handoff.id} após o reinício. Use handoff_progress para atualizar o andamento e handoff_ask para perguntas.\n\n` +
        sanitizeBody(text)
      : asleepChildMessage(
          handoff.id,
          handoffStore.childAlias(handoff.motherSessionId),
          text,
          peer,
        ),
    when: 'on-idle',
    ...(fromSessionId ? { fromSessionId } : {}),
  })
  if (!sent.ok) throw undelivered(sent.detail ?? sent.error, ptyManager.isRunning(childSessionId))
  if (!sent.delivered) {
    trackQueued(
      sent.queued,
      { handoffId: handoff.id, reason: 'message' },
      { text, requestId: null, by: 'mother' },
    )
  }
  const waiting = !sent.delivered && sent.queued.heldReason === 'thread-ambiguous'
  return {
    childSessionId,
    childAlias,
    delivered: sent.delivered,
    ...(waiting && { deliveryDetail: deliveryReport(sent).deliveryDetail }),
  }
}
