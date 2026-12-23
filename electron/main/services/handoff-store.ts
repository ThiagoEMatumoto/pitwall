import { randomUUID } from 'node:crypto'
import { getDb, handoffsInterruptedAtOpen } from './db'
import { findTranscriptPath } from './transcript-path'
import { WANT_TTL_MS, transcriptIndex } from './transcript-index'
import { resolveHandoffWorkDir } from './work-dir'
import { CHILD_CONVERSATION_MATCH, childConversationParams } from './handoff/child-conversation'
import { ENDED_BY_USER_ERROR } from './handoff/ended-by-user'
import { isLedByMother } from '../../../shared/handoff-lead'
import * as requests from './handoff-requests'
import type { CreateRequestInput, HandoffRequest } from '../../../shared/types/handoff-request'
import type {
  CreateHandoffInput,
  Handoff,
  HandoffMode,
  HandoffOutcome,
  HandoffStatus,
} from '../../../shared/types/ipc'
import type { HandoffEvent } from '../../../shared/types/session-graph'
import type { HandoffChildKind } from '../../../shared/hibernate'

interface HandoffRow {
  id: string
  mother_session_id: string | null
  target_repo_id: string
  child_session_id: string | null
  feature_id: string | null
  task: string
  context_json: string | null
  composed_prompt: string
  status: string
  mode: string
  current_step: string | null
  step_updated_at: number | null
  pending_question: string | null
  question_asked_at: number | null
  summary: string | null
  error: string | null
  created_at: number
  updated_at: number
  // Instrumentação (migration 026). consumed_at: quando a mãe consumiu o
  // resultado; from_repo_id: repo de origem; outcome: feedback humano.
  consumed_at: number | null
  from_repo_id: string | null
  outcome: string | null
  // Dispensa manual no Crew Dock (migration 036). Vem no h.* do SELECT_HANDOFF.
  dismissed_at: number | null
  // Antecessora no bastão (migration 037): quem a filha atual substituiu.
  predecessor_session_id: string | null
  // Diretório de trabalho da filha (migration 057): chave da posse.
  work_dir: string | null
  // Encerrada pelo usuário (migration 070).
  ended_by_user_at: number | null
  // Resolvido via LEFT JOIN repos (null se o repo-alvo foi removido).
  target_repo_label: string | null
  // sessions.hibernated_at da linha da filha (null sem filha ou acordada).
  child_hibernated_at: number | null
  // sessions.cc_session_id da linha da filha: a conversa cujo transcript decide
  // o `resumable`.
  child_cc_session_id: string | null
  child_codex_thread_id: string | null
}

// SELECT base com o label do repo-alvo resolvido. LEFT JOIN: handoff sobrevive à
// remoção do repo (label vira null), mas continua listável.
// child_hibernated_at lê a linha apontada pelo vínculo, por chave primária: é a
// que o hibernador marca (a PTY viva), e o resume re-aponta o vínculo para a
// linha nova (adoptResumedConversation) depois de limpar a marca da conversa.
// child_cc_session_id vem na mesma leitura: antes era uma query por linha
// interrompida dentro do toEntity. child_codex_thread_id é o par dele na filha Codex.
const CODEX_THREAD_ID = `CASE WHEN cs.provider = 'codex' AND json_valid(cs.launch_json)
    THEN json_extract(cs.launch_json, '$.codexThreadId') END`
const HANDOFF_EXTRAS = `r.label AS target_repo_label,
    (SELECT hs.hibernated_at FROM sessions hs WHERE hs.id = h.child_session_id) AS child_hibernated_at,
    (SELECT cs.cc_session_id FROM sessions cs WHERE cs.id = h.child_session_id) AS child_cc_session_id,
    (SELECT ${CODEX_THREAD_ID} FROM sessions cs WHERE cs.id = h.child_session_id) AS child_codex_thread_id`
const HANDOFF_FROM = 'FROM handoffs h LEFT JOIN repos r ON r.id = h.target_repo_id'
const SELECT_HANDOFF = `SELECT h.*, ${HANDOFF_EXTRAS}
  ${HANDOFF_FROM}`

// handoffs:list da UI sem os dois campos pesados: context_json não vai (nenhuma
// tela o lê) e composed_prompt só vai no pending, o único estado em que a UI o lê
// (diálogo de aprovação e auto-approve). Num banco real de 377 handoffs a lista
// tinha 4,5 M caracteres, 2,4 M só de composed_prompt, e cada recarga os
// serializava inteiros pelo IPC. As colunas vêm do PRAGMA para que uma coluna
// nova de migration entre aqui sem ninguém lembrar; o schema não muda com o app
// aberto, então a lista é montada uma vez.
let slimSelectHandoff: string | null = null

function selectHandoffSlim(): string {
  if (slimSelectHandoff) return slimSelectHandoff
  const columns = getDb().prepare('PRAGMA table_info(handoffs)').all() as Array<{ name: string }>
  const projected = columns.map(({ name }) => {
    if (name === 'context_json') return 'NULL AS context_json'
    if (name === 'composed_prompt')
      return "CASE WHEN h.status = 'pending' THEN h.composed_prompt ELSE '' END AS composed_prompt"
    return `h.${name}`
  })
  slimSelectHandoff = `SELECT ${projected.join(', ')}, ${HANDOFF_EXTRAS}
  ${HANDOFF_FROM}`
  return slimSelectHandoff
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Duas perguntas sobre o transcript da filha, com custos e garantias diferentes:
//
// - 'exact', o padrão: gates de AÇÃO (get, boot-resume, bastão, ferramentas MCP).
//   Bate no disco agora (findTranscriptPath), e um arquivo que acabou de nascer já
//   vale.
// - 'display': o que a UI MOSTRA (handoffs:list, fila de atenção, grafo). Consulta
//   o transcriptIndex (locate): um Map.get e um existsSync. É EVENTUAL: um transcript que
//   nasce depois da última varredura do índice só aparece como "Retomar" na
//   varredura seguinte (no máximo REFRESH_MIN_INTERVAL_MS, 30 s). Um miss responde
//   false; se a interrupção é recente (até WANT_TTL_MS), pede o arquivo ao índice
//   (want), cuja varredura é assíncrona e única em voo, e watchResumableGrowth emite
//   o handoff já retomável para a UI recarregar. Interrompida antiga sem transcript
//   não pede nem agenda varredura no miss: o arquivo não vai nascer, e cada rebuild
//   do grafo manteria uma varredura a cada 30 s enquanto o app estivesse aberto. Se
//   o arquivo existe, a varredura do boot (ipc/handoffs.ts) ou a do grafo o acha.
//   Por quê: essas listas rodam a cada handoff:updated e a cada rebuild do grafo,
//   e no exato pagavam, por filha interrompida sem transcript, uma varredura
//   SÍNCRONA de ~/.claude/projects (readdir + um existsSync por subdir, ~224 num
//   disco real) na thread principal. Só o handoffs:list do boot passava de 16 ms.
type TranscriptCheck = 'exact' | 'display'

// Memo do caminho EXATO por cc_session_id, com VALIDADE. findTranscriptPath varre
// ~/.claude/projects/*/ com existsSync — I/O SÍNCRONO —, e toEntity roda por
// LINHA no list(): sem memo, uma rajada de leituras pagaria uma varredura por
// filha interrompida a cada chamada.
//
// Só memoizamos o `true`: a ausência é sempre rebuscada, senão uma filha que
// ainda não escreveu o .jsonl ficaria marcada como não-retomável pra sempre.
//
// O `true`, porém, também apodrece: o Pitwall fica dias aberto e o transcript é
// um arquivo de TERCEIRO (o Claude Code escreve em ~/.claude/projects, e limpeza
// manual ou do próprio CLI apaga). Memo eterno = card anunciando "Retomar" pra
// uma conversa que já não existe, até reiniciar o app. Por isso o carimbo expira:
// dentro da janela o dock recarrega de graça; fora dela, uma varredura reconfere.
const TRANSCRIPT_MEMO_TTL_MS = 30_000
const transcriptSeen = new Map<string, number>()

function hasTranscript(ccSessionId: string): boolean {
  const now = Date.now()
  const seenAt = transcriptSeen.get(ccSessionId)
  if (seenAt !== undefined && now - seenAt < TRANSCRIPT_MEMO_TTL_MS) return true
  if (findTranscriptPath(ccSessionId) === null) {
    // Sumiu do disco: esquece o carimbo velho, senão ele voltaria a valer na
    // próxima chamada dentro da janela.
    transcriptSeen.delete(ccSessionId)
    return false
  }
  transcriptSeen.set(ccSessionId, now)
  return true
}

// cc_session_ids que a exibição pediu ao índice e não achou: quando a varredura
// os encontra, watchResumableGrowth sabe quais handoffs reemitir.
const displayMisses = new Set<string>()

function hasTranscriptForDisplay(ccSessionId: string, wantIfMissing: boolean): boolean {
  if (transcriptIndex.locate(ccSessionId, wantIfMissing) !== null) return true
  displayMisses.add(ccSessionId)
  if (wantIfMissing) transcriptIndex.want(ccSessionId)
  return false
}

function childTranscriptExists(
  ccSessionId: string | null,
  check: TranscriptCheck,
  wantIfMissing = false,
): boolean {
  if (!ccSessionId || !UUID_RE.test(ccSessionId)) return false
  return check === 'display'
    ? hasTranscriptForDisplay(ccSessionId, wantIfMissing)
    : hasTranscript(ccSessionId)
}

// Retomável = interrompido, com filha atrelada e transcript dela ainda no disco
// (é de onde o `claude --resume` reconstrói o histórico). Na filha Codex basta o id
// da conversa gravado: quem a guarda é o app-server. Mesmo gate do
// handoffs:is-resumable, só que servido junto da lista — o Crew Dock precisa
// disto pra decidir quem CONTINUA visível, e um IPC por card não escala.
//
// Custo: o transcript só é consultado por linha 'interrupted' COM
// child_session_id. Todo o resto (a esmagadora maioria: running, done, pending)
// sai false antes.
function isResumable(row: HandoffRow, check: TranscriptCheck): boolean {
  if (row.status !== 'interrupted' || !row.child_session_id) return false
  if (row.child_codex_thread_id) return true
  const recent = Date.now() - row.updated_at < WANT_TTL_MS
  return childTranscriptExists(row.child_cc_session_id, check, recent)
}

// O mesmo gate, exposto pro grafo (que lê handoffs por SQL próprio): o badge da
// mãe e o bastão precisam concordar sobre quem é filha retomável. O grafo é
// exibição e passa 'display'.
export function isResumableChild(
  status: string,
  childSessionId: string | null,
  check: TranscriptCheck,
): boolean {
  if (status !== 'interrupted' || !childSessionId) return false
  const child = getDb()
    .prepare(
      `SELECT cs.cc_session_id, ${CODEX_THREAD_ID} AS codex_thread_id FROM sessions cs WHERE cs.id = ?`,
    )
    .get(childSessionId) as
    { cc_session_id: string | null; codex_thread_id: string | null } | undefined
  if (child?.codex_thread_id) return true
  return childTranscriptExists(child?.cc_session_id ?? null, check)
}

// Os gates de ação leem a entidade exata; a UI, a de exibição. Duas funções, e não
// um parâmetro, porque toEntity vai direto para rows.map.
function toEntity(row: HandoffRow): Handoff {
  return buildEntity(row, 'exact')
}

function toDisplayEntity(row: HandoffRow): Handoff {
  return buildEntity(row, 'display')
}

function buildEntity(row: HandoffRow, check: TranscriptCheck): Handoff {
  return {
    id: row.id,
    motherSessionId: row.mother_session_id,
    targetRepoId: row.target_repo_id,
    targetRepoLabel: row.target_repo_label,
    childSessionId: row.child_session_id,
    featureId: row.feature_id,
    task: row.task,
    contextJson: row.context_json,
    composedPrompt: row.composed_prompt,
    status: row.status as HandoffStatus,
    mode: row.mode as HandoffMode,
    currentStep: row.current_step,
    stepUpdatedAt: row.step_updated_at,
    pendingQuestion: row.pending_question,
    questionAskedAt: row.question_asked_at,
    summary: row.summary,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    consumedAt: row.consumed_at,
    fromRepoId: row.from_repo_id,
    outcome: (row.outcome as HandoffOutcome | null) ?? null,
    dismissedAt: row.dismissed_at,
    predecessorSessionId: row.predecessor_session_id,
    endedByUserAt: row.ended_by_user_at,
    childAsleep: row.status === 'done' && row.child_hibernated_at != null,
    resumable: isResumable(row, check),
  }
}

function getRow(id: string): HandoffRow | undefined {
  return getDb().prepare(`${SELECT_HANDOFF} WHERE h.id = ?`).get(id) as HandoffRow | undefined
}

// Carrega a entidade fresca pós-mutação; lança se sumiu (id inválido).
function fresh(id: string): Handoff {
  const row = getRow(id)
  if (!row) throw new Error(`handoff not found: ${id}`)
  return toEntity(row)
}

// Status corrente sem o JOIN do label — barato pra capturar o from_status ANTES
// de uma mutação. NULL se o handoff não existe (não loga nada nesse caso).
function currentStatus(id: string): string | null {
  const row = getDb().prepare('SELECT status FROM handoffs WHERE id = ?').get(id) as
    | { status: string }
    | undefined
  return row?.status ?? null
}

// Trilha imutável: grava uma linha em handoff_events por transição/evento. É o
// ponto CENTRAL da instrumentação — todos os mutadores de status chamam aqui em
// vez de cada handler logar por conta própria. from_status é o estado ANTES da
// mutação (capturado pelo chamador); to_status é o estado resultante.
function logEvent(
  handoffId: string,
  event: string,
  toStatus: string,
  fromStatus: string | null,
  detail?: string | null,
): void {
  getDb()
    .prepare(
      `INSERT INTO handoff_events (id, handoff_id, from_status, to_status, event, detail, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), handoffId, fromStatus, toStatus, event, detail ?? null, Date.now())
}

// Predicado de "ativo": status vivo e não dispensado. Informativo por repo
// (findActiveByTarget); a POSSE usa o recorte de quem escreve, abaixo.
const ACTIVE_TARGET_PREDICATE =
  "h.dismissed_at IS NULL AND h.status IN ('pending','approved','running','needs_input')"

// Posse por diretório de trabalho: só filhas que ESCREVEM disputam o checkout —
// mode 'plan' é read-only (permissionModeForHandoffMode → --permission-mode plan)
// e pode ler o mesmo diretório da implementer. É o MESMO predicado do índice
// UNIQUE parcial da migration 057 (idx_handoffs_active_work_dir) — mudar um sem o
// outro faz o banco recusar o que o store acha permitido, ou o contrário.
const ACTIVE_WRITER_PREDICATE = `${ACTIVE_TARGET_PREDICATE} AND h.mode <> 'plan'`

function isWriterMode(mode: string | null | undefined): boolean {
  return (mode ?? 'interactive') !== 'plan'
}

// Recusa tipada da posse: já existe uma filha que escreve no mesmo diretório. Leva
// o existente pra quem chama montar a mensagem (de quem é, alias, status) sem
// consultar de novo fora da transação.
export class HandoffDuplicateError extends Error {
  readonly code = 'HANDOFF_DUPLICATE' as const
  constructor(readonly existing: Handoff) {
    super(
      `O diretório de trabalho em ${existing.targetRepoLabel ?? existing.targetRepoId} já tem uma filha que escreve (${existing.id}, status: ${existing.status}).`,
    )
    this.name = 'HandoffDuplicateError'
  }
}

export function isHandoffDuplicateError(err: unknown): err is HandoffDuplicateError {
  return err instanceof HandoffDuplicateError
}

// Violação do índice idx_handoffs_active_work_dir: o backstop do banco para os
// caminhos que tornam um handoff ativo de novo (markRunning de um interrupted,
// undismiss) sem passar pelo create.
function isActiveWorkDirViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: unknown }).code
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message.includes('handoffs.work_dir')
}

function rethrowAsDuplicate(err: unknown, selfId: string): never {
  const workDir = getRow(selfId)?.work_dir
  if (isActiveWorkDirViolation(err) && workDir) {
    const other = findActiveWriterByWorkDir(workDir)
    if (other && other.id !== selfId) throw new HandoffDuplicateError(other)
  }
  throw err
}

export interface CreateHandoffOptions {
  // force: a filha que escreve no mesmo diretório é SUBSTITUÍDA (vira
  // 'interrupted') e a nova nasce no lugar. Exige motivo, gravado em
  // handoff_events nas duas pontas. Não mata a PTY da filha substituída — quem
  // força assume esse risco.
  force?: { reason: string }
}

// Posse do diretório de trabalho: checagem e INSERT na MESMA transação, então
// dois creates que escrevem no mesmo checkout nunca passam ambos (o índice UNIQUE
// parcial da 057 é a garantia de banco por baixo). Filha em 'plan' não disputa a
// posse. Todos os caminhos que criam handoff passam aqui: MCP (session_handoff),
// prepareHandoff (create-manual) e adoção.
export function create(input: CreateHandoffInput, opts: CreateHandoffOptions = {}): Handoff {
  const forceReason = opts.force?.reason.trim()
  if (opts.force && !forceReason) throw new Error('force exige um motivo (forceReason).')
  const now = Date.now()
  const id = input.id ?? randomUUID()
  const status = input.status ?? 'pending'
  const mode = input.mode ?? 'interactive'
  const db = getDb()
  db.transaction(() => {
    const workDir =
      input.workDir ?? resolveHandoffWorkDir(input.targetRepoId, input.featureId ?? null, db)
    const existing = workDir && isWriterMode(mode) ? findActiveWriterByWorkDir(workDir) : null
    if (existing && !forceReason) throw new HandoffDuplicateError(existing)
    if (existing && forceReason) {
      db.prepare(
        `UPDATE handoffs SET status = 'interrupted', error = ?, updated_at = ? WHERE id = ?`,
      ).run(`Substituído por ${id} (force): ${forceReason}`, now, existing.id)
      requests.cancelOpen(existing.id, 'force_superseded')
      logEvent(
        existing.id,
        'force_superseded',
        'interrupted',
        existing.status,
        JSON.stringify({ by: id, reason: forceReason }),
      )
    }
    db.prepare(
      `INSERT INTO handoffs
         (id, mother_session_id, target_repo_id, from_repo_id, child_session_id, feature_id, task,
          context_json, composed_prompt, status, mode, current_step, step_updated_at,
          summary, error, created_at, updated_at, work_dir)
       VALUES (@id, @mother_session_id, @target_repo_id, @from_repo_id, @child_session_id, @feature_id, @task,
               @context_json, @composed_prompt, @status, @mode, @current_step, @step_updated_at,
               @summary, @error, @created_at, @updated_at, @work_dir)`,
    ).run({
      id,
      mother_session_id: input.motherSessionId ?? null,
      target_repo_id: input.targetRepoId,
      from_repo_id: input.fromRepoId ?? null,
      child_session_id: null,
      feature_id: input.featureId ?? null,
      task: input.task,
      context_json: input.contextJson ?? null,
      composed_prompt: input.composedPrompt,
      status,
      mode,
      current_step: null,
      step_updated_at: null,
      summary: null,
      error: null,
      created_at: now,
      updated_at: now,
      work_dir: workDir,
    })
    // Nascimento do handoff: from_status null (não existia antes).
    logEvent(id, 'create', status, null)
    if (existing && forceReason) {
      logEvent(
        id,
        'force',
        status,
        status,
        JSON.stringify({ superseded: existing.id, reason: forceReason }),
      )
    }
  })()
  // Re-lê via JOIN pra preencher target_repo_label.
  return fresh(id)
}

// Evento avulso na trilha, sem mudar status (ex.: child_direct_message). No-op se
// o handoff não existe.
export function recordEvent(handoffId: string, event: string, detail: string | null): void {
  const s = currentStatus(handoffId)
  if (s === null) return
  logEvent(handoffId, event, s, s, detail)
}

export function get(id: string): Handoff | null {
  const row = getRow(id)
  return row ? toEntity(row) : null
}

// Nomes já ocupados por sessões VIVAS — base de unicidade do alias da filha (o
// alias vira o `-n <name>` e é espelhado em sessions.title). Colisão de nome faz
// a CLI desambiguar com hex ilegível no ListAgents, então é o que evitamos aqui.
export function activeSessionNames(): string[] {
  const rows = getDb()
    .prepare("SELECT title FROM sessions WHERE status = 'running' AND title IS NOT NULL")
    .all() as { title: string }[]
  return rows.map((r) => r.title)
}

// Título manual mais recente entre as linhas da conversa (o apelido da filha).
export function latestManualTitleOfCc(ccSessionId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT title FROM sessions
        WHERE cc_session_id = ? AND title_source = 'manual' AND title <> ''
        ORDER BY started_at DESC, rowid DESC LIMIT 1`,
    )
    .get(ccSessionId) as { title: string } | undefined
  return row?.title ?? null
}

// Alias da filha de um handoff (null se ainda não spawnou ou se a sessão sumiu).
// Fonte da verdade = sessions.title, fixado como 'manual' no spawn. A linha
// apontada pode não ter title (o resume comum de antes da v0.86 não o herdava):
// o alias vem então de outra linha da mesma conversa, como no resume da filha.
export function childAlias(childSessionId: string | null): string | null {
  if (!childSessionId) return null
  const row = getDb()
    .prepare('SELECT title, cc_session_id FROM sessions WHERE id = ?')
    .get(childSessionId) as { title: string | null; cc_session_id: string | null } | undefined
  if (!row) return null
  if (row.title) return row.title
  return row.cc_session_id ? latestManualTitleOfCc(row.cc_session_id) : null
}

interface ListFilter {
  status?: HandoffStatus | HandoffStatus[]
  // Só os handoffs que esta sessão despachou.
  motherSessionId?: string
}

function listWhere(opts?: ListFilter): { whereSql: string; params: Array<string | number> } {
  const where: string[] = []
  const params: Array<string | number> = []
  if (opts?.status !== undefined) {
    const statuses = Array.isArray(opts.status) ? opts.status : [opts.status]
    where.push(`h.status IN (${statuses.map(() => '?').join(', ')})`)
    params.push(...statuses)
  }
  if (opts?.motherSessionId !== undefined) {
    where.push('h.mother_session_id = ?')
    params.push(opts.motherSessionId)
  }
  return { whereSql: where.length ? ` WHERE ${where.join(' AND ')}` : '', params }
}

export function count(opts?: ListFilter): number {
  const { whereSql, params } = listWhere(opts)
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM handoffs h${whereSql}`)
    .get(...params) as { n: number }
  return row.n
}

// O que a fila de atenção pode transformar em item: todo handoff não encerrado, e
// os `done` com a mãe ou a filha entre as sessões vivas (resultado não consumido e
// PTY órfã só valem com alguém vivo; `rejected` nunca vira item). O histórico de
// `done` é a maioria das linhas e carrega o composed_prompt inteiro: lê-lo a cada
// rebuild do grafo custava ~9 ms para nada.
export function listForAttention(liveSessionIds: string[]): Handoff[] {
  const live = JSON.stringify(liveSessionIds)
  const rows = getDb()
    .prepare(
      `${SELECT_HANDOFF}
        WHERE h.status NOT IN ('done', 'rejected')
           OR (h.status = 'done'
               AND (h.child_session_id IN (SELECT value FROM json_each(?))
                    OR h.mother_session_id IN (SELECT value FROM json_each(?))))
        ORDER BY h.created_at DESC`,
    )
    .all(live, live) as HandoffRow[]
  return rows.map(toDisplayEntity)
}

function listRows(select: string, opts?: ListFilter & { limit?: number }): HandoffRow[] {
  const { whereSql, params } = listWhere(opts)
  const limitSql = opts?.limit !== undefined ? ' LIMIT ?' : ''
  if (opts?.limit !== undefined) params.push(opts.limit)
  return getDb()
    .prepare(`${select}${whereSql} ORDER BY h.created_at DESC${limitSql}`)
    .all(...params) as HandoffRow[]
}

export function list(opts?: ListFilter & { limit?: number }): Handoff[] {
  return listRows(SELECT_HANDOFF, opts).map(toEntity)
}

// A lista da UI (handoffs:list): enxuta (selectHandoffSlim) e com o `resumable`
// de exibição. MCP e gates de ação seguem com list()/get().
export function listForDisplay(opts?: ListFilter & { limit?: number }): Handoff[] {
  return listRows(selectHandoffSlim(), opts).map(toDisplayEntity)
}

// Fecha o laço da exibição eventual: quando o índice acha transcripts que a
// exibição pediu, emite cada handoff interrompido dessas filhas, já retomável.
// Quem assina (o IPC) transforma isso em handoff:updated e a UI recarrega a lista
// sozinha, sem esperar outro evento.
export function watchResumableGrowth(emit: (h: Handoff) => void): () => void {
  return transcriptIndex.onGrow((found) => {
    const hits = found.filter((id) => displayMisses.has(id))
    if (hits.length === 0) return
    for (const id of hits) displayMisses.delete(id)
    const rows = getDb()
      .prepare(
        `${SELECT_HANDOFF}
          WHERE h.status = 'interrupted'
            AND (SELECT cs.cc_session_id FROM sessions cs WHERE cs.id = h.child_session_id)
                IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(hits)) as HandoffRow[]
    for (const row of rows) emit(toDisplayEntity(row))
  })
}

// Marca approved. Permite sobrescrever o composed_prompt editado pelo humano no
// gate. A transição para running + child_session_id vem numa wave posterior.
export function approve(id: string, opts: { composedPrompt?: string }): Handoff {
  const db = getDb()
  const from = currentStatus(id)
  if (opts.composedPrompt !== undefined) {
    db.prepare(
      'UPDATE handoffs SET status = ?, composed_prompt = ?, updated_at = ? WHERE id = ?',
    ).run('approved', opts.composedPrompt, Date.now(), id)
  } else {
    db.prepare('UPDATE handoffs SET status = ?, updated_at = ? WHERE id = ?').run(
      'approved',
      Date.now(),
      id,
    )
  }
  logEvent(id, 'approve', 'approved', from)
  return fresh(id)
}

export function reject(id: string): Handoff {
  const from = currentStatus(id)
  getDb()
    .prepare('UPDATE handoffs SET status = ?, updated_at = ? WHERE id = ?')
    .run('rejected', Date.now(), id)
  logEvent(id, 'reject', 'rejected', from)
  return fresh(id)
}

// Adquire a filha e passa a running. Zera dismissed_at DE PROPÓSITO.
//
// INVARIANTE DE VISIBILIDADE: um handoff com filha VIVA nunca pode estar
// invisível em todas as superfícies ao mesmo tempo. Dispensar um card é
// permitido justamente quando não há filha (ex.: ainda pending, esperando o
// gate) — mas se depois o gate aprova e a filha nasce, o carimbo antigo tiraria
// esse card do dock (dockCrew), tiraria a sessão da strip/switcher/Home
// (childSessionIds) e ainda calaria a notificação nativa (isActiveCrewChild):
// uma PTY rodando e queimando token sem NENHUM lugar onde ser encontrada.
// Adquirir filha viva é, portanto, voltar a ser visível.
export function markRunning(id: string, childSessionId: string): Handoff {
  const from = currentStatus(id)
  try {
    getDb()
      .prepare(
        'UPDATE handoffs SET status = ?, child_session_id = ?, error = NULL, dismissed_at = NULL, ended_by_user_at = NULL, updated_at = ? WHERE id = ?',
      )
      .run('running', childSessionId, Date.now(), id)
  } catch (err) {
    rethrowAsDuplicate(err, id)
  }
  logEvent(id, 'markRunning', 'running', from)
  if (from === 'interrupted') requests.syncHandoffMirror(id)
  return fresh(id)
}

// Recusa tipada de transição: report()/fail() chamados a partir de um estado que
// não admite o desfecho. O chamador distingue isto de "handoff não existe" pelo
// tipo, e a recusa fica na trilha (handoff_events) com o texto que foi descartado.
export class HandoffTransitionError extends Error {
  constructor(
    readonly handoffId: string,
    readonly op: 'report' | 'fail',
    readonly fromStatus: string,
  ) {
    super(`${op} recusado: o handoff ${handoffId} está ${fromStatus}`)
    this.name = 'HandoffTransitionError'
  }
}

// done só nasce de trabalho VIVO. Antes, um report tardio de uma filha
// interrompida/falhada virava done por cima do desfecho já gravado — e a retomada
// legítima não precisa disso: resumeHandoffChild passa por markRunning antes.
const REPORTABLE_FROM = new Set(['running', 'needs_input'])
// failed vale pra todo estado ainda não encerrado. pending/approved entram porque
// os caminhos de falha de spawn (session_handoff, dispatchHandoffChild, rollback da
// adoção) chamam fail() ANTES de haver filha — sem eles o handoff ficaria preso.
const FAILABLE_FROM = new Set(['pending', 'approved', 'running', 'needs_input'])

export function report(id: string, summary: string): Handoff {
  const from = currentStatus(id)
  if (from === null) throw new Error(`handoff not found: ${id}`)
  // Report duplicado: o handoff já está done. NÃO sobrescreve o summary original
  // (o primeiro resultado é o autoritativo, e é o que a mãe pode já ter consumido)
  // e registra um evento próprio — antes o segundo report passava como sucesso e
  // apagava o primeiro summary sem deixar rastro distinguível.
  if (from === 'done') {
    logEvent(id, 'reportDuplicate', 'done', 'done', summary)
    return fresh(id)
  }
  if (!REPORTABLE_FROM.has(from)) {
    logEvent(id, 'report_rejected', from, from, summary)
    throw new HandoffTransitionError(id, 'report', from)
  }
  // Ordinary questions can become moot. A child cannot dismiss a human decision.
  const human = requests.listOpen({ handoffId: id }).find((r) => r.resolver === 'human_only')
  if (human) {
    logEvent(id, 'report_rejected', from, from, `human_only ${human.id}`)
    throw new requests.HumanOnlyError(human)
  }
  getDb().transaction(() => {
    getDb()
      .prepare('UPDATE handoffs SET status = ?, summary = ?, updated_at = ? WHERE id = ?')
      .run('done', summary, Date.now(), id)
    requests.cancelOpen(id, 'report')
    logEvent(id, 'report', 'done', from)
  })()
  return fresh(id)
}

// Progresso NÃO-terminal: a filha reporta o passo atual sem virar done. Grava se
// estiver em estado VIVO (running OU needs_input) e PRESERVA o status — progresso
// NÃO é resposta a pergunta. Uma filha que perguntou e seguiu trabalhando continua
// needs_input com a pergunta intacta (a UI precisa continuar mostrando o bloqueio);
// só a resposta da mãe (resume, via handoff_message ou pelo inbox) encerra a
// pergunta. done segue exclusivo de report.
export function progress(id: string, step: string): Handoff {
  const now = Date.now()
  const from = currentStatus(id)
  const res = getDb()
    .prepare(
      `UPDATE handoffs
         SET current_step = ?, step_updated_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('running','needs_input')`,
    )
    .run(step, now, now, id)
  // Só loga se a transição valeu (estava vivo). to_status = from porque progress
  // não muda status. detail = o passo reportado.
  if (res.changes > 0 && from) logEvent(id, 'progress', from, from, step)
  return fresh(id)
}

// A filha levanta um pedido (handoff_ask). Cada pergunta é uma linha em
// handoff_requests, resolvida por id; needs_input e o espelho pending_question
// saem de syncHandoffMirror (regra única). Uma 2ª pergunta antes da resposta é
// um 2º pedido, não um no-op: a mãe precisa ver todos os bloqueios abertos.
// Fora do estado vivo (pending/done/...) segue no-op, sem pedido.
export function ask(
  id: string,
  input: CreateRequestInput | string,
  askerSessionId: string | null = null,
): { handoff: Handoff; request: HandoffRequest | null; created: boolean } {
  const req: CreateRequestInput = typeof input === 'string' ? { question: input } : input
  const db = getDb()
  return db.transaction(() => {
    const from = currentStatus(id)
    if (from !== 'running' && from !== 'needs_input') {
      return { handoff: fresh(id), request: null, created: false }
    }
    const { request, created } = requests.createRequest(id, req, askerSessionId)
    // 'ask' segue na trilha: o wake da mãe (WAKING_EVENTS) lê este evento.
    if (created) logEvent(id, 'ask', 'needs_input', from, req.question)
    return { handoff: fresh(id), request, created }
  })()
}

export interface ResumeResult {
  handoff: Handoff
  closedRequestId: string | null
  openRequestIds: string[]
}

// Resposta em texto livre (handoff_message / inbox) sem requestId. Só fecha um
// pedido quando não há ambiguidade: exatamente 1 aberto e ele não é human_only.
// Com 0 ou ≥2 abertos o status não muda e quem chama recebe os ids abertos.
// needs_input SEM pedido (dado legado, app antigo) volta a running como antes.
export function resume(
  id: string,
  opts: { text?: string; by?: 'mother' | 'human' } = {},
): ResumeResult {
  const open = requests.listOpen({ handoffId: id })
  let closedRequestId: string | null = null
  if (open.length === 1 && open[0].resolver !== 'human_only') {
    requests.answerRequest(open[0].id, { text: opts.text, by: opts.by ?? 'mother' })
    closedRequestId = open[0].id
  } else if (open.length === 0) {
    const from = currentStatus(id)
    const res = getDb()
      .prepare(
        `UPDATE handoffs
           SET status = 'running', pending_question = NULL, question_asked_at = NULL, updated_at = ?
         WHERE id = ? AND status = 'needs_input'`,
      )
      .run(Date.now(), id)
    if (res.changes > 0) logEvent(id, 'resume', 'running', from)
  }
  return {
    handoff: fresh(id),
    closedRequestId,
    openRequestIds: requests.listOpen({ handoffId: id }).map((r) => r.id),
  }
}

export function fail(id: string, error: string): Handoff {
  const from = currentStatus(id)
  if (from === null) throw new Error(`handoff not found: ${id}`)
  if (!FAILABLE_FROM.has(from)) {
    logEvent(id, 'fail_rejected', from, from, error)
    throw new HandoffTransitionError(id, 'fail', from)
  }
  getDb().transaction(() => {
    getDb()
      .prepare('UPDATE handoffs SET status = ?, error = ?, updated_at = ? WHERE id = ?')
      .run('failed', error, Date.now(), id)
    requests.cancelOpen(id, 'fail')
    logEvent(id, 'fail', 'failed', from, error)
  })()
  return fresh(id)
}

// Reconciliação: a sessão-filha morreu (PTY exit/crash). Só transiciona para
// 'interrupted' (estado RECUPERÁVEL, NÃO 'failed') se ainda estava VIVA (running
// OU needs_input) — NÃO sobrescreve um done/rejected já gravado. Uma filha que
// perguntou (needs_input) e cuja PTY morreu de fato também é interrompida (senão
// trava o dedup do repo-alvo pra sempre). 'interrupted' não conta como ativo
// (libera o dedup) e pode ser RETOMADO pelo humano. 'failed' fica reservado a erro REAL reportado
// pela própria filha (handoff_report de falha / fail()).
// Retorna o handoff atualizado, ou null se nada foi alterado (não estava vivo).
export function failIfRunning(id: string, error: string): Handoff | null {
  const from = currentStatus(id)
  const changed = getDb().transaction(() => {
    const res = getDb()
      .prepare(
        `UPDATE handoffs SET status = 'interrupted', error = ?, updated_at = ?
         WHERE id = ? AND status IN ('running','needs_input') RETURNING ended_by_user_at`,
      )
      .get(error, Date.now(), id) as { ended_by_user_at: number | null } | undefined
    if (!res) return false
    requests.cancelOpen(id, 'interrupt', { preserveHumanOnly: res.ended_by_user_at == null })
    logEvent(id, 'interrupt', 'interrupted', from, error)
    return true
  })()
  if (!changed) return null
  return fresh(id)
}

// Reconciliação em runtime, independente do evento PTY exit: pega filhas
// fechadas/crashadas (ou nunca atreladas) sem esperar o exit. SEGURA por design —
// só interrompe handoffs cuja session-filha NÃO está 'running' na tabela sessions.
// Um filho VIVO em trabalho longo OU aguardando a mãe (needs_input) NÃO pode ser
// morto enquanto a session-filha segue 'running'. Cobre tanto running quanto
// needs_input (ambos in-flight). Marca 'interrupted' (RECUPERÁVEL, não 'failed'):
// a filha morreu sem reportar erro real, então o handoff sai do ativo (libera o
// dedup) mas fica retomável. Como 'interrupted' não entra no predicado
// ('running','needs_input'), passadas seguintes NÃO o re-reconciliam.
//
// Segunda metade (só com killChildPty): handoff 'failed' cuja filha segue com a
// sessão 'running' é uma PTY queimando token num trabalho já encerrado — o
// "Forçar falha" antigo não matava a filha, e um fail() pelo store também não.
// Fica de fora a sessão que entretanto virou filha de OUTRO handoff ativo (bastão,
// adoção): ela não é mais deste desfecho.
// Retorna o nº de handoffs reconciliados (interrompidos + filhas falhadas mortas).
export function reconcileStuck(
  killChildPty?: (childSessionId: string) => void,
  onInterrupted?: (handoffId: string) => void,
): number {
  const db = getDb()
  const error = 'Sessão-filha encerrada sem reportar conclusão'
  // UPDATE em lote: SELECionar os ids + status ANTES, pra capturar o from_status
  // de cada um e logar uma linha por handoff reconciliado (o lote em si não diz
  // quem mudou). O predicado é idêntico ao do UPDATE.
  const stuck = db
    .prepare(
      `SELECT id, status, ended_by_user_at FROM handoffs
       WHERE status IN ('running','needs_input')
         AND (child_session_id IS NULL
              OR child_session_id NOT IN (SELECT id FROM sessions WHERE status = 'running'))`,
    )
    .all() as Array<{ id: string; status: string; ended_by_user_at: number | null }>
  // A encerrada pelo usuário que o exit handler não reconciliou leva o mesmo
  // motivo que ele gravaria (e que o sweep do boot grava): é o que a mãe lê.
  const res = db
    .prepare(
      `UPDATE handoffs
          SET status = 'interrupted',
              error = CASE WHEN ended_by_user_at IS NOT NULL THEN ? ELSE ? END,
              updated_at = ?
       WHERE status IN ('running','needs_input')
         AND (child_session_id IS NULL
              OR child_session_id NOT IN (SELECT id FROM sessions WHERE status = 'running'))`,
    )
    .run(ENDED_BY_USER_ERROR, error, Date.now())
  for (const h of stuck) {
    requests.cancelOpen(h.id, 'reconcileStuck', { preserveHumanOnly: h.ended_by_user_at == null })
    logEvent(
      h.id,
      'reconcileStuck',
      'interrupted',
      h.status,
      h.ended_by_user_at != null ? ENDED_BY_USER_ERROR : error,
    )
    onInterrupted?.(h.id)
  }
  return res.changes + (killChildPty ? killFailedChildren(killChildPty) : 0)
}

function killFailedChildren(killChildPty: (childSessionId: string) => void): number {
  const rows = getDb()
    .prepare(
      `SELECT h.id, h.child_session_id FROM handoffs h
       WHERE h.status = 'failed'
         AND h.child_session_id IN (SELECT id FROM sessions WHERE status = 'running')
         AND NOT EXISTS (
           SELECT 1 FROM handoffs o
            WHERE o.child_session_id = h.child_session_id
              AND o.id <> h.id
              AND o.status IN ('pending','approved','running','needs_input'))`,
    )
    .all() as Array<{ id: string; child_session_id: string }>
  for (const r of rows) {
    killChildPty(r.child_session_id)
    logEvent(r.id, 'reconcileFailedChild', 'failed', 'failed', r.child_session_id)
  }
  return rows.length
}

// Busca o handoff cuja filha é esta sessão (pra reconciliar no PTY exit). NULL se
// a sessão não veio de um handoff. Uma sessão readotada tem vários: vale o mais
// recente (sem ORDER BY o SQLite devolvia qualquer um).
export function getByChildSession(childSessionId: string): Handoff | null {
  const row = getDb()
    .prepare(
      `${SELECT_HANDOFF} WHERE h.child_session_id = ? ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1`,
    )
    .get(childSessionId) as HandoffRow | undefined
  return row ? toEntity(row) : null
}

// O handoff da CONVERSA desta sessão: a própria linha ou qualquer outra com o mesmo
// cc_session_id. Um resume que não passou pelo relink (ex.: filha dispensada,
// retomada pelo switcher antes deste fix) cria linha nova que o handoff não
// conhece; sem casar pelo cc, a UI oferecia "Tornar sessão filha" e o clique
// criava um 2º handoff pra mesma conversa.
export function getByChildConversation(sessionId: string): Handoff | null {
  const row = getDb()
    .prepare(
      `${SELECT_HANDOFF} JOIN sessions cs ON cs.id = h.child_session_id
        WHERE ${CHILD_CONVERSATION_MATCH}
        ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1`,
    )
    .get(...childConversationParams([sessionId])) as HandoffRow | undefined
  return row ? toEntity(row) : null
}

// A mãe consumiu o resultado: proxy = leu via handoff_result com status='done'.
// Idempotente: o WHERE consumed_at IS NULL garante uma única marcação (e um único
// evento 'consume'), mesmo com polling repetido. Só conta pra handoffs done.
export function markConsumed(id: string): Handoff {
  const res = getDb()
    .prepare(
      "UPDATE handoffs SET consumed_at = ?, updated_at = ? WHERE id = ? AND consumed_at IS NULL AND status = 'done'",
    )
    .run(Date.now(), Date.now(), id)
  if (res.changes > 0) logEvent(id, 'consume', 'done', 'done')
  return fresh(id)
}

// Motivo gravado quando soltar encerra um handoff que ainda estava vivo. Texto
// PRÓPRIO (e não o do reconcileStuck) porque a filha não morreu: ela foi solta.
const RELEASE_ERROR = 'Solta do painel: a sessão deixou de ser filha deste handoff'

// Dispensa manual: o humano tira o card do Crew Dock. NÃO mexe em `status` de
// propósito — a filha pode estar viva, e forjar um 'rejected'/'failed' só pra
// esconder o card corromperia a trilha de eventos e a instrumentação. O que muda
// é só a EXIBIÇÃO (quem filtra por dismissed_at é a camada de cima).
// Idempotente: o WHERE dismissed_at IS NULL garante um único carimbo e um único
// evento 'dismiss' (to_status = from_status, porque não houve transição).
export function dismiss(id: string): Handoff {
  const status = currentStatus(id)
  if (status === null) throw new Error(`handoff not found: ${id}`)
  const res = getDb()
    .prepare(
      'UPDATE handoffs SET dismissed_at = ?, updated_at = ? WHERE id = ? AND dismissed_at IS NULL',
    )
    .run(Date.now(), Date.now(), id)
  if (res.changes > 0) logEvent(id, 'dismiss', status, status)
  return fresh(id)
}

// Desfaz a dispensa: apaga o carimbo e o card volta ao dock. Operação SIMÉTRICA
// de `dismiss` — mesmo alcance (só exibição, `status` intocado) e mesma trilha.
// Existe porque dispensar virou reversível na UI (toast "Desfazer"): antes disso
// o único caminho que zerava dismissed_at era o markRunning, e desfazer um clique
// errado exigia esperar a filha renascer.
// Idempotente pelo mesmo motivo do dismiss: o WHERE dismissed_at IS NOT NULL
// garante um único evento 'undismiss' por dispensa desfeita.
export function undismiss(id: string): Handoff {
  const status = currentStatus(id)
  if (status === null) throw new Error(`handoff not found: ${id}`)
  let changes = 0
  try {
    changes = getDb()
      .prepare(
        'UPDATE handoffs SET dismissed_at = NULL, updated_at = ? WHERE id = ? AND dismissed_at IS NOT NULL',
      )
      .run(Date.now(), id).changes
  } catch (err) {
    rethrowAsDuplicate(err, id)
  }
  if (changes > 0) logEvent(id, 'undismiss', status, status)
  return fresh(id)
}

export { ENDED_BY_USER_ERROR }

// O usuário encerrou a filha de propósito (ou desfez isso na janela do Desfazer).
// Só a marca muda: status e child_session_id ficam como estão — encerrar não
// desvincula, e quem transiciona o handoff é o exit da PTY. Quem lê: o exit
// handler (motivo gravado e aviso à mãe) e o boot (não ressuscita a encerrada).
// Quem limpa além do Desfazer: markRunning e relink com a filha viva — uma filha
// viva não está encerrada. Idempotente: o instante original e a trilha não se
// repetem a cada clique.
export function setEndedByUser(id: string, ended: boolean): Handoff {
  const status = currentStatus(id)
  if (status === null) throw new Error(`handoff not found: ${id}`)
  const now = Date.now()
  const res = ended
    ? getDb()
        .prepare(
          'UPDATE handoffs SET ended_by_user_at = ?, updated_at = ? WHERE id = ? AND ended_by_user_at IS NULL',
        )
        .run(now, now, id)
    : getDb()
        .prepare(
          'UPDATE handoffs SET ended_by_user_at = NULL, updated_at = ? WHERE id = ? AND ended_by_user_at IS NOT NULL',
        )
        .run(now, id)
  if (res.changes > 0) {
    logEvent(id, ended ? 'ended_by_user' : 'ended_by_user_undone', status, status)
  }
  return fresh(id)
}

// Soltar do painel: o humano CORTA o vínculo mãe→filha, de propósito, devolvendo
// a sessão à condição de sessão normal. É onde difere de `dismiss`, que só tira o
// card de vista MANTENDO handoffs.child_session_id apontando pra sessão: aqui o
// ponteiro é ZERADO, e é isso que muda o mundo — a sessão sai do childSessionIds
// (reaparece na strip/switcher), some do isActiveCrewChild (volta a notificar como
// qualquer outra), deixa de ser achada por getByChildSession no PTY exit e não é
// mais relinkada pelo sessions:resume (que já ignora handoff com dismissed_at).
//
// O child_session_id ANTIGO vai no detail do evento antes do UPDATE: a coluna era
// a única referência à filha, e sem esse carimbo a rastreabilidade dela se perderia
// pra sempre.
//
// Sobre o status: um handoff VIVO (running/needs_input) sem filha atrelada é uma
// mentira no banco, e é exatamente o que o reconcileStuck varre (o predicado inclui
// child_session_id IS NULL). Deixar por conta dele carimbaria 'interrupted' com o
// erro genérico "encerrada sem reportar conclusão" — que não foi o que aconteceu.
// Então o próprio release encerra o registro, com o motivo REAL, e o liberado passa
// a ser IMUNE ao reconcileStuck (interrupted não está no predicado). Fora do estado
// vivo o status é preservado: soltar a filha de um handoff já done/failed não
// reescreve o desfecho dele.
//
// A sessão solta continua rodando com as flags de exec da filha (o
// HANDOFF_CHILD_SETTINGS_JSON, com a denylist restritiva) — isso é do PROCESSO, não
// do banco, e só sai num relançamento. Quem chama avisa o humano (ver HandoffCard).
export function release(id: string): Handoff {
  const db = getDb()
  const row = db
    .prepare('SELECT status, child_session_id, dismissed_at FROM handoffs WHERE id = ?')
    .get(id) as
    | { status: string; child_session_id: string | null; dismissed_at: number | null }
    | undefined
  if (!row) throw new Error(`handoff not found: ${id}`)
  // Já solto (sem vínculo E fora do painel): no-op, pra não empilhar eventos
  // idênticos a cada clique repetido.
  if (row.child_session_id === null && row.dismissed_at !== null) return fresh(id)

  const live = row.status === 'running' || row.status === 'needs_input'
  const now = Date.now()
  // COALESCE: se já tinha sido dispensado antes, preserva o instante original da
  // saída do painel — soltar não é uma segunda dispensa.
  if (live) {
    db.transaction(() => {
      db.prepare(
        `UPDATE handoffs
           SET child_session_id = NULL, dismissed_at = COALESCE(dismissed_at, ?),
               status = 'interrupted', error = ?, updated_at = ?
         WHERE id = ?`,
      ).run(now, RELEASE_ERROR, now, id)
      requests.cancelOpen(id, 'release')
    })()
  } else {
    db.transaction(() => {
      db.prepare(
        `UPDATE handoffs
           SET child_session_id = NULL, dismissed_at = COALESCE(dismissed_at, ?), updated_at = ?
         WHERE id = ?`,
      ).run(now, now, id)
      if (row.status === 'interrupted') requests.cancelOpen(id, 'release')
    })()
  }
  logEvent(id, 'release', live ? 'interrupted' : row.status, row.status, row.child_session_id)
  return fresh(id)
}

// Re-vínculo: reativa o MESMO handoff de uma filha interrompida/dispensada, em vez
// de criar outro (que daria dois cards pro mesmo processo e reiniciaria a sessão).
// Limpa a dispensa, aponta child_session_id pra linha viva, troca a mãe se pedido e
// deixa o status coerente com o processo: viva → running (needs_input preserva a
// pergunta aberta); morta → interrupted (retomável pelo Crew Dock), porque um
// running sem PTY é exatamente a mentira que o reconcileStuck varre.
export function relink(
  id: string,
  opts: { childSessionId: string; childAlive: boolean; motherSessionId?: string | null },
): Handoff {
  const db = getDb()
  const row = db.prepare('SELECT status, mother_session_id FROM handoffs WHERE id = ?').get(id) as
    { status: string; mother_session_id: string | null } | undefined
  if (!row) throw new Error(`handoff not found: ${id}`)
  if (opts.motherSessionId === opts.childSessionId) {
    throw new Error('Uma sessão não pode ser mãe de si mesma.')
  }
  const live = row.status === 'running' || row.status === 'needs_input'
  const to = opts.childAlive
    ? row.status === 'needs_input'
      ? 'needs_input'
      : 'running'
    : live
      ? 'interrupted'
      : row.status
  const mother = opts.motherSessionId ?? row.mother_session_id
  const now = Date.now()
  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE handoffs SET status = ?, child_session_id = ?, mother_session_id = ?,
                dismissed_at = NULL,
                ended_by_user_at = CASE WHEN ? THEN NULL ELSE ended_by_user_at END,
                updated_at = ? WHERE id = ?`,
      ).run(to, opts.childSessionId, mother, opts.childAlive ? 1 : 0, now, id)
      if (mother !== row.mother_session_id) {
        const detail = JSON.stringify({ from: row.mother_session_id, to: mother })
        logEvent(id, 'mother_changed', to, row.status, detail)
      }
      logEvent(id, 'relink', to, row.status, opts.childSessionId)
      if (row.status === 'interrupted' && opts.childAlive) requests.syncHandoffMirror(id)
    })()
  } catch (err) {
    rethrowAsDuplicate(err, id)
  }
  return fresh(id)
}

// Troca a mãe de UMA filha (o transferMother move todas as filhas de uma mãe; aqui
// o humano escolhe outra mãe pra este handoff só). Evento próprio, 'mother_changed':
// o 'mother_transferred' é o bastão da mãe, que o grafo desenha como sucessão.
export function setMother(id: string, motherSessionId: string): Handoff {
  const row = getDb()
    .prepare('SELECT status, mother_session_id, child_session_id FROM handoffs WHERE id = ?')
    .get(id) as
    | { status: string; mother_session_id: string | null; child_session_id: string | null }
    | undefined
  if (!row) throw new Error(`handoff not found: ${id}`)
  if (row.child_session_id === motherSessionId) {
    throw new Error('Uma sessão não pode ser mãe de si mesma.')
  }
  if (row.mother_session_id === motherSessionId) return fresh(id)
  getDb()
    .prepare('UPDATE handoffs SET mother_session_id = ?, updated_at = ? WHERE id = ?')
    .run(motherSessionId, Date.now(), id)
  logEvent(
    id,
    'mother_changed',
    row.status,
    row.status,
    JSON.stringify({ from: row.mother_session_id, to: motherSessionId }),
  )
  return fresh(id)
}

// Feedback humano sobre a utilidade do handoff: useful | wrong | partial. Persiste
// o outcome e loga um evento 'feedback' (to_status = status corrente, detail =
// outcome). Permite revisão (sobrescreve outcome anterior).
export function setOutcome(id: string, outcome: HandoffOutcome): Handoff {
  const status = currentStatus(id)
  if (status === null) throw new Error(`handoff not found: ${id}`)
  getDb()
    .prepare('UPDATE handoffs SET outcome = ?, updated_at = ? WHERE id = ?')
    .run(outcome, Date.now(), id)
  logEvent(id, 'feedback', status, status, outcome)
  return fresh(id)
}

// A sessão (endereçada pelo cc_session_id do Claude Code) é filha de um handoff
// ativo — ou seja, está sob a alçada do Crew Dock? O dock mostra o estado dela o
// tempo todo e ainda pulsa na trilha quando ela espera; a notificação nativa
// seria o MESMO aviso duas vezes. Espelha o filtro que o toast já faz no
// renderer (NotificationToast.isCrewChild), agora do lado do main.
//
// dismissed_at IS NULL faz parte do gate pela mesma invariante do markRunning: o
// silêncio aqui só se justifica porque o dock avisa — e um card dispensado NÃO
// está no dock (ver dockCrew). Sem esta cláusula, dispensar viraria mordaça: a
// filha pediria atenção e nada apareceria em lugar nenhum.
export function isActiveCrewChild(ccSessionId: string): boolean {
  const row = getDb()
    .prepare(
      `SELECT 1 FROM handoffs h
         JOIN sessions s ON s.id = h.child_session_id
        WHERE s.cc_session_id = ?
          AND h.dismissed_at IS NULL
          AND h.status IN ('pending','approved','running','needs_input')
        LIMIT 1`,
    )
    .get(ccSessionId)
  return row !== undefined
}

// Dono da posse: a filha que ESCREVE no diretório dado (mesmo predicado do índice
// da 057), ou null.
//
// Dispensado NÃO bloqueia: quem foi dispensado saiu do dock — recusar a delegação
// em nome de um card que o usuário não vê deixa a MCP tool respondendo "já existe
// um handoff ativo aqui" sobre algo que ele não tem como achar, abrir nem
// encerrar. Dispensar só é permitido sem filha viva (e markRunning limpa o
// carimbo ao adquirir uma), então nenhum handoff com PTY viva escapa por esta
// cláusula.
export function findActiveWriterByWorkDir(workDir: string): Handoff | null {
  const row = getDb()
    .prepare(
      `${SELECT_HANDOFF} WHERE h.work_dir = ? AND ${ACTIVE_WRITER_PREDICATE} ORDER BY h.created_at DESC LIMIT 1`,
    )
    .get(workDir) as HandoffRow | undefined
  return row ? toEntity(row) : null
}

// Diretório de trabalho gravado no create (null em linha anterior à 057 que não
// achou o repo no backfill).
export function workDirOf(id: string): string | null {
  return getRow(id)?.work_dir ?? null
}

// Muda a chave da posse quando a filha passa a trabalhar em outro diretório (o
// worktree sumiu e ela cai na raiz do repo). O índice da 057 é o backstop: se
// outra filha que escreve já ocupa o diretório novo, vira HandoffDuplicateError.
export function setWorkDir(id: string, workDir: string): void {
  try {
    getDb()
      .prepare('UPDATE handoffs SET work_dir = ?, updated_at = ? WHERE id = ?')
      .run(workDir, Date.now(), id)
  } catch (err) {
    if (isActiveWorkDirViolation(err)) {
      const other = findActiveWriterByWorkDir(workDir)
      if (other && other.id !== id) throw new HandoffDuplicateError(other)
    }
    throw err
  }
}

// Handoff ativo (pending/approved/running/needs_input) no repo-alvo, qualquer que
// seja o diretório ou o modo. Informativo: a posse é por diretório
// (findActiveWriterByWorkDir). motherSessionId opcional ESTREITA a busca à mãe
// dada ("eu já despachei uma filha aqui?").
export function findActiveByTarget(
  targetRepoId: string,
  motherSessionId?: string | null,
): Handoff | null {
  const active = ACTIVE_TARGET_PREDICATE
  const db = getDb()
  const row = (
    motherSessionId
      ? db
          .prepare(
            `${SELECT_HANDOFF} WHERE h.target_repo_id = ? AND h.mother_session_id = ? AND ${active} ORDER BY h.created_at DESC LIMIT 1`,
          )
          .get(targetRepoId, motherSessionId)
      : db
          .prepare(
            `${SELECT_HANDOFF} WHERE h.target_repo_id = ? AND ${active} ORDER BY h.created_at DESC LIMIT 1`,
          )
          .get(targetRepoId)
  ) as HandoffRow | undefined
  return row ? toEntity(row) : null
}

// cc_session_id das mães e filhas de handoff ativo: o que o lazy restore sobe
// eager no boot (uma mãe dormindo não recebe o wake; uma filha dormindo não
// trabalha). Mesmo predicado de "ativo" do findActiveByTarget, MAIS os handoffs
// que o sweep do getDb acabou de marcar 'interrupted' (estavam em voo quando o app
// fechou) e seguem assim: sem eles, o critério nunca casaria no boot.
export function activeHandoffCcSessionIds(): string[] {
  const db = getDb()
  const swept = handoffsInterruptedAtOpen()
  const sweptSql = swept.length
    ? ` OR (h.dismissed_at IS NULL AND h.status = 'interrupted' AND h.id IN (${swept.map(() => '?').join(', ')}))`
    : ''
  const live = `((${ACTIVE_TARGET_PREDICATE})${sweptSql})`
  const rows = db
    .prepare(
      `SELECT s.cc_session_id AS cc FROM handoffs h
         JOIN sessions s ON s.id = h.mother_session_id
        WHERE ${live} AND s.cc_session_id IS NOT NULL
       UNION
       SELECT s.cc_session_id AS cc FROM handoffs h
         JOIN sessions s ON s.id = h.child_session_id
        WHERE ${live} AND s.cc_session_id IS NOT NULL`,
    )
    .all(...swept, ...swept) as Array<{ cc: string }>
  return rows.map((r) => r.cc)
}

// O que a conversa é (ou foi) como filha de handoff. Casa pelo cc: o relink
// re-aponta child_session_id para a linha nova da mesma conversa. 'done' exige
// TODOS os handoffs dela concluídos: um em voo, falhado ou interrompido ainda
// depende do processo vivo.
export function childHandoffKindCc(ccSessionId: string): HandoffChildKind {
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT h.status AS status FROM handoffs h
         JOIN sessions s ON s.id = h.child_session_id
        WHERE s.cc_session_id = ?`,
    )
    .all(ccSessionId) as Array<{ status: string }>
  if (rows.length === 0) return 'none'
  return rows.every((r) => r.status === 'done') ? 'done' : 'other'
}

// O que o bastão da MÃE carrega: as filhas que ela lidera (isLedByMother) — o
// mesmo recorte do badge do mapa, do diálogo e do Crew Dock. Os terminais, as
// dispensadas e as interrompidas sem retomada ficam: são histórico da mãe antiga.
export function listRelinkableByMother(motherSessionId: string): Handoff[] {
  const rows = getDb()
    .prepare(`${SELECT_HANDOFF} WHERE h.mother_session_id = ? ORDER BY h.created_at`)
    .all(motherSessionId) as HandoffRow[]
  return rows.map(toEntity).filter(isLedByMother)
}

// Passa a liderança: os handoffs vivos da antecessora passam a responder à
// sucessora. Só mother_session_id muda — handoff_report/handoff_ask/progress leem
// a mãe do handoff, então chegam à sucessora sem tocar nas tools. Transação: um
// relink pela metade deixaria filhas da mesma mãe divididas entre duas sessões.
// A trilha guarda {from,to} (predecessor_session_id é da linhagem da FILHA, não
// daqui).
export function transferMother(fromSessionId: string, toSessionId: string): Handoff[] {
  if (fromSessionId === toSessionId) return []
  const db = getDb()
  const ids = db.transaction(() => {
    const rows = listRelinkableByMother(fromSessionId)
    const now = Date.now()
    const update = db.prepare(
      'UPDATE handoffs SET mother_session_id = ?, updated_at = ? WHERE id = ?',
    )
    const detail = JSON.stringify({ from: fromSessionId, to: toSessionId })
    for (const r of rows) {
      update.run(toSessionId, now, r.id)
      logEvent(r.id, 'mother_transferred', r.status, r.status, detail)
    }
    return rows.map((r) => r.id)
  })()
  return ids.map(fresh)
}

// Resume (linha nova da MESMA conversa): o que a transferMother não move.
// - child_session_id: a conversa retomada que foi filha de um handoff fora do
//   estado vivo (done/failed/rejected/interrupted) volta a ser apontada pelo
//   registro. Sem isso o fio, o quick look e o "Desvincular" miravam um id morto.
// - mother_session_id: os handoffs terminais da mãe antiga também passam para a
//   retomada, para o fio mãe→filha seguir a linha viva.
// updated_at fica intacto de propósito: ele é a janela do grafo (7 dias), e
// reescrevê-lo traria de volta handoffs antigos. Release (child NULL) não casa.
export function adoptResumedConversation(
  priorSessionIds: readonly string[],
  resumedSessionId: string,
): string[] {
  const prior = JSON.stringify(priorSessionIds.filter((id) => id !== resumedSessionId))
  const db = getDb()
  return db.transaction(() => {
    const touched = db
      .prepare(
        `SELECT id FROM handoffs
          WHERE (child_session_id IN (SELECT value FROM json_each(?))
                 AND status NOT IN ('running', 'needs_input'))
             OR mother_session_id IN (SELECT value FROM json_each(?))`,
      )
      .all(prior, prior) as Array<{ id: string }>
    db.prepare(
      `UPDATE handoffs SET child_session_id = ?
        WHERE child_session_id IN (SELECT value FROM json_each(?))
          AND status NOT IN ('running', 'needs_input')`,
    ).run(resumedSessionId, prior)
    db.prepare(
      `UPDATE handoffs SET mother_session_id = ?
        WHERE mother_session_id IN (SELECT value FROM json_each(?))`,
    ).run(resumedSessionId, prior)
    return touched.map((r) => r.id)
  })()
}

interface HandoffEventRow {
  id: string
  handoff_id: string
  from_status: string | null
  to_status: string
  event: string
  detail: string | null
  at: number
}

// Linha do tempo de um handoff (trilha imutável do logEvent), da mais antiga pra
// mais nova. rowid desempata eventos gravados no mesmo milissegundo.
export function listEvents(handoffId: string): HandoffEvent[] {
  const rows = getDb()
    .prepare('SELECT * FROM handoff_events WHERE handoff_id = ? ORDER BY at, rowid')
    .all(handoffId) as HandoffEventRow[]
  return rows.map((r) => ({
    id: r.id,
    handoffId: r.handoff_id,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    event: r.event,
    detail: r.detail,
    at: r.at,
  }))
}
