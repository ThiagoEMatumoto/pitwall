import type {
  ChatMessage,
  ChatTranscriptUpdate,
  SessionActivity,
} from '../../../../shared/types/ipc'
import type { TuiMenu } from '../../../../shared/tui/tui-menu-parser'

export type TranscriptMerge =
  | { kind: 'applied'; messages: ChatMessage[] }
  // rev já aplicado: chegou atrasado ou repetido.
  | { kind: 'stale' }
  // Um delta se perdeu no caminho: só o transcript inteiro (chat:get-transcript) repõe.
  | { kind: 'gap' }

// PURA: aplica um chat:transcript-update à lista que o renderer tem no rev `rev` (-1 =
// nada aplicado ainda). Abaixo de `base` ficam os MESMOS objetos de antes: é o que mantém
// válidos os memos das linhas do chat enquanto o streaming só acrescenta no fim.
export function applyTranscriptUpdate(
  prev: readonly ChatMessage[],
  rev: number,
  update: Pick<ChatTranscriptUpdate, 'base' | 'rev' | 'messages'>,
): TranscriptMerge {
  if (update.rev <= rev) return { kind: 'stale' }
  if (update.base === 0) return { kind: 'applied', messages: update.messages }
  if (update.rev !== rev + 1 || update.base > prev.length) return { kind: 'gap' }
  return { kind: 'applied', messages: prev.slice(0, update.base).concat(update.messages) }
}

// Eco otimista de uma mensagem do usuário enviada pelo composer em modo chat. O
// transcript de disco tem atraso (o claude grava o turno do usuário no JSONL
// alguns instantes depois do submit), então mostramos a bolha na hora e a
// "reconciliamos" quando o disco alcança.
export interface Echo {
  text: string
  // Contagem de mensagens do usuário NO DISCO a partir da qual este eco é
  // considerado já gravado (e some). Contamos em vez de casar texto: assim
  // histórico com texto idêntico não resolve o eco por engano, e envios rápidos
  // em sequência não resolvem uns aos outros.
  resolveAt: number
  // Slash command confirmado pelo diálogo da CLI (settleDialogEchoes): não aparece e não
  // segura posição na contagem. Fica guardado porque alguns ainda gravam uma linha ao
  // fechar (o /model no Esc), e essa linha é dele, não do eco seguinte.
  settled?: boolean
}

// Estado de tela do Chat View. Distingue "aguardando o JSONL nascer" (sessão
// recém-spawnada, transitório — o watcher recupera quando o arquivo aparece) do
// "vazio real" (arquivo existe, 0 mensagens renderizáveis).
export type ChatViewState = 'loading' | 'waiting' | 'empty' | 'ready'

// PURA: a decisão de estado fica testável sem React. messageCount inclui ecos
// otimistas — qualquer coisa a renderar ganha de loading/waiting/empty.
export function resolveChatViewState(input: {
  loading: boolean
  transcriptExists: boolean
  messageCount: number
}): ChatViewState {
  if (input.messageCount > 0) return 'ready'
  if (input.loading) return 'loading'
  if (!input.transcriptExists) return 'waiting'
  return 'empty'
}

// Conta o que o HUMANO enviou pelo composer: bolhas de user e slash commands
// (que o parser classifica como 'command', não 'user'). Sem contar 'command', o
// eco otimista de um "/goal …" digitado nunca reconciliaria com o disco.
export function countUserMessages(messages: ChatMessage[]): number {
  let n = 0
  for (const m of messages) if (m.kind === 'user' || m.kind === 'command') n++
  return n
}

// Resolução dos momentos interativos: liga cada ask_user_question/exit_plan_mode
// (por id) à sua resposta/decisão posterior (por forId). A UI usa isso pra mostrar
// a opção escolhida / o estado de aprovação no MESMO card e pra não renderizar a
// mensagem de resposta solta.
export interface InteractiveResolution {
  answers: Map<string, Record<string, string>> // id da pergunta → mapa pergunta→opção
  plans: Map<string, boolean> // id do plano → aprovado
  approvedPlans: Map<string, string> // id do plano → plano aprovado (toolUseResult.plan)
  subagents: Map<string, boolean> // id do subagente → terminou com erro
}

export function resolveInteractive(messages: ChatMessage[]): InteractiveResolution {
  const answers = new Map<string, Record<string, string>>()
  const plans = new Map<string, boolean>()
  const approvedPlans = new Map<string, string>()
  const subagents = new Map<string, boolean>()
  for (const m of messages) {
    if (m.kind === 'ask_user_question_answered') answers.set(m.forId, m.answers)
    else if (m.kind === 'plan_decision') {
      plans.set(m.forId, m.approved)
      if (m.plan) approvedPlans.set(m.forId, m.plan)
    } else if (m.kind === 'subagent_result') subagents.set(m.forId, m.isError)
  }
  return { answers, plans, approvedPlans, subagents }
}

// Plano de um card JÁ decidido: o aprovado (toolUseResult.plan), senão o último
// conteúdo do plan file mostrado no diálogo (rejeição não grava o plano). null =
// resta o input.plan, que pode ser o plano anterior.
export function decidedPlanText(
  id: string,
  interactive: InteractiveResolution,
  shown: ReadonlyMap<string, string>,
): string | null {
  if (!interactive.plans.has(id)) return null
  return interactive.approvedPlans.get(id) ?? shown.get(id) ?? null
}

// Momento interativo aguardando o usuário: kind + id do tool_use. O id permite à
// UI saber QUAL card pode responder por clique (guard: só o card pendente).
export interface PendingInteractive {
  kind: 'question' | 'plan'
  id: string
}

// Preenchido quando o ÚLTIMO momento interativo do transcript ainda não tem
// resposta/decisão (claude aguardando o usuário); null caso contrário. Espelha
// o critério "tool_use de AskUserQuestion/ExitPlanMode sem tool_result depois".
export function pendingInteractive(messages: ChatMessage[]): PendingInteractive | null {
  const { answers, plans } = resolveInteractive(messages)
  let pending: PendingInteractive | null = null
  for (const m of messages) {
    if (m.kind === 'ask_user_question')
      pending = answers.has(m.id) ? null : { kind: 'question', id: m.id }
    else if (m.kind === 'exit_plan_mode')
      pending = plans.has(m.id) ? null : { kind: 'plan', id: m.id }
  }
  return pending
}

// O 2.1.317 às vezes grava o tool_use do ExitPlanMode com o diálogo ainda aberto
// (~4 em 13 na sonda probe-chat-plan-2317): o pendente do transcript e o menu vivo
// são o mesmo momento. O menu vivo é o que responde, então ele vira o card único e
// o card do transcript sai. A revisão final é o fim do mesmo AskUserQuestion.
export function liveMenuCoversPending(
  pending: PendingInteractive | null,
  menuKind: TuiMenu['kind'] | null | undefined,
): boolean {
  if (!pending || !menuKind) return false
  if (pending.kind === 'plan') return menuKind === 'plan'
  return menuKind === 'question' || menuKind === 'question_review'
}

// Decisão pura: mostrar o banner genérico de "aguardando no terminal"? Verdadeiro
// quando a sessão está 'waiting' MAS não há um momento interativo conhecido
// (pergunta/plano) já renderizado como card. Ou seja: é uma espera que o chat NÃO
// consegue representar a partir do transcript — provável prompt de permissão y/n
// ou menu TTY que só existe no PTY. O banner do R5 (pendingInteractive) tem
// precedência; este é o fallback que direciona o usuário ao terminal.
export function showTerminalWaitBanner(input: {
  status: SessionActivity['status'] | undefined
  pending: PendingInteractive | null
  // Quem hospeda o chat já mostra um painel que responde o menu (quick look da
  // filha): mandar abrir o terminal contradiria os botões ao lado.
  answeredElsewhere?: boolean
}): boolean {
  return input.status === 'waiting' && input.pending === null && !input.answeredElsewhere
}

// resolveAt de um eco novo: resolve quando a contagem de usuário no disco chega a
// (contagem atual + ecos já pendentes + 1). O +pendingCount evita que o disco de
// um envio resolva o eco de outro envio ainda não gravado.
export function nextResolveAt(diskUserCount: number, pendingCount: number): number {
  return diskUserCount + pendingCount + 1
}

// Ecos ainda não resolvidos dada a contagem de usuário atual no disco. O liquidado não
// depende da contagem: só sai quando a linha dele chega (absorbDialogLines).
export function pendingEchoes(echoes: Echo[], diskUserCount: number): Echo[] {
  return echoes.filter((e) => e.settled || diskUserCount < e.resolveAt)
}

// Ecos que viram bolha "enviando…" e ocupam posição na contagem.
export function visibleEchoes(echoes: Echo[]): Echo[] {
  return echoes.filter((e) => !e.settled)
}

// Eco de slash command com o diálogo da CLI na tela: o diálogo é a confirmação de que a
// CLI recebeu o comando, e o disco pode nunca ter uma linha dele (no 2.1.318 /hooks e
// /permissions não gravam nada; o /model só grava ao fechar). Vira liquidado e os ecos de
// depois descem uma posição, para não esperarem por uma linha que não vem.
export function settleDialogEchoes(echoes: Echo[]): Echo[] {
  if (!echoes.some((e) => !e.settled && isSlashCommand(e.text))) return echoes
  let dropped = 0
  return echoes.map((e) => {
    if (e.settled) return e
    if (isSlashCommand(e.text)) {
      dropped++
      return { ...e, settled: true }
    }
    return dropped ? { ...e, resolveAt: e.resolveAt - dropped } : e
  })
}

// Linhas novas do disco (user/command, em ordem): a de um comando liquidado é dele. Ele
// sai e os ecos de depois sobem a posição de volta, senão essa linha resolveria um eco
// que não chegou (teclas digitadas com o picker aberto vão para o picker).
export function absorbDialogLines(echoes: Echo[], fresh: ChatMessage[]): Echo[] {
  let out = echoes
  for (const line of fresh) {
    if (line.kind !== 'command') continue
    const at = out.findIndex((e) => e.settled && slashName(e.text) === line.name)
    if (at < 0) continue
    out = out.flatMap((e, i) =>
      i === at ? [] : i > at && !e.settled ? [{ ...e, resolveAt: e.resolveAt + 1 }] : [e],
    )
  }
  return out
}

// Linhas do disco que contam para os ecos (as mesmas de countUserMessages), em ordem.
export function userLines(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((m) => m.kind === 'user' || m.kind === 'command')
}

function sameLine(a: ChatMessage, b: ChatMessage): boolean {
  if (a.kind === 'user' && b.kind === 'user') return a.text === b.text
  if (a.kind === 'command' && b.kind === 'command') return a.name === b.name && a.args === b.args
  return false
}

// Reconcilia os ecos com uma nova leitura do disco. Depois de um "Restore conversation" o
// parser tira do chat o ramo desfeito na mesma leitura em que o prompt novo chega
// (rewoundUuids), e a contagem pode cair ou ficar igual: as linhas que saíram deixam de
// contar, então os alvos dos ecos descem junto. O que mudou desde o fim do prefixo comum é
// linha nova. Contagem menor só acontece com um prompt novo chegando, então ao menos a
// última linha é nova mesmo que repita o texto do prompt que ela substituiu.
export function reconcileEchoes(echoes: Echo[], prev: ChatMessage[], next: ChatMessage[]): Echo[] {
  if (echoes.length === 0) return echoes
  const max = Math.min(prev.length, next.length)
  let kept = 0
  while (kept < max && sameLine(prev[kept], next[kept])) kept++
  if (next.length < prev.length) kept = Math.min(kept, Math.max(0, next.length - 1))
  const removed = prev.length - kept
  const shifted = removed ? echoes.map((e) => ({ ...e, resolveAt: e.resolveAt - removed })) : echoes
  const absorbed = absorbDialogLines(shifted, next.slice(kept))
  const out = pendingEchoes(absorbed, next.length)
  return absorbed === echoes && out.length === echoes.length ? echoes : out
}

function slashName(text: string): string {
  return text.trimStart().slice(1).split(/\s/, 1)[0]
}

function isSlashCommand(text: string): boolean {
  return /^\/[^\s/]/.test(text.trimStart())
}

// Stick-to-bottom: só consideramos "no fim" (e portanto auto-scrollamos no
// próximo conteúdo) se a distância até o fundo está dentro de uma folga pequena.
// Folga absorve subpixels e o crescimento de uma linha em digitação.
export function isAtBottom(
  m: { scrollTop: number; scrollHeight: number; clientHeight: number },
  threshold = 24,
): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight <= threshold
}

// Linhas do chat montadas de cada vez: o custo de abrir e de re-renderizar segue a
// janela, não o histórico. As anteriores entram de janela em janela ao rolar pra cima.
export const CHAT_WINDOW_ROWS = 150

// Ao abrir o chat, o primeiro commit monta só as últimas linhas: montar a janela inteira
// de uma vez era uma long task no toggle Terminal→Chat. O resto da janela entra por cima,
// uma fatia por transição.
export const CHAT_FIRST_PAINT_ROWS = 30
export const CHAT_GROW_ROWS = 30

// Primeira linha montada. `current` null = janela ainda sem posição (abertura, troca de
// sessão). Colado no fim, só apara depois de duas janelas montadas: aparar a cada
// mensagem desmontaria uma linha do topo por linha que chega. Quem subiu pra reler não
// perde linha nenhuma.
export function nextWindowStart(current: number | null, total: number, atBottom: boolean): number {
  const tail = Math.max(0, total - CHAT_WINDOW_ROWS)
  if (current == null) return tail
  if (atBottom && total - current > 2 * CHAT_WINDOW_ROWS) return tail
  return Math.min(current, tail)
}

export function earlierWindowStart(current: number): number {
  return Math.max(0, current - CHAT_WINDOW_ROWS)
}
