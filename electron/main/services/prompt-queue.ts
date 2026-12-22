import { randomUUID } from 'node:crypto'
import type { LiveStatus, ScreenScan } from '../../../shared/tui/attention-reason'
import type {
  PromptQueueCounters,
  PromptQueueEvent,
  PromptQueueEventKind,
  PromptQueueSnapshot,
  QueuedPrompt,
  SendPromptError,
  SendPromptInput,
  SendPromptResult,
  SendPromptWhen,
} from '../../../shared/types/send-prompt'
import type { CliQueue, CliQueueHold, CliQueueRefusal } from './codex-queue'
import type { PersistedPrompt, PromptQueueStore, TranscriptProof } from './prompt-queue-store'
import { promptQueuePersistFailures } from './prompt-queue-store'

// Fila de prompts por sessão, entregues no fim do turno. A regra de segurança é
// uma só: só escrever com prova positiva de que a caixa de input está ociosa. O
// claude 2.1.286 grava 'idle' no fim de turno e às vezes ainda 'idle' com a
// permissão já aberta (o arquivo de status atrasa), e um menu que o parser não
// reconhece (drift da CLI) não aparece como menu — por isso a tela é relida na
// hora da entrega e nem o status nem a ausência de menu autorizam nada.

export const PROMPT_TTL_MS = 30 * 60_000
// Item que sobreviveu a um kill/reboot nunca expira: espera a conversa voltar a ter
// PTY (resume ou wake) ou a decisão do usuário. Até STALE_RESTORE_MS de idade ele é
// entregue sozinho — 15 min cobrem com folga um crash/kill -9 e reabrir o app.
// Mais velho que isso (noite, fim de semana, queda de energia longa), o usuário
// pode já ter reenviado à mão ou a instrução perdeu o contexto ('pode fazer o
// deploy'): vira 'needs-confirmation' e só sai com Enviar/Descartar.
export const STALE_RESTORE_MS = 15 * 60_000
// Item restaurado esperando a conversa voltar (resume/wake) não fica parado em
// silêncio: se ela não voltou 2 min depois do fim do restore do workspace, o item
// aparece no toast (enviar quando ela voltar / descartar). Continua no banco.
export const AWAITING_NOTICE_MS = 2 * 60_000
// expiresAt de item restaurado parado: não expira (o número cabe no JSON do IPC).
const NEVER = Number.MAX_SAFE_INTEGER
// Espera depois da borda do fim de turno: a TUI termina de desenhar a tela.
export const SETTLE_MS = 400
// Rede de segurança pra borda perdida (índice de status sem watcher, flip rápido).
export const POLL_MS = 3_000
// Depois de uma entrega, a próxima espera o claude trabalhar (o status ainda diz
// idle por um instante). Se ele nunca trabalhar, a fila não fica presa por isto.
export const AWAIT_WORK_MS = 15_000
// Depois do write a linha segue 'delivering' no app.db até o transcript provar que a
// mensagem entrou na conversa. Achada a linha 'user', ela só sai do banco com a
// resposta do assistant gravada depois dela ou passada a janela de writeback do
// kernel: o claude não faz fsync do JSONL, e uma queda de energia antes disso
// apagaria a mensagem dos dois lados.
export const WRITEBACK_MS = 30_000
// Sem a linha 'user' depois disto, a entrega vira 'talvez não entregue' (visível,
// Reenviar/Descartar) em vez de sumir ou ser reenviada às cegas.
export const CONFIRM_GIVEUP_MS = 60_000

interface NativeChat {
  send(text: string): Promise<void>
}
export interface PromptQueueDeps {
  nativeChat?(sessionId: string): NativeChat | undefined
  // Codex no Terminal: a fila da própria CLI, o único canal que não digita no PTY.
  // null = outro provedor, ou conversa sem id ainda; refused = o destino não é certo
  // nem vai ficar; held = ainda não é, e a mensagem espera. Só é consultada sem espelho.
  cliQueue?(sessionId: string): Promise<CliQueue | CliQueueRefusal | CliQueueHold | null>
  isRunning(sessionId: string): boolean
  // null = sem arquivo de status (sessão subindo ou fora do índice).
  status(sessionId: string): LiveStatus | null
  // Tela relida agora. null = PTY sem espelho headless.
  screen(sessionId: string): Promise<ScreenScan | null>
  // false = o status vem só da PTY (Codex): nunca diz 'waiting', então não prova nada.
  nativeStatus(sessionId: string): boolean
  handoffAsking(sessionId: string): boolean
  // raw = o texto já são os bytes do PTY (input segurado na hibernação).
  write(sessionId: string, text: string, raw: boolean): void
  // Escrita de fato no PTY (agora ou ao sair da fila) — nunca no enfileiramento.
  delivered?(sessionId: string, fromSessionId: string | undefined, by: 'human' | undefined): void
  emit(snapshot: PromptQueueSnapshot): void
  warn(event: Record<string, unknown>): void
  now?(): number
  // A PTY saiu sem ser o fim da conversa (hibernação): devolve o sessions.id da
  // sessão acordada para os itens seguirem nela, ou null se não acordou. null aqui
  // (em vez da promessa) = saída comum, os itens terminam como session-gone.
  redirectOnExit?(sessionId: string): Promise<string | null> | null
  // O /exit da hibernação já foi escrito e a PTY ainda não saiu: nada é escrito nela,
  // nem 'now'. Os itens esperam o exit e seguem para a sessão acordada.
  isHibernating?(sessionId: string): boolean
  // Última palavra antes do write (síncrona, logo antes de escrever). false = segura
  // o item na fila.
  beforeWrite?(sessionId: string, text: string): boolean
  // Persistência (app.db). Sem store a fila é só memória (testes antigos).
  store?: PromptQueueStore
  // Conversa que a PTY segura agora (índice ~/.claude/sessions): a linha sessions
  // guarda o cc do spawn e não acompanha /clear nem /resume. null = sem prova.
  liveCcOf?(sessionId: string): string | null
  // Envelope de handoff (wake da mãe / resposta à filha) restaurado cujos handoffs
  // já terminaram: chegaria fora de contexto, sai descartado (discardedObsolete).
  isObsolete?(id: string, text: string): boolean
  // A mensagem 'delivering' entrou na conversa (e a conversa andou depois dela)?
  // Usado no boot e na confirmação de cada entrega.
  deliveryProof?(ccSessionId: string | null, text: string, since: number): TranscriptProof
}

const NO_PROOF: TranscriptProof = { verdict: 'unknown', answered: false }

// Entrega escrita no PTY cuja linha ainda está no banco esperando a prova.
interface Confirming {
  item: Item
  deliveringAt: number
  foundAt: number | null
}

type Verdict =
  'deliver' | 'busy' | 'attention' | 'no-screen' | HoldVerdict
type HoldVerdict = NonNullable<QueuedPrompt['heldReason']>

export function deliveryVerdict(
  status: LiveStatus | null,
  scan: ScreenScan | null,
  handoffAsking: boolean,
  when: SendPromptWhen = 'on-idle',
): Verdict {
  if (!scan) return 'no-screen'
  // O menu cru, sem o filtro por status: com o arquivo atrasado o gate por status
  // esconderia justamente a permissão que o \r aprovaria.
  if (scan.menu) return 'menu-open'
  // 'now' aceita sessão trabalhando: o claude enfileira o que chega no input.
  if (when === 'on-idle' && status !== 'idle' && status !== 'waiting') return 'busy'
  if (handoffAsking) return 'attention'
  if (!scan.inputPrompt) return 'unparsed'
  // Rascunho do usuário na caixa: o paste + \r o enviaria. Espera ele limpar/enviar.
  if (scan.inputDirty) return 'input-dirty'
  return 'deliver'
}

// Sem espelho não há tela pra provar nada: 'now' só escreve se o status nativo não
// diz que a sessão está esperando você (permissão/pergunta no 2.1.286). Status da
// PTY (Codex) só conhece starting/working/idle: o overlay de aprovação parado parece
// 'idle' e o \r o aprovaria — recusa sempre.
function blindVerdict(
  status: LiveStatus | null,
  handoffAsking: boolean,
  nativeStatus: boolean,
): Verdict {
  if (handoffAsking) return 'attention'
  if (!nativeStatus) return 'no-screen'
  return status === 'waiting' ? 'no-screen' : 'deliver'
}

const REFUSAL: Partial<Record<Verdict, SendPromptError>> = {
  'menu-open': 'menu-open',
  attention: 'attention',
  unparsed: 'unparsed',
  'no-screen': 'no-screen',
  'input-dirty': 'input-dirty',
}

const isHold = (v: Verdict): v is HoldVerdict =>
  v === 'menu-open' || v === 'unparsed' || v === 'input-dirty' || v === 'thread-ambiguous'

// De onde a mensagem saiu e quem a escreveu: só o aviso da entrega lê.
type Origin = Pick<SendPromptInput, 'fromSessionId' | 'by'>

interface Item extends QueuedPrompt {
  holding: boolean
  // Alvo de verdade de um item persistido: a conversa, que troca de sessions.id ao retomar.
  ccSessionId: string | null
  // cc da linha sessions da PTY (o do spawn): é com ele que o restore do workspace e o
  // wake retomam a pane, mesmo depois de um /clear que moveu ccSessionId. Derivado
  // da linha sessions, não persistido.
  paneCc: string | null
  fromSessionId?: string
  // Fora do app.db: só serve ao pulso da entrega, que exige a PTY de origem viva,
  // e nenhuma PTY atravessa um kill/reboot. Item restaurado nunca pulsa.
  by?: 'human'
  bypassAttention?: boolean
  raw?: boolean
  // Fora do app.db: não sobrevive a um kill (o /exit da hibernação).
  ephemeral?: boolean
  // Veio do app.db no boot: não expira, e velho demais pede confirmação.
  restored?: boolean
  // O usuário mandou enviar (Reenviar/Enviar): não pede confirmação de novo.
  confirmed?: boolean
  // O insert no app.db falhou: só existe em memória. Não é entregue até gravar
  // (tryDeliver retenta) — um kill depois do write não deixaria prova nenhuma.
  unpersisted?: boolean
  // Como saiu da fila: o send() que a criou lê isto depois dos awaits.
  outcome?: PromptQueueEventKind
  // A fila da CLI recusou dentro do próprio send(): quem chamou recebe no-screen.
  refused?: boolean
  // Quando foi entregue à fila da CLI. Ela pode soltar a mensagem muito depois (turno
  // abortado, conversa retomada), então a prova é procurada mesmo após desistir.
  cliSince?: number
}

function chatVerdict(status: LiveStatus | null, asking: boolean): Verdict {
  if (status === 'waiting') return 'menu-open'
  if (asking) return 'attention'
  return status === 'idle' ? 'deliver' : 'busy'
}

// Já está nas mãos do Codex: trocar, cancelar, expirar ou reenviar daqui mentiria.
const committed = (item: Item): boolean => item.accepted === true

export class PromptQueue {
  private readonly sending = new Set<Item>()
  private items: Item[] = []
  private counters: PromptQueueCounters = {
    delivered: 0,
    expired: 0,
    sessionGone: 0,
    refusedMenuOpen: 0,
    refusedUnparsed: 0,
    refusedInputDirty: 0,
    wakeFailed: 0,
    restored: 0,
    restoredDelivered: 0,
    maybeUndelivered: 0,
    needsConfirmation: 0,
    discardedObsolete: 0,
    awaitingNoticed: 0,
  }
  // Itens de antes de um kill/reboot sem PTY viva da conversa ainda, e os
  // 'maybe-undelivered' que esperam o usuário decidir. Fora de `items` porque o
  // tick trataria o sessionId antigo (PTY morta) como session-gone.
  private parked: Item[] = []
  // No quit limpo as PTYs morrem por killAll: isso não é session-gone para o banco.
  private shuttingDown = false
  private lastEvent: PromptQueueEvent | null = null
  // sessionId → quando a última entrega saiu (espera o claude trabalhar).
  private awaitingWork = new Map<string, number>()
  private delivering = new Set<string>()
  // sessionId que saiu e cujos itens esperam o wake para mudar de sessão.
  private rebinding = new Set<string>()
  private confirming: Confirming[] = []
  // Linhas que deviam ter saído do banco (cancelada, expirada, entregue com prova)
  // e cujo DELETE falhou: o tick retenta, senão o boot as traria de volta.
  private pendingRemoval = new Set<string>()
  private settleTimers = new Map<string, NodeJS.Timeout>()
  private poll: NodeJS.Timeout | null = null
  private noticeTimer: NodeJS.Timeout | null = null

  constructor(private deps: PromptQueueDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  // A filha em needs_input espera a resposta da mãe: a resposta a um pedido é
  // justamente o que ela aguarda, então não pode ficar presa no gate 'attention'
  // (com outro pedido aberto ela segue needs_input depois desta resposta). Decidido
  // pela flag de quem enfileira, não pelo texto: qualquer um digita '<pitwall-answer'.
  private askingFor(sessionId: string, bypassAttention: boolean | undefined): boolean {
    return !bypassAttention && this.deps.handoffAsking(sessionId)
  }

  // Algum item ainda não entregue cita este trecho (o nome de um temp de imagem)?
  // Inclui os estacionados (esperando a conversa ou a decisão do usuário) e os
  // escritos que ainda esperam a prova: sem ela voltam como 'talvez não entregue'.
  references(fragment: string): boolean {
    const cites = (i: Item) => i.text.includes(fragment)
    return (
      this.items.some(cites) ||
      this.parked.some(cites) ||
      this.confirming.some((c) => cites(c.item))
    )
  }

  snapshot(): PromptQueueSnapshot {
    return {
      items: [...this.items, ...this.parked].map(publicItem),
      counters: { ...this.counters, persistFailed: promptQueuePersistFailures() },
      lastEvent: this.lastEvent,
    }
  }

  async send(input: SendPromptInput): Promise<SendPromptResult> {
    const { sessionId, text, when, fromSessionId, by, bypassAttention, raw, ephemeral } = input
    if (!this.deps.isRunning(sessionId)) return { ok: false, error: 'not-running' }
    const chat = this.deps.nativeChat?.(sessionId)
    if (chat && raw) return { ok: false, error: 'no-screen' }
    if (chat && when === 'now') {
      const verdict = chatVerdict(
        this.deps.status(sessionId),
        this.askingFor(sessionId, bypassAttention),
      )
      if (verdict !== 'deliver') {
        this.countRefusal(sessionId, verdict)
        return { ok: false, error: REFUSAL[verdict] ?? 'attention' }
      }
      try {
        await chat.send(text)
      } catch {
        return { ok: false, error: 'not-running' }
      }
      this.deps.delivered?.(sessionId, fromSessionId, by)
      return { ok: true, delivered: true }
    }
    const scan = chat ? null : await this.deps.screen(sessionId)
    if (when === 'now' && !this.deps.isHibernating?.(sessionId)) {
      return this.sendNow(sessionId, text, scan, { fromSessionId, by }, bypassAttention)
    }
    // Hibernando não há tela que importe: o destino é a sessão acordada.
    if (!chat && !scan && !this.deps.isHibernating?.(sessionId)) {
      const cli = raw || when === 'now' ? null : await this.deps.cliQueue?.(sessionId)
      if (!cli) return { ok: false, error: 'no-screen' }
      if ('refused' in cli) return { ok: false, error: 'no-screen', detail: cli.refused }
    }
    const item = this.enqueue(sessionId, text, {
      fromSessionId,
      by,
      bypassAttention,
      raw,
      ephemeral,
    })
    const head = this.items.find((i) => i.sessionId === sessionId)
    if (head === item && (await this.tryDeliver(sessionId, item))) {
      return { ok: true, delivered: true }
    }
    // Atrás de uma que espera a conversa abrir, a espera é a mesma.
    if (head !== item && head?.heldReason === 'thread-ambiguous') this.hold(item, head.heldReason)
    // A PTY pode morrer (ou o item ser cancelado) durante a releitura da tela: sair
    // da fila não é entrega. O evento terminal já saiu antes de o chamador saber o id.
    if (item.outcome === 'delivered') return { ok: true, delivered: true }
    if (item.refused) return { ok: false, error: 'no-screen' }
    if (item.outcome === 'cancelled') return { ok: false, error: 'cancelled' }
    if (item.outcome) return { ok: false, error: 'not-running' }
    if (item.unpersisted)
      return { ok: true, delivered: false, queued: publicItem(item), durable: false }
    return { ok: true, delivered: false, queued: publicItem(item) }
  }

  private sendNow(
    sessionId: string,
    text: string,
    scan: ScreenScan | null,
    origin: Origin,
    bypassAttention: boolean | undefined,
  ): SendPromptResult {
    const status = this.deps.status(sessionId)
    const asking = this.askingFor(sessionId, bypassAttention)
    const verdict = scan
      ? deliveryVerdict(status, scan, asking, 'now')
      : blindVerdict(status, asking, this.deps.nativeStatus(sessionId))
    const error = REFUSAL[verdict]
    if (error) {
      this.countRefusal(sessionId, verdict)
      return { ok: false, error }
    }
    this.write(sessionId, text, false, origin)
    return { ok: true, delivered: true }
  }

  // Coalescing: troca o texto de um item que ainda não saiu. Seguro contra a
  // entrega em curso: tryDeliver lê head.text DEPOIS do await da tela, e write+finish
  // são síncronos — ou o texto novo sai, ou o item já saiu e isto devolve false.
  replaceText(id: string, text: string): boolean {
    const item = this.find(id)
    if (!item || this.sending.has(item) || committed(item)) return false
    // Sem o texto novo no banco, um kill entregaria o velho: quem chama faz outro item.
    if (!item.unpersisted && !this.persist(id, 'updateText', (st) => st.updateText(id, text))) {
      return false
    }
    item.text = text
    this.publish()
    return true
  }

  cancel(id: string): boolean {
    const item = this.find(id)
    if (!item || this.sending.has(item) || committed(item)) return false
    this.finish(item, 'cancelled')
    return true
  }

  // "Talvez não entregue — reenviar?": o usuário decidiu reenviar. Volta a ser um
  // item normal da conversa; sem PTY viva, espera o resume como os outros.
  resend(id: string): boolean {
    const item = this.parked.find(
      (i) => i.id === id && i.recovery && i.recovery !== 'awaiting-session',
    )
    if (!item) return false
    this.persist(id, 'setState', (st) => st.setState(id, 'queued'))
    item.recovery = 'awaiting-session'
    item.confirmed = true
    if (this.deps.isRunning(item.sessionId)) this.attach([item], item.sessionId)
    else this.publish()
    return true
  }

  // Quit limpo: as PTYs vão morrer por killAll e a fila não deve apagar do banco o
  // que estava esperando — o próximo boot reentrega quando a conversa voltar.
  suspendForShutdown(): void {
    this.shuttingDown = true
    this.dispose()
  }

  // Boot, antes do restore(): o que vai voltar do app.db. Quem acompanha os itens
  // (ledger de handoff) se reidrata com isto antes de o restore publicar desfechos.
  restorable(): Array<{ id: string; text: string }> {
    try {
      return this.deps.store?.loadAll().map((r) => ({ id: r.id, text: r.text })) ?? []
    } catch (err) {
      this.deps.warn({ event: 'prompt_queue_load_failed', detail: String(err) })
      return []
    }
  }

  // Boot: carrega o que o processo anterior aceitou e não terminou. 'delivering'
  // nunca é reenviado às cegas: o transcript da conversa decide (ver
  // reconcileDelivering). Chamado uma vez, antes de qualquer PTY subir.
  restore(): void {
    const store = this.deps.store
    if (!store) return
    let rows: PersistedPrompt[]
    try {
      rows = store.loadAll()
    } catch (err) {
      // Banco ilegível: a fila nasce vazia em vez de derrubar o registro do IPC.
      this.deps.warn({ event: 'prompt_queue_load_failed', detail: String(err) })
      return
    }
    for (const row of rows) {
      const paneCc = this.rowCcOf(row.sessionId)
      const item = fromRow(row, row.ccSessionId ?? paneCc, paneCc)
      this.counters.restored++
      this.parked = [...this.parked, item]
      if (this.discardIfObsolete(item)) continue
      if (row.state === 'delivering') this.reconcileDelivering(item, row)
      if (item.outcome) continue
      if (item.recovery === 'awaiting-session' && this.isStale(item)) {
        this.markNeedsConfirmation(item)
      }
    }
    if (this.parked.length > 0) this.ensurePoll()
    // Fim do restore do main; o do renderer (onWorkspaceRestored) rearma o prazo.
    this.armAwaitingNotice()
    this.publish()
  }

  // O renderer terminou de restaurar as panes: quem ainda espera conversa tem
  // AWAITING_NOTICE_MS a partir de agora para ela ficar viva.
  onWorkspaceRestored(): void {
    this.armAwaitingNotice()
  }

  private armAwaitingNotice(): void {
    if (!this.parked.some((i) => i.recovery === 'awaiting-session')) return
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null
      this.noticeAwaiting()
    }, AWAITING_NOTICE_MS)
    this.noticeTimer.unref?.()
  }

  private noticeAwaiting(): void {
    const waiting = this.parked.filter((i) => i.recovery === 'awaiting-session' && !i.waitingNotice)
    if (waiting.length === 0) return
    for (const item of waiting) {
      item.waitingNotice = true
      this.counters.awaitingNoticed++
      this.deps.warn({
        event: 'prompt_queue_awaiting_session',
        sessionId: item.sessionId,
        id: item.id,
      })
    }
    this.publish()
  }

  // Conversas dormindo com item que pode sair sozinho: quem chama (send-prompt)
  // acorda a pane, e o spawn traz o item por onSessionLive.
  wakeTargets(): string[] {
    const ccs = this.parked
      .filter((i) => i.recovery === 'awaiting-session' && !this.isStale(i))
      .flatMap((i) => [i.paneCc, i.ccSessionId])
      .filter((cc): cc is string => cc != null)
    return [...new Set(ccs)]
  }

  // O wake da conversa falhou: os itens dela ficam visíveis em vez de esperar
  // calados por um resume que pode não vir.
  surfaceTarget(ccSessionId: string): void {
    const mine = this.parked.filter(
      (i) =>
        (i.ccSessionId === ccSessionId || i.paneCc === ccSessionId) &&
        i.recovery === 'awaiting-session',
    )
    for (const item of mine) this.markNeedsConfirmation(item)
    if (mine.length > 0) this.publish()
  }

  private isStale(item: Item): boolean {
    return !!item.restored && !item.confirmed && this.now() - item.createdAt > STALE_RESTORE_MS
  }

  private discardIfObsolete(item: Item): boolean {
    if (!this.deps.isObsolete?.(item.id, item.text)) return false
    this.counters.discardedObsolete++
    this.deps.warn({
      event: 'prompt_queue_discarded_obsolete',
      id: item.id,
      total: this.counters.discardedObsolete,
    })
    this.finish(item, 'cancelled')
    return true
  }

  private markNeedsConfirmation(item: Item): void {
    item.recovery = 'needs-confirmation'
    item.expiresAt = NEVER
    if (!this.parked.includes(item)) {
      this.items = this.items.filter((i) => i !== item)
      this.parked = [...this.parked, item]
    }
    this.counters.needsConfirmation++
    this.deps.warn({
      event: 'prompt_queue_needs_confirmation',
      sessionId: item.sessionId,
      id: item.id,
    })
  }

  // Uma PTY nova (spawn/resume/wake): os itens da conversa dela que sobreviveram ao
  // boot ou à morte da PTY anterior passam a mirar esta. A conversa sai da MESMA
  // fonte do enqueue (ccSessionOf: índice vivo, senão a linha sessions), e o item
  // casa pelo cc em que entraria (ccSessionId, que acompanha /clear) ou pelo da pane
  // (paneCc, com o qual o restore retoma). Os 'maybe-undelivered' só são
  // reapontados — continuam esperando o usuário.
  onSessionLive(sessionId: string, priorNativeIds?: string[]): void {
    const live = new Set(
      [this.ccSessionOf(sessionId), this.rowCcOf(sessionId)].filter((cc) => cc != null),
    )
    const native = new Set(priorNativeIds)
    if (live.size === 0 && !native.size) return
    const mine = this.parked.filter(
      (i) =>
        native.has(i.sessionId) ||
        (i.ccSessionId != null && live.has(i.ccSessionId)) ||
        (i.paneCc != null && live.has(i.paneCc)),
    )
    if (mine.length === 0) return
    const kept = mine.filter((i) => !this.discardIfObsolete(i))
    const paneCc = this.rowCcOf(sessionId)
    for (const item of kept) {
      this.persist(item.id, 'rebind', (st) => st.rebind(item.id, sessionId))
      item.sessionId = sessionId
      item.paneCc = paneCc
      // Esperou a conversa voltar até ficar velho: pergunta antes de entregar.
      if (item.recovery === 'awaiting-session' && this.isStale(item)) {
        this.markNeedsConfirmation(item)
      }
    }
    this.attach(
      kept.filter((i) => i.recovery === 'awaiting-session'),
      sessionId,
    )
  }

  private attach(items: Item[], sessionId: string): void {
    const now = this.now()
    for (const item of items) {
      item.recovery = undefined
      item.waitingNotice = undefined
      item.sessionId = sessionId
      item.expiresAt = now + PROMPT_TTL_MS
    }
    this.parked = this.parked.filter((i) => !items.includes(i))
    // Antes dos que chegaram depois do boot: a ordem de aceite se mantém.
    this.items = [...items, ...this.items]
    this.ensurePoll()
    this.publish()
  }

  private reconcileDelivering(item: Item, row: PersistedPrompt): void {
    const since = row.deliveringAt ?? row.createdAt
    const { verdict } = this.deps.deliveryProof?.(item.ccSessionId, item.text, since) ?? NO_PROOF
    if (verdict === 'found') {
      this.counters.restoredDelivered++
      this.finish(item, 'delivered')
      return
    }
    if (verdict === 'absent') {
      this.persist(item.id, 'setState', (st) => st.setState(item.id, 'queued'))
      return
    }
    this.persist(item.id, 'setState', (st) => st.setState(item.id, 'uncertain'))
    this.markMaybeUndelivered(item)
  }

  private markMaybeUndelivered(item: Item): void {
    item.recovery = 'maybe-undelivered'
    this.counters.maybeUndelivered++
    this.deps.warn({
      event: 'prompt_queue_maybe_undelivered',
      sessionId: item.sessionId,
      id: item.id,
    })
    this.lastEvent = {
      kind: 'maybe-undelivered',
      id: item.id,
      sessionId: item.sessionId,
      text: item.text,
      at: this.now(),
    }
  }

  private find(id: string): Item | undefined {
    return this.items.find((i) => i.id === id) ?? this.parked.find((i) => i.id === id)
  }

  // Borda working → idle/waiting de uma PTY com mensagem na fila.
  onTurnEnded(sessionId: string): void {
    this.awaitingWork.delete(sessionId)
    this.confirmDeliveries(sessionId)
    if (!this.items.some((i) => i.sessionId === sessionId)) return
    const prev = this.settleTimers.get(sessionId)
    if (prev) clearTimeout(prev)
    this.settleTimers.set(
      sessionId,
      setTimeout(() => {
        this.settleTimers.delete(sessionId)
        void this.tryDeliver(sessionId)
      }, SETTLE_MS),
    )
  }

  // A PTY morreu com o Pitwall vivo (OOM, systemd-oomd, crash do claude): os itens
  // não saem do banco. Ficam esperando a conversa voltar (resume/wake) como os
  // restaurados do boot, e o aviso de AWAITING_NOTICE_MS os mostra se ela não voltar.
  // No quit limpo as linhas ficam para o próximo boot, sem desfecho nenhum.
  onSessionExit(sessionId: string): void {
    this.awaitingWork.delete(sessionId)
    if (this.shuttingDown) return
    if (this.rebinding.has(sessionId)) return
    const mine = this.items.filter(
      (i) => i.sessionId === sessionId && !this.sending.has(i) && !committed(i),
    )
    if (mine.length === 0) return
    const redirect = this.deps.redirectOnExit?.(sessionId) ?? null
    if (!redirect) {
      this.parkAwaitingSession(sessionId, mine)
      return
    }
    this.rebinding.add(sessionId)
    void redirect
      .catch((err: unknown) => {
        this.deps.warn({ event: 'prompt_queue_redirect_failed', sessionId, error: String(err) })
        return null
      })
      .then((next) => this.rebind(sessionId, next))
  }

  // Sem sessão acordada para onde mandar: os itens ficam esperando a conversa
  // voltar (resume/wake), como os restaurados do boot. O ephemeral (/exit da
  // hibernação) não tem linha no banco e não pode sair na conversa que voltar.
  private parkAwaitingSession(sessionId: string, mine: Item[]): void {
    const parking: Item[] = []
    for (const item of mine) {
      if (item.ephemeral) {
        this.finish(item, 'session-gone')
        continue
      }
      item.recovery = 'awaiting-session'
      item.expiresAt = NEVER
      item.holding = false
      item.heldReason = null
      // Mesmo tratamento do item restaurado: se a conversa voltar velha demais,
      // pergunta antes de entregar.
      item.restored = true
      this.deps.warn({
        event: 'prompt_queue_session_exit_parked',
        sessionId,
        id: item.id,
      })
      parking.push(item)
    }
    if (parking.length === 0) return
    this.items = this.items.filter((i) => !parking.includes(i))
    this.parked = [...this.parked, ...parking]
    this.ensurePoll()
    this.armAwaitingNotice()
    this.publish()
  }

  // Mesmo item (mesmo id) na sessão nova: quem acompanha pelo id (ledger do
  // handoff-wake, resposta a pedido) vê o 'delivered' de verdade quando sair.
  private rebind(from: string, to: string | null): void {
    this.rebinding.delete(from)
    const moving = this.items.filter((i) => i.sessionId === from)
    if (!to) {
      this.strand(moving)
      return
    }
    if (moving.length === 0) return
    for (const item of moving) {
      // Mesma linha no app.db: um kill depois daqui reentrega na sessão acordada.
      if (!item.ephemeral) this.persist(item.id, 'rebind', (st) => st.rebind(item.id, to))
      item.sessionId = to
      item.ccSessionId = this.ccSessionOf(to) ?? item.ccSessionId
      item.paneCc = this.rowCcOf(to) ?? item.paneCc
    }
    this.deps.warn({ event: 'prompt_queue_rebound', from, to, count: moving.length })
    this.publish()
    void this.tryDeliver(to)
  }

  // O wake depois do /exit da hibernação falhou: o texto que o usuário digitou
  // nunca é apagado. Fica no banco como 'uncertain' e visível (Reenviar/Descartar);
  // Reenviar o entrega quando a conversa voltar (onSessionLive).
  private strand(items: Item[]): void {
    for (const item of items) {
      if (item.ephemeral) {
        this.finish(item, 'session-gone')
        continue
      }
      if (item.unpersisted && this.insertRow(item)) item.unpersisted = false
      this.persist(item.id, 'setState', (st) => st.setState(item.id, 'uncertain'))
      item.expiresAt = NEVER
      item.holding = false
      item.heldReason = null
      this.items = this.items.filter((i) => i !== item)
      this.parked = [...this.parked, item]
      this.markMaybeUndelivered(item)
    }
    if (items.length > 0) this.publish()
  }

  dispose(): void {
    if (this.poll) clearInterval(this.poll)
    this.poll = null
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = null
    for (const t of this.settleTimers.values()) clearTimeout(t)
    this.settleTimers.clear()
  }

  private enqueue(
    sessionId: string,
    text: string,
    opts: Pick<SendPromptInput, 'fromSessionId' | 'by' | 'bypassAttention' | 'raw' | 'ephemeral'>,
  ): Item {
    const { fromSessionId, by, bypassAttention, raw, ephemeral } = opts
    const createdAt = this.now()
    const store = ephemeral ? undefined : this.deps.store
    const item: Item = {
      id: randomUUID(),
      sessionId,
      ccSessionId: this.ccSessionOf(sessionId),
      paneCc: this.rowCcOf(sessionId),
      text,
      createdAt,
      expiresAt: createdAt + PROMPT_TTL_MS,
      heldByMenu: 0,
      heldReason: null,
      holding: false,
      fromSessionId,
      ...(by ? { by } : {}),
      bypassAttention,
      ...(raw ? { raw } : {}),
      ...(ephemeral ? { ephemeral } : {}),
    }
    // Grava ANTES de existir na fila. Se o banco falhar, o item fica só em memória
    // e não é entregue até o insert passar (tryDeliver retenta; persistFailed conta).
    // O ephemeral (/exit da hibernação) nunca vai ao banco.
    if (store && !this.insertRow(item)) item.unpersisted = true
    this.items = [...this.items, item]
    this.ensurePoll()
    this.publish()
    return item
  }

  // O cc vivo da PTY; sem prova dele, o da linha sessions.
  private ccSessionOf(sessionId: string): string | null {
    try {
      return this.deps.liveCcOf?.(sessionId) ?? this.rowCcOf(sessionId)
    } catch {
      return this.rowCcOf(sessionId)
    }
  }

  private rowCcOf(sessionId: string): string | null {
    try {
      return this.deps.store?.ccSessionOf(sessionId) ?? null
    } catch {
      return null
    }
  }

  private insertRow(item: Item): boolean {
    return this.persist(item.id, 'insert', (st) =>
      st.insert({
        id: item.id,
        sessionId: item.sessionId,
        ccSessionId: item.ccSessionId,
        text: item.text,
        fromSessionId: item.fromSessionId ?? null,
        bypassAttention: item.bypassAttention === true,
        raw: item.raw === true,
        state: 'queued',
        createdAt: item.createdAt,
        deliveringAt: null,
      }),
    )
  }

  // Uma escrita no app.db. false = falhou (o store já contou em persistFailed):
  // quem chama não segue como se estivesse gravado. Sem store, nada a gravar.
  private persist(id: string, op: string, write: (store: PromptQueueStore) => void): boolean {
    const store = this.deps.store
    if (!store) return true
    try {
      write(store)
      return true
    } catch (err) {
      this.deps.warn({ event: 'prompt_queue_persist_failed', op, id, detail: String(err) })
      return false
    }
  }

  private removeRow(id: string): void {
    if (this.persist(id, 'remove', (st) => st.remove(id))) {
      this.pendingRemoval.delete(id)
      return
    }
    this.pendingRemoval.add(id)
    this.ensurePoll()
  }

  private retryRemovals(): void {
    for (const id of [...this.pendingRemoval]) this.removeRow(id)
  }

  private write(sessionId: string, text: string, raw: boolean, origin: Origin): void {
    this.deps.write(sessionId, text, raw)
    this.awaitingWork.set(sessionId, this.now())
    this.deps.delivered?.(sessionId, origin.fromSessionId, origin.by)
  }

  // Entrega a PRIMEIRA mensagem da sessão se a tela provar que pode. Uma por turno:
  // a entrega começa outro turno, e a próxima espera ele terminar.
  // fresh = o item que o send() em curso acabou de criar: a recusa volta a quem chamou.
  private async tryDeliver(sessionId: string, fresh?: Item): Promise<boolean> {
    if (this.delivering.has(sessionId)) return false
    const since = this.awaitingWork.get(sessionId)
    if (since != null && this.now() - since < AWAIT_WORK_MS) return false
    const head = this.items.find((i) => i.sessionId === sessionId)
    // Aceita e ainda sem prova: a seguinte espera, senão duas de texto igual teriam a
    // mesma linha do rollout como prova.
    if (!head || committed(head)) return false
    if (this.deps.isHibernating?.(sessionId)) return false
    this.delivering.add(sessionId)
    try {
      if (!this.deps.isRunning(sessionId)) {
        this.onSessionExit(sessionId)
        return false
      }
      const chat = this.deps.nativeChat?.(sessionId)
      const scan = chat ? null : await this.deps.screen(sessionId)
      // Com pergunta em aberto a resposta não muda nada: não lê o processo à toa.
      const found =
        chat || scan || head.raw || this.askingFor(sessionId, head.bypassAttention)
          ? null
          : await this.deps.cliQueue?.(sessionId)
      const cli = found && 'submit' in found ? found : null
      const held = found && 'held' in found ? found.held : null
      const asking = this.askingFor(sessionId, head.bypassAttention)
      const status = this.deps.status(sessionId)
      const verdict = cli
        ? // A CLI espera o turno e retém com aprovação aberta: o status não importa.
          asking
          ? 'attention'
          : 'deliver'
        : held && !asking
          ? held
          : chat && !head.raw
            ? chatVerdict(status, asking)
            : deliveryVerdict(status, scan, asking)
      // A mensagem pode ter sido cancelada enquanto a tela era relida.
      if (!this.items.includes(head)) return false
      if (isHold(verdict)) {
        this.hold(head, verdict)
        return false
      }
      // Só a espera pela conversa segura também as de trás: soltam juntas.
      const holding = this.items.filter((i) => i.sessionId === sessionId && i.holding)
      for (const item of holding) {
        item.holding = false
        item.heldReason = null
      }
      if (holding.length > 0) this.publish()
      if (verdict !== 'deliver') return false
      // O /exit da hibernação pode ter saído durante a releitura da tela.
      if (this.deps.isHibernating?.(sessionId)) return false
      if (this.deps.beforeWrite && !this.deps.beforeWrite(sessionId, head.text)) return false
      // Sem o registro durável não entrega: retenta o insert agora, e no próximo
      // fim de turno/poll se falhar de novo.
      if (head.unpersisted) {
        if (!this.insertRow(head)) return false
        head.unpersisted = false
      }
      // 'delivering' durável ANTES do write (raw também), e a linha só sai do banco
      // com prova no transcript (confirmDeliveries): um kill ou queda de energia antes
      // de o claude gravar a mensagem deixa o boot conferir em vez de perdê-la ou
      // reenviá-la às cegas. O ephemeral não tem linha nem espera prova.
      const deliveringAt = this.now()
      // A conversa pode ter mudado (/clear, /resume) desde o enqueue: a prova e o
      // boot conferem no transcript em que a mensagem entra agora.
      head.ccSessionId = cli?.threadId ?? this.ccSessionOf(sessionId) ?? head.ccSessionId
      if (!this.markDelivering(head, deliveringAt)) return false
      if (cli) {
        await this.submitToCli(cli, head, deliveringAt, head === fresh)
        return false
      }
      if (chat) {
        // turn/start is acknowledged directly. A lost response is ambiguous:
        // let the user decide whether to resend, never retry automatically.
        this.sending.add(head)
        try {
          await chat.send(head.text)
        } catch {
          this.items = this.items.filter((item) => item !== head)
          this.unconfirmed({ item: head, deliveringAt, foundAt: null })
          return false
        } finally {
          this.sending.delete(head)
        }
        this.deps.delivered?.(sessionId, head.fromSessionId, head.by)
        this.finish(head, 'delivered')
        return true
      }
      this.write(sessionId, head.text, head.raw === true, head)
      const keepRow = this.deps.store != null && !head.ephemeral
      if (keepRow) {
        this.confirming = [...this.confirming, { item: head, deliveringAt, foundAt: null }]
        this.ensurePoll()
      }
      this.finish(head, 'delivered', keepRow)
      return true
    } finally {
      this.delivering.delete(sessionId)
    }
  }

  private async submitToCli(
    cli: CliQueue,
    item: Item,
    deliveringAt: number,
    fresh: boolean,
  ): Promise<void> {
    this.sending.add(item)
    const result = await cli.submit(item.text).finally(() => this.sending.delete(item))
    if (result === 'rejected') {
      if (fresh) {
        item.refused = true
        this.finish(item, 'cancelled')
      } else {
        // O send() já respondeu 'queued': a recusa precisa aparecer para alguém.
        this.unconfirmed({ item, deliveringAt, foundAt: null })
      }
      return
    }
    item.cliSince = deliveringAt
    if (result === 'uncertain') {
      this.unconfirmed({ item, deliveringAt, foundAt: null })
      return
    }
    item.accepted = true
    this.confirming = [...this.confirming, { item, deliveringAt, foundAt: null }]
    this.ensurePoll()
    this.publish()
  }

  // Uma contagem por motivo contínuo: segue segurada pelo mesmo motivo = não conta de novo.
  private hold(item: Item, verdict: HoldVerdict): void {
    if (item.holding && item.heldReason === verdict) return
    item.holding = true
    item.heldReason = verdict
    if (verdict === 'menu-open') item.heldByMenu++
    this.countRefusal(item.sessionId, verdict)
    this.publish()
  }

  private countRefusal(sessionId: string, verdict: Verdict): void {
    if (verdict === 'menu-open') {
      this.counters.refusedMenuOpen++
      this.deps.warn({
        event: 'prompt_queue_menu_open',
        sessionId,
        total: this.counters.refusedMenuOpen,
      })
    }
    if (verdict === 'thread-ambiguous') {
      this.deps.warn({ event: 'prompt_queue_thread_ambiguous', sessionId })
    }
    if (verdict === 'input-dirty') {
      this.counters.refusedInputDirty++
      this.deps.warn({
        event: 'prompt_queue_input_dirty',
        sessionId,
        total: this.counters.refusedInputDirty,
      })
    }
    if (verdict === 'unparsed') {
      this.counters.refusedUnparsed++
      this.deps.warn({
        event: 'prompt_queue_unparsed',
        sessionId,
        total: this.counters.refusedUnparsed,
      })
    }
  }

  // Sem a marca não há como provar no boot o que aconteceu: não escreve agora (o
  // item segue na fila e é retentado).
  private markDelivering(item: Item, at: number): boolean {
    if (item.ephemeral) return true
    return this.persist(item.id, 'markDelivering', (st) =>
      st.markDelivering(item.id, at, item.ccSessionId),
    )
  }

  // keepRow: a entrega saiu da fila mas a linha espera a prova (confirmDeliveries).
  private finish(item: Item, kind: PromptQueueEventKind, keepRow = false): void {
    item.outcome = kind
    this.items = this.items.filter((i) => i !== item)
    this.parked = this.parked.filter((i) => i !== item)
    if (!this.shuttingDown && !keepRow && !item.unpersisted && !item.ephemeral) {
      this.removeRow(item.id)
    }
    if (kind === 'delivered') this.counters.delivered++
    if (kind === 'expired') this.counters.expired++
    if (kind === 'session-gone') this.counters.sessionGone++
    if (kind === 'expired' || kind === 'session-gone') {
      this.deps.warn({ event: `prompt_queue_${kind}`, sessionId: item.sessionId })
    }
    this.lastEvent = {
      kind,
      id: item.id,
      sessionId: item.sessionId,
      text: item.text,
      at: this.now(),
    }
    this.disposeIfIdle()
    this.publish()
  }

  private disposeIfIdle(): void {
    const open = this.items.length + this.parked.length + this.confirming.length
    if (open + this.pendingRemoval.size === 0) this.dispose()
  }

  // Confere no transcript as entregas escritas no PTY (fim de turno e poll). A
  // linha do banco só sai com prova; sem prova até CONFIRM_GIVEUP_MS, o item volta
  // visível como 'talvez não entregue'.
  private confirmDeliveries(sessionId?: string): void {
    const now = this.now()
    const mine = this.confirming.filter((c) => !sessionId || c.item.sessionId === sessionId)
    for (const c of mine) {
      const { item } = c
      // Sem conversa nativa (Codex) não há transcript: sai depois do writeback.
      if (!item.ccSessionId) {
        if (now - c.deliveringAt >= WRITEBACK_MS) this.settleConfirmed(c)
        continue
      }
      const proof =
        this.deps.deliveryProof?.(item.ccSessionId, item.text, c.deliveringAt) ?? NO_PROOF
      if (proof.verdict === 'found') {
        c.foundAt ??= now
        if (committed(item)) this.proven(item)
        if (proof.answered || now - c.foundAt >= WRITEBACK_MS) this.settleConfirmed(c)
        continue
      }
      // O Codex só solta a mensagem no fim do turno, que pode durar bem mais que o
      // prazo de quem escreveu direto no PTY.
      const giveUp = committed(item) ? PROMPT_TTL_MS : CONFIRM_GIVEUP_MS
      if (now - c.deliveringAt >= giveUp) this.unconfirmed(c)
    }
    for (const item of this.parked) {
      if (item.recovery !== 'maybe-undelivered' || item.cliSince == null) continue
      if (sessionId && item.sessionId !== sessionId) continue
      const { verdict } =
        this.deps.deliveryProof?.(item.ccSessionId, item.text, item.cliSince) ?? NO_PROOF
      if (verdict === 'found') this.proven(item)
    }
  }

  // O rollout registrou a mensagem que a fila da CLI tinha aceitado. A linha do banco
  // de um item ainda em `confirming` sai depois, pelo settleConfirmed.
  private proven(item: Item): void {
    item.accepted = undefined
    this.deps.delivered?.(item.sessionId, item.fromSessionId, item.by)
    this.finish(
      item,
      'delivered',
      this.confirming.some((c) => c.item === item),
    )
  }

  private settleConfirmed(c: Confirming): void {
    this.confirming = this.confirming.filter((x) => x !== c)
    // Falhou: fica 'delivering' até o retry (o boot confere no transcript, sem duplicata).
    this.removeRow(c.item.id)
    this.disposeIfIdle()
  }

  private unconfirmed(c: Confirming): void {
    this.confirming = this.confirming.filter((x) => x !== c)
    const { item } = c
    this.persist(item.id, 'setState', (st) => st.setState(item.id, 'uncertain'))
    item.outcome = undefined
    item.accepted = undefined
    item.expiresAt = NEVER
    this.items = this.items.filter((i) => i !== item)
    this.parked = [...this.parked, item]
    this.markMaybeUndelivered(item)
    this.publish()
  }

  // O wake da sessão dormindo é de quem chama (send-prompt); o contador fica aqui,
  // junto dos outros que o snapshot já leva ao renderer.
  recordWakeFailed(sessionId: string, detail: string): void {
    this.counters.wakeFailed++
    this.deps.warn({
      event: 'prompt_queue_wake_failed',
      sessionId,
      detail,
      total: this.counters.wakeFailed,
    })
    this.publish()
  }

  private publish(): void {
    this.deps.emit(this.snapshot())
  }

  private ensurePoll(): void {
    if (this.poll) return
    this.poll = setInterval(() => void this.tick(), POLL_MS)
    this.poll.unref?.()
  }

  private async tick(): Promise<void> {
    this.retryRemovals()
    this.confirmDeliveries()
    const now = this.now()
    // Parados (restaurados, talvez-não-entregues) não expiram. Restaurado que não
    // sai em PROMPT_TTL_MS com a conversa viva volta a pedir confirmação.
    const expired = this.items.filter(
      (i) => i.expiresAt <= now && !this.sending.has(i) && !committed(i),
    )
    for (const item of expired) {
      if (item.restored) {
        this.markNeedsConfirmation(item)
        this.publish()
      } else {
        this.finish(item, 'expired')
      }
    }
    const sessions = [...new Set(this.items.map((i) => i.sessionId))]
    for (const sessionId of sessions) {
      if (this.deps.status(sessionId) === 'working') {
        this.awaitingWork.delete(sessionId)
        continue
      }
      await this.tryDeliver(sessionId)
    }
  }
}

function publicItem({
  holding: _h,
  outcome: _o,
  fromSessionId: _f,
  by: _by,
  bypassAttention: _b,
  ccSessionId: _c,
  raw: _r,
  ephemeral: _e,
  paneCc: _pc,
  restored: _rs,
  confirmed: _k,
  unpersisted: _p,
  refused: _rf,
  cliSince: _cs,
  ...q
}: Item): QueuedPrompt {
  return q
}

function fromRow(row: PersistedPrompt, ccSessionId: string | null, paneCc: string | null): Item {
  return {
    id: row.id,
    sessionId: row.sessionId,
    ccSessionId,
    paneCc,
    text: row.text,
    createdAt: row.createdAt,
    expiresAt: NEVER,
    heldByMenu: 0,
    heldReason: null,
    recovery: row.state === 'uncertain' ? 'maybe-undelivered' : 'awaiting-session',
    holding: false,
    fromSessionId: row.fromSessionId ?? undefined,
    bypassAttention: row.bypassAttention || undefined,
    ...(row.raw ? { raw: true } : {}),
    // Só o Codex no Terminal tem conversa no item e não na linha sessions.
    ...(!paneCc && row.ccSessionId && row.deliveringAt ? { cliSince: row.deliveringAt } : {}),
    restored: true,
  }
}
