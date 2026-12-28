import type { AutoTitleSource } from '../session-title'
import type {
  ImportMotherPinsInput,
  MotherPin,
  MotherRestartEvent,
  PromoteMotherInput,
  PromoteMotherResult,
  SetMotherPinInput,
} from './mother-pins'
// Tipos compartilhados main ↔ renderer via contextBridge.
// Toda feature nova adiciona seus tipos aqui e estende `Api` no preload.

// Tipos do Chat View (Fase 5) moram em ./chat e são re-exportados aqui pra que os
// consumidores sigam importando tudo de '@shared/types/ipc'.
export type {
  ChatMessage,
  ChatQuestion,
  ChatTranscript,
  ChatTranscriptTail,
  ChatTranscriptUpdate,
} from './chat'
import type { ComposerDraft, VersionedDraftInput } from './composer-draft'
import type { BootPrefs } from '../boot-prefs'
import type { ChatTranscript, ChatTranscriptTail, ChatTranscriptUpdate } from './chat'
import type { AttentionReason } from '../tui/attention-reason'
import type { ChatFallbackCounters, ChatFallbackKind, ChatFallbackReason } from '../chat/fallback'
import type { AttentionCounters, AttentionItem } from './attention'
import type {
  MotherPreflight,
  RoomSnapshot,
  StartMotherInput,
  StartMotherResult,
} from './feature-room'
import type { TuiMenu } from '../tui/tui-menu-parser'
import type { ServiceId } from '../service-registry'
import type { Liveness, LoopIssue, MetricTone, PulseSource } from '../feature-loop'
// Re-export: os consumidores continuam importando tudo de '@shared/types/ipc'.
export type { Liveness, LoopIssue, MetricTone, PulseSource } from '../feature-loop'
// Design Studio: tipos em ./design (o contrato é grande), re-exportados aqui
// pelo mesmo motivo; `design: DesignApi` liga a chave lá embaixo.
export type * from './design'
import type { DesignApi } from './design'
import type { PerfRendererSummary } from './perf'
import type { ChildLinkState } from '../handoff-lead'
import type { DiagramLibraryCatalogEntry } from '../diagram-library-catalog'
import type {
  HibernateStatsView,
  PaneCheckRequest,
  PaneCheckResult,
  SessionHibernatedEvent,
} from '../hibernate'
import type { HandoffEvent, SessionGraph } from './session-graph'
import type { AnswerHandoffRequestInput, HandoffRequest } from './handoff-request'
import type { SessionLinkPulse } from './session-link-pulse'
import type {
  CanvasNote,
  CanvasPositionInput,
  CanvasViewStateInput,
  CanvasState,
  CanvasUpdatedEvent,
  CreateCanvasNoteInput,
  CreateSessionGroupInput,
  SessionGroup,
  SummarizeSessionResult,
  UpdateCanvasNoteInput,
  UpdateSessionGroupInput,
} from './canvas'
import type {
  PromptQueueSnapshot,
  RepoFilesResult,
  ScreenPreview,
  ScreenTailUpdate,
  SendPromptInput,
  SendPromptResult,
} from './send-prompt'

export type LinkKind = 'inside' | 'symlink' | 'external'

export interface Project {
  id: string
  name: string
  color: string | null
  icon: string | null
  vaultPath: string | null
  position: number
  createdAt: number
  updatedAt: number
}

export interface Repo {
  id: string
  projectId: string
  label: string
  path: string
  role: string | null
  linkKind: LinkKind
  source: string | null
  position: number
  createdAt: number
  // Posição livre no canvas do grafo de arquitetura (null = auto-layout).
  canvasX: number | null
  canvasY: number | null
  // Repo "hub": coordena/conecta os demais repos (vista de arquitetura).
  isHub: boolean
  // Origin do git (migration 027): URL do remote e branch default. Machine-independent
  // (sincroniza verbatim). null em repos blank/local-only sem remote.
  remoteUrl?: string | null
  defaultBranch?: string | null
}

// Repo registrado no DB cujo path não existe no disco desta máquina mas tem
// remote_url — candidato a auto-clone (Fase 1 do repo-sync).
export interface MissingRepo {
  repoId: string
  label: string
  path: string
  remoteUrl: string
}

// Resultado por-repo de um clone-missing. 'skipped' = o path já existia no disco
// na hora do clone (registrado noutra rodada); 'error' = falha no git clone.
export interface CloneMissingResult {
  repoId: string
  label: string
  path: string
  status: 'cloned' | 'skipped' | 'error'
  detail?: string
}

// Resultado de UMA unidade dentro do pull de um repo (branch atual, default, ou
// o pseudo-branch 'origin' quando o fetch do remote falha — ver comentário de
// PullRepoResult). Mesmo vocabulário de status que o agregado. `behind` = quantos
// commits o ref local ficou atrás do remote-tracking DEPOIS do pull (0 quando
// avançou, > 0 quando a branch foi pulada); ausente se algum ref não existe.
// 'reattached' só aparece na entrada 'HEAD': o checkout estava destacado e foi
// devolvido à default (detail = '<sha>→<destino>'). No agregado do repo conta
// como 'pulled' (a working tree avançou).
export interface BranchPullOutcome {
  branch: string
  status: 'pulled' | 'up-to-date' | 'skipped' | 'error' | 'reattached'
  detail?: string
  behind?: number
}

// Resultado por-repo de um pull-all/pull-one (Fase 2 do repo-sync). Cada pull faz
// um `fetch origin --prune` incondicional (refresca todos os remote-tracking
// refs) e depois tenta o fast-forward de até DUAS branches — a atual (checkout,
// via `pull`) e a default (via `fetch origin def:def`, sem checkout, quando
// diverge da atual) — detalhadas em `branches`. O fetch só aparece em `branches`
// quando FALHA (entrada 'origin'). `status`/`detail` no topo são o AGREGADO
// (deriveOverallStatus em repo-pull.ts), preservado pra não quebrar a agregação
// de toasts existente em git.ts. 'skipped' carrega o motivo em detail
// ('dirty' | 'diverged' | 'untracked-collision' |
// 'checked-out-elsewhere[-dirty|-diverged|-untracked-collision]' | 'sem .git'); 'pulled' = algo
// avançou; 'up-to-date' = tudo já em dia; 'error' = alguma unidade falhou.
export interface PullRepoResult {
  repoId: string
  label: string
  path: string
  status: 'pulled' | 'up-to-date' | 'skipped' | 'error'
  detail?: string
  branches?: BranchPullOutcome[]
}

// Recorte por-repo da ÚLTIMA run persistida em repo_pull_runs, pra UI mostrar
// "quanto este repo está atrás" sem reprocessar git. `behind` = o maior atraso
// entre as branches do repo (a que mais dói é a que ficou mais pra trás);
// ausente quando nenhuma branch reportou atraso (ex.: fetch falhou). `reason` =
// o `detail` DESSA branch ('dirty' | 'diverged' | 'untracked-collision' |
// 'checked-out-elsewhere*' | ...)
// — é o que explica por que o atraso não zerou.
export interface RepoPullStatus {
  repoId: string
  status: PullRepoResult['status']
  behind?: number
  reason?: string
}

export interface LastPullRun {
  finishedAt: number
  trigger: 'auto' | 'manual'
  repos: RepoPullStatus[]
}

// ---- Grafo de dependências entre repos (multi-repo orchestration) ----

export type RepoDependencyKind =
  | 'calls-api'
  | 'shares-types'
  | 'depends-on'
  | 'deploys-to'
  | 'work-hub'
  | 'infra'
  | 'monorepo'
  | 'documents'
  | 'custom'

export interface RepoDependency {
  id: string
  fromRepoId: string
  toRepoId: string
  kind: RepoDependencyKind
  label: string | null
  createdAt: number
}

export interface CreateRepoDependencyInput {
  fromRepoId: string
  toRepoId: string
  kind: RepoDependencyKind
  label?: string | null
}

export interface UpdateRepoDependencyInput {
  id: string
  kind?: RepoDependencyKind
  label?: string | null
}

// Marca/desmarca um repo como hub na vista de arquitetura.
export interface SetRepoHubInput {
  repoId: string
  isHub: boolean
}

// Conecta um repo-hub a todos os outros repos do escopo (projeto, ou global se
// projectId ausente) com o kind dado. Idempotente.
export interface ConnectHubToAllInput {
  hubRepoId: string
  kind: RepoDependencyKind
  projectId?: string
}

// ---- Handoffs cross-repo (multi-repo orchestration) ----
//
// Uma sessão-mãe (Claude) pede pra abrir uma sessão-filha noutro repo com um
// prompt estruturado; a filha é despachada direto (sem gate humano, salvo a pref
// handoffs.requireApproval) e reporta um resumo de volta.
// status app-level: pending → approved → running → done | rejected | failed.
// needs_input é um estado VIVO (não-terminal) DENTRO de running: a filha
// levantou uma pergunta (handoff_ask) e aguarda a mãe responder (handoff_message,
// que a faz voltar pra running). Transições extras:
//   running ⇄ needs_input  (handoff_ask / handoff_message).
// SÓ a resposta da mãe encerra a pergunta. handoff_progress durante needs_input
// grava o passo mas PRESERVA pergunta e status — antes ele zerava
// pending_question, e 33% das perguntas morriam assim sem a mãe nunca ver.
// needs_input conta como in-flight (dedup/reconciliação) — NÃO é terminal.
//
// 'interrupted' é um estado RECUPERÁVEL: a sessão-filha morreu (PTY exit no boot
// ou na reconciliação periódica) SEM ter reportado erro real. Distinto de
// 'failed' (a filha reportou um erro de tarefa). NÃO conta como ativo (libera o
// dedup) mas permanece visível/listável e pode ser RETOMADO (re-spawn da
// filha → markRunning de volta pra running). A reconciliação (failIfRunning,
// reconcileStuck, boot sweep) passa a marcar 'interrupted' em vez de 'failed'.
export type HandoffStatus =
  | 'pending'
  | 'approved'
  | 'running'
  | 'needs_input'
  | 'done'
  | 'rejected'
  | 'failed'
  | 'interrupted'

// Modo de permissão com que a sessão-filha sobe:
//  'plan'        → read-only (--permission-mode plan): explora mas não edita.
//  'auto-edits'  → autônomo (--permission-mode acceptEdits) + denylist destrutivo.
//  'interactive' → comportamento legado (pergunta cada ação).
export type HandoffMode = 'plan' | 'auto-edits' | 'interactive'

// Feedback humano sobre a utilidade de um handoff concluído (instrumentação
// Fase 2): foi 'useful' (acertou), 'wrong' (errou o alvo) ou 'partial' (ajudou
// em parte). NULL = ainda sem avaliação.
export type HandoffOutcome = 'useful' | 'wrong' | 'partial'

export interface Handoff {
  id: string
  // NULLABLE: a MCP tool pode não saber o id da própria sessão.
  motherSessionId: string | null
  targetRepoId: string
  // Label do repo-alvo, resolvido via LEFT JOIN repos em list/get (null se o repo
  // foi removido). Evita um fetch extra de spawnContext no inbox/dialog.
  targetRepoLabel: string | null
  // NULLABLE: a sessão-filha só é criada na aprovação (wave posterior).
  childSessionId: string | null
  featureId: string | null
  task: string
  // Extras passados pela mãe (JSON serializado).
  contextJson: string | null
  composedPrompt: string
  status: HandoffStatus
  // Modo de permissão da filha (default 'interactive' p/ handoffs legados).
  mode: HandoffMode
  // Progresso não-terminal reportado pela filha via handoff_progress. NÃO implica
  // conclusão — done só vem de handoff_report.
  currentStep: string | null
  stepUpdatedAt: number | null
  // Pergunta aberta levantada pela filha via handoff_ask. Não-null ⇒ status
  // 'needs_input', aguardando a mãe responder (handoff_message limpa e retoma).
  pendingQuestion: string | null
  questionAskedAt: number | null
  summary: string | null
  error: string | null
  createdAt: number
  updatedAt: number
  // Instrumentação (Fase 2). consumedAt: quando a mãe consumiu o resultado (leu o
  // done via handoff_result); NULL = nunca consumido. fromRepoId: repo de ORIGEM
  // (a mãe que delegou); NULL para handoffs legados/sem origem. outcome: feedback
  // humano sobre a utilidade; NULL = sem avaliação.
  consumedAt: number | null
  fromRepoId: string | null
  outcome: HandoffOutcome | null
  // Dispensa manual no Crew Dock: quando o humano tirou o card de vista. NÃO é
  // desfecho — `status` segue intocado (a filha pode até continuar viva). NULL =
  // nunca dispensado.
  dismissedAt: number | null
  // Passagem de bastão: sessions.id da filha que a atual substituiu (a antecessora
  // segue viva até o humano encerrar). NULL = nunca houve bastão neste handoff.
  predecessorSessionId: string | null
  // O usuário encerrou a filha de propósito (X da aba / Encerrar). NÃO desvincula
  // nem é desfecho: a filha segue ligada à mãe e retomável; retomar limpa a marca.
  // NULL = nunca encerrada pelo usuário (ou já retomada).
  endedByUserAt: number | null
  // DERIVADO (não é coluna): a filha concluiu (done) e a sessão dela saiu pela
  // hibernação (sessions.hibernated_at). Dormindo: segue vinculada, sem processo,
  // e volta por "Acordar" ou quando a mãe chama (handoff_message).
  childAsleep: boolean
  // DERIVADO (não é coluna): este handoff interrompido pode ser retomado via
  // `claude --resume`? Só é true com status 'interrupted', filha atrelada e o
  // transcript dela ainda no disco — o mesmo gate do handoffs:is-resumable, agora
  // servido junto da lista pra o dock decidir quem fica sem um IPC por card.
  resumable: boolean
}

// Resposta de handoffs:wake-child: o handoff como ficou e o sessions.id da PTY
// que agora roda a filha (linha nova do relance, ou a que já estava viva).
export interface WokenHandoffChild {
  handoff: Handoff
  sessionId: string
}

// Resolve o repo-alvo de um handoff + metadados do projeto, pra UI poder spawnar
// a sessão-filha via openSession.
export interface HandoffSpawnContext {
  repo: Repo
  projectName: string
  projectIcon: string | null
  projectColor: string | null
  // Alias da filha (`<nome>-<escopo>`, ex.: 'mauricio-auth-refactor'), resolvido
  // no MAIN contra as sessões vivas. Vira o `-n <name>` do spawn e, por tabela, o
  // endereço do SendMessage. Só usado no caminho com gate humano ligado — no
  // caminho normal o main gera e spawna sozinho.
  alias: string
}

export interface CreateHandoffInput {
  // Id pré-gerado (opcional): a MCP gera o id ANTES de compor o prompt, pois o
  // prompt embute o handoffId pra a filha reportar de volta. Se omitido, o store
  // gera um.
  id?: string
  motherSessionId?: string | null
  targetRepoId: string
  // Repo de ORIGEM (a mãe que delegou). Persistido pra instrumentação cross-repo
  // (de onde→pra onde). Opcional: a MCP pode não ter o fromRepo resolvido.
  fromRepoId?: string | null
  featureId?: string | null
  task: string
  contextJson?: string | null
  composedPrompt: string
  // Modo de permissão da filha; omitido = 'interactive'.
  mode?: HandoffMode
  // Omitido = 'pending' (espera o gate). 'approved' = um humano já decidiu (criação
  // manual, adoção): nasce fora do loop de auto-aprovação, que spawnaria uma 2ª filha.
  status?: 'pending' | 'approved'
  // cwd já decidido por quem cria (worktree automático da filha). Omitido = o
  // store resolve (worktree da feature, senão a raiz do repo).
  workDir?: string | null
}

// ---- Passagem de bastão (baton) ----

//
// Quando o contexto de uma sessão enche, o trabalho continua numa sessão LIMPA
// que recebe o briefing destilado da antecessora. A antecessora NÃO é encerrada —
// quem a encerra é o humano, quando quiser.

export interface SessionHistoryIdentity {
  provider?: AgentProviderId
  // An intermediate session can lead its own team and still be a child.
  isMother?: boolean
  isChild?: boolean
  motherTitle?: string | null
}

export interface CodexHistoryItem extends SessionHistoryIdentity {
  sessionId: string
  title: string
  project: string | null
  startedAt: number
  available: boolean
}

export interface DistillBatonInput {
  localOnly?: boolean
  ccSessionId?: string
  codexSessionId?: string
  // Contexto que o humano acrescenta antes de destilar; prevalece sobre o inferido
  // do transcript.
  note?: string
}

export interface PassBatonInput {
  provider?: AgentProviderId
  // Codex has no Claude transcript id. Resolve its internal session instead.
  ccSessionId?: string
  codexSessionId?: string
  // Briefing já destilado E editado/aprovado pelo humano — o main não destila de
  // novo (isso descartaria a edição dele).
  briefing: string
  // Instrução extra do humano para o primeiro turno da sucessora.
  task?: string
  cols?: number
  rows?: number
}

export interface PassBatonResult {
  session: Session
  // Handoff cujo papel a sucessora herdou; null = a antecessora não era filha de
  // handoff e a sucessora nasce solta.
  handoff: Handoff | null
  // Apelido (endereço de peer) com que a sucessora subiu; null quando não há herança.
  alias: string | null
  // true = o apelido da antecessora seguia ocupado (ela continua viva) e a sucessora
  // subiu com OUTRO endereço.
  aliasChanged: boolean
  // Antecessora era MÃE: quantos handoffs passaram a responder à sucessora (0 =
  // não era mãe). Com > 0, `alias` é o endereço novo da mãe.
  relinkedChildren?: number
}

// Broadcast 'baton:children-missed': filhas que NÃO receberam a nota da nova mãe
// (guard recusou por menu aberto, ou a filha não estava rodando). Elas seguem
// escrevendo para a antecessora, que continua viva.
export interface BatonChildrenMissed {
  alias: string
  previousAlias: string | null
  missed: Array<{
    handoffId: string
    childAlias: string | null
    reason: 'child-not-running' | 'inject-refused'
  }>
}

// Criação MANUAL de sessão-filha pelo diálogo de nova sessão — o caminho sem
// sessão-mãe pedindo por MCP. O renderer manda o mínimo; o main compõe o briefing
// e resolve o apelido.
export interface CreateManualHandoffInput {
  repoId: string
  // Mãe escolhida explicitamente no picker (sessions.id interno).
  motherSessionId: string
  task: string
  featureId?: string
  mode?: HandoffMode
  // Presente = SUBSTITUI a filha que escreve no mesmo diretório de trabalho (uma
  // só por diretório, migration 057); o motivo vai pra trilha. Ausente: diretório
  // ocupado recusa com erro. Filha em mode 'plan' não disputa a posse.
  forceReason?: string
}

// Handoff recém-criado + apelido já resolvido. O alias NÃO vive no registro do
// handoff: ele só se fixa (em sessions.title) quando a filha sobe — e quem sobe a
// filha, neste caminho, é o renderer.
export interface ManualHandoffCreated {
  handoff: Handoff
  alias: string
}

// ---- Adoção de sessão já aberta ----
//
// "Esta sessão é filha de X": a sessão que já está numa aba passa a viver no
// painel da equipe. Ser filha endereçável depende de flags fixadas no EXEC do
// processo (o `-n <alias>` e o accept-inbound do cross-session), então adotar
// RELANÇA a sessão por --resume — o histórico volta, o turno em andamento não.
export interface AdoptSessionInput {
  // Sessão a adotar (sessions.id interno).
  sessionId: string
  // Mãe escolhida explicitamente no picker (sessions.id interno).
  motherSessionId: string
  // Escopo combinado — é dele que sai o apelido, o endereço do peer.
  task: string
  featureId?: string
  mode?: HandoffMode
}

export interface ChildLinkInfo {
  state: ChildLinkState
  handoff: Handoff | null
  // Re-vincular REINICIA a sessão: ela está viva, mas foi retomada como sessão
  // comum (sem apelido nem canal de entrada), e só o relance devolve os dois.
  relinkRestarts: boolean
}

export interface AdoptedSession {
  handoff: Handoff
  alias: string
  // sessions.id da sessão RELANÇADA: o --resume cria um registro novo, e é ele
  // que o handoff passa a apontar.
  childSessionId: string
}

// Pasta que existe fisicamente dentro do vault de um projeto mas ainda não foi
// registrada como repo. Surge quando o usuário clona/cria a pasta por fora do app.
export interface UntrackedFolder {
  name: string
  path: string
}

export interface FsEntry {
  name: string
  path: string
  isDir: boolean
}

export interface FsFile {
  path: string
  content: string
}

// CLI de agente que roda a sessão (migration 050).
export type AgentProviderId = 'claude' | 'codex'

export interface Session {
  codexNative?: boolean
  id: string
  // null = sessão avulsa (sem repo), rodando no scratch dir.
  repoId: string | null
  ccSessionId: string | null
  title: string | null
  // Origem do title: 'manual' (rename do usuário) tem precedência sobre o nome
  // automático do Claude Code na exibição; null/'auto' segue a precedência antiga.
  titleSource: 'manual' | 'auto' | null
  paneId: string | null
  status: 'running' | 'exited' | 'crashed' | 'closed_by_user'
  startedAt: number
  endedAt: number | null
  // Opcional: linhas lidas por SELECT parcial (e fixtures do renderer) não o trazem.
  provider?: AgentProviderId
}

export interface CreateProjectInput {
  name: string
  color?: string | null
  icon?: string | null
  vaultPath?: string | null
}

export interface CreateRepoInput {
  projectId: string
  label: string
  path: string
  role?: string | null
  linkKind?: LinkKind
  source?: string | null
}

export interface UpdateProjectInput {
  id: string
  name?: string
  color?: string | null
  icon?: string | null
  vaultPath?: string | null
}

export interface UpdateRepoInput {
  id: string
  label?: string
  role?: string | null
}

export interface ReorderReposInput {
  projectId: string
  repoIds: string[]
}

// Nível de esforço de raciocínio (--effort). Espelha a whitelist do main.
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// Modelo do advisor tool (--advisor <model>): segunda opinião de um modelo mais
// forte em pontos-chave da sessão. Experimental — só funciona na Anthropic API
// direta (não Bedrock/Vertex/Foundry). Espelha a whitelist do main.
export type AdvisorModel = 'opus' | 'sonnet' | 'fable'

// Modo de permissão da sessão (--permission-mode). Espelha EXATAMENTE os choices
// da CLI claude: default (pergunta tudo), plan (read-only), acceptEdits (edita
// sem perguntar), auto, bypassPermissions (pula tudo), dontAsk. Validado contra
// whitelist no main; os modos autônomos recebem o denylist destrutivo no spawn.
export type PermissionMode =
  'default' | 'plan' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'dontAsk'

export interface SpawnSessionInput {
  codexNative?: boolean
  codexEffort?: string
  // One launch only. Never saved as a default or copied to a resumed thread.
  codexAutoReview?: boolean
  // Ausente/null = sessão avulsa: cwd vira o scratch dir (pref scratch_dir).
  repoId?: string | null
  name?: string
  featureId?: string
  // Comando inicial injetado no REPL do claude após o spawn (ex.: '/review' ou
  // o nome de uma skill). Escrito no PTY no primeiro `data` da sessão, não como
  // flag de CLI — slash commands são input interativo do REPL.
  initialCommand?: string
  // Prompt inicial entregue como POSICIONAL no comando de spawn (`claude "<prompt>"`),
  // não injetado no PTY. Em modo interativo o claude auto-submete esse posicional e
  // roda o 1º turno — caminho confiável pro handoff em background (a colagem no PTY
  // é descartada quando ninguém dá resize no TUI). Distinto de initialCommand.
  initialPrompt?: string
  // Modelo inicial da sessão (alias do registro canônico em shared/models.ts:
  // 'fable' | 'opus' | 'sonnet' | 'haiku' | 'opusplan'). 'opusplan' é roteamento
  // híbrido nativo da CLI: Opus no plan mode, troca pra Sonnet ao sair pra
  // execução — não é model id de API e nunca aparece em transcripts. Validado
  // contra whitelist no main e anexado ao spawn como `--model <alias>`.
  // Ausente = default do claude.
  model?: string
  // Nível de esforço inicial passado como `--effort <level>`. Validado contra
  // whitelist no main. Ausente = default do claude.
  effort?: EffortLevel
  // Modelo do advisor tool (--advisor <model>), ligando a segunda opinião em
  // pontos-chave da sessão. Validado contra whitelist no main. Ausente/undefined
  // = advisor desligado (sem flag). Experimental — só Anthropic API direta.
  advisorModel?: AdvisorModel
  // Texto de system-prompt a ANEXAR via --append-system-prompt-file (arquivo
  // temp). Usado pelo fluxo de handoff pra entregar o prompt multi-linha íntegro
  // (em vez de injetá-lo no REPL, onde os \n viram Enter). Se também houver
  // featureId, os dois conteúdos são concatenados num único arquivo.
  systemPromptText?: string
  // Modo de permissão inicial passado como `--permission-mode <mode>`. Validado
  // contra whitelist no main. Ausente = default do claude (pergunta tudo).
  permissionMode?: PermissionMode
  // Ferramentas a NEGAR via `--disallowedTools <specs...>` (ex.: 'Bash(rm:*)').
  // Denylist destrutivo do handoff auto-edits. Cada spec é validado/escapado.
  disallowedTools?: string[]
  // CLI de agente da sessão. Ausente = 'claude'. 'codex' usa o status
  // da PTY e tem histórico próprio. Filha autônoma só em plan.
  provider?: AgentProviderId
  // Marca o spawn como sessão-filha de handoff. Efeitos (decididos no MAIN, não
  // aqui — o renderer não consegue injetar settings arbitrários):
  //  1. `--settings '{"crossSessionInbound":"accept"}'` POR filha, pra ela receber
  //     SendMessage do orquestrador (sem isso a mensagem fica `held` em silêncio);
  //  2. `name` espelhado em sessions.title com title_source='manual' — o alias é o
  //     ENDEREÇO do peer e o rename automático do Claude Code não pode sobrescrevê-lo.
  handoffChild?: boolean
  // Handoff da filha: o cwd vem do work_dir gravado no create (a chave da posse),
  // não do worktree recalculado no spawn.
  handoffId?: string
  cols?: number
  rows?: number
}

export type FeatureStatus = 'pending' | 'in-progress' | 'blocked' | 'done' | 'paused'
export type FeatureSynthMode = 'auto' | 'manual' | 'threshold'
// 'manual' = criada pelo usuário; 'auto' = auto-criada pela resolução de sessões.
// Rascunho oculto = origin='auto' E 0 session records (derivado, sem flag mutável).
export type FeatureOrigin = 'manual' | 'auto'

export interface FeatureRepoLink {
  repoId: string
  branch: string | null
  worktreePath: string | null
}

// Índice (campos do frontmatter) + o corpo Markdown. O `.md` é a fonte de
// verdade do corpo; o SQLite re-deriva os campos do frontmatter via watcher.
export interface Feature {
  id: string
  projectId: string
  slug: string
  title: string
  status: FeatureStatus
  objective: string | null
  docPath: string
  synthMode: FeatureSynthMode
  model: string | null
  repos: FeatureRepoLink[]
  // Vive só no SQLite (como archivedAt) — não vai pro frontmatter do `.md`.
  origin: FeatureOrigin
  // COUNT de feature_links da feature (0 = "sem OKR"). Onda 0: dado que não
  // existia em nenhuma projeção — causa raiz da sub-linkagem.
  objectiveLinkCount: number
  // Estampada quando o repo da sessão é o próprio claude-manager (Onda 3 —
  // separação app-dev). Vive só no SQLite, mesmo padrão de origin.
  isAppDev: boolean
  // Foco da parede (migration 043). OPCIONAIS no tipo porque projeções antigas
  // (overview-store) e mocks não os preenchem — o store SEMPRE preenche, então
  // a UI pode ler `pinned === true` / `focusRank ?? null` sem defensiva.
  pinned?: boolean
  /** Posição manual na parede; null/ausente = ordena por atividade, como antes. */
  focusRank?: number | null
  /** Candidato a duplicata (features.duplicate_of); null = sem suspeita. */
  duplicateOf?: string | null
  /** Afinidade 0..1 que gerou a suspeita. */
  duplicateScore?: number | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  archivedAt: number | null
  // Corpo Markdown do `.md` (sem o frontmatter). Preenchido em `get`; ausente em `list`.
  body?: string
}

// Feature do índice + stats de atividade real. Usado pelo board e pela
// listagem (ordenação/badges); sem corpo, igual a list().
export interface FeatureWithStats extends Feature {
  sessionCount: number
  // Registros em feature_session_records (0 = "sem registros").
  recordCount: number
  // session_at do registro mais recente; null sem registros. A listagem ordena
  // por COALESCE(lastRecordAt, updatedAt) DESC (atividade real > metadado).
  lastRecordAt: number | null
}

// ---- Foco da parede de features (Fase 4) ----

export interface FeatureFocus {
  featureId: string
  pinned: boolean
  focusRank: number | null
}

// Patch parcial: campo ausente fica como está (o botão de pin não conhece o
// rank; o arrasto não mexe no pin).
export interface SetFeatureFocusInput {
  featureId: string
  pinned?: boolean
  focusRank?: number | null
}

// Suspeita de duplicata JÁ RESOLVIDA pro consumo da UI: o título do candidato
// vem junto porque a issue só carrega texto, e a ação ("mesclar") precisa do id.
export interface FeatureDuplicateSuspect {
  candidateId: string
  title: string | null
  score: number | null
}

export interface MergeFeatureDuplicateInput {
  /** O rascunho suspeito — é ARQUIVADO, nunca apagado. */
  sourceId: string
  /** A feature que absorve sessões, registros e repos. */
  targetId: string
}

export interface FeatureListStatsOpts {
  includeArchived?: boolean
  includeDrafts?: boolean
}

export interface CreateFeatureInput {
  projectId: string
  title: string
  objective?: string | null
  status?: FeatureStatus
  synthMode?: FeatureSynthMode
  model?: string | null
  repos?: FeatureRepoLink[]
  // Default 'manual'. A resolução automática de sessões passa 'auto' (rascunho
  // oculto até a feature ganhar o 1º session record).
  origin?: FeatureOrigin
  // Default false. resolveFeature passa true quando a sessão roda no repo do
  // próprio claude-manager (Onda 3 — separação app-dev).
  isAppDev?: boolean
  // Seções iniciais do corpo (preenchem o esqueleto de headings).
  overview?: string
  businessRules?: string
  approach?: string
}

export interface UpdateFeatureInput {
  id: string
  title?: string
  status?: FeatureStatus
  objective?: string | null
  synthMode?: FeatureSynthMode
  model?: string | null
}

// Painel da feature / MCP feature_update: troca só uma seção do doc `.md`.
// `section` é um heading de FEATURE_SECTIONS (shared/feature-sections.ts).
export interface UpdateFeatureSectionInput {
  featureId: string
  section: string
  markdown: string
}

// "Fixar na feature": anexa o texto às notas fixadas da feature.
export interface AppendFeatureFixedNoteInput {
  featureId: string
  text: string
}

export interface SetFeatureReposInput {
  id: string
  repos: FeatureRepoLink[]
}

export interface FeatureGroup {
  projectId: string
  features: Feature[]
}

// Emitido quando a síntese autônoma (fase 8) falha (timeout, exit≠0, output
// inválido). O `.md` não é tocado nesse caso; o evento só informa a UI.
export interface FeatureSynthError {
  featureId: string
  message: string
  at: number
}

// Resultado do backfill retroativo (reprocessamento de sessões já encerradas).
export interface FeatureBackfillResult {
  created: number
  linked: number
  skipped: number
}

// ---- Loop da feature: pulso, ledger e métricas (migration 042) ----
//
// Camada de persistência do módulo puro `shared/feature-loop.ts`: aqui ficam as
// entidades como saem do SQLite (camelCase mapeando as colunas snake_case);
// lá ficam as DERIVAÇÕES (liveness, issues, tom). Nada de `liveness` é gravado.

export interface FeaturePulse {
  id: string
  featureId: string
  body: string
  source: PulseSource
  sessionId: string | null
  createdAt: number
}

export interface SetPulseInput {
  featureId: string
  body: string
  source?: PulseSource
  sessionId?: string | null
}

export interface FeatureLedgerEntry {
  featureId: string
  entryId: string
  kind: string | null
  title: string
  body: string | null
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

// Upsert "as-of": é o estado COMPLETO da entrada agora, não um patch. Campo
// omitido não é "mantém o anterior" — em particular, `body` ausente/vazio
// arquiva a entrada (o "corpo vazio apaga" do modelo).
export interface AppendLedgerInput {
  featureId: string
  entryId: string
  title?: string
  kind?: string | null
  body?: string | null
}

export interface ListLedgerOpts {
  includeArchived?: boolean
  limit?: number
}

export interface FeatureMetricColumn {
  featureId: string
  columnKey: string
  label: string | null
  unit: string | null
  target: number | null
  floor: number | null
  baseline: number | null
  direction: ProgressDirection | null
  isHeadline: boolean
  alarm: boolean
}

export interface DeclareMetricInput {
  featureId: string
  columnKey: string
  label?: string | null
  unit?: string | null
  target?: number | null
  floor?: number | null
  baseline?: number | null
  direction?: ProgressDirection | null
  isHeadline?: boolean
  alarm?: boolean
}

export interface FeatureMetricPoint {
  id: string
  featureId: string
  columnKey: string
  at: number
  value: number | null
  note: string | null
}

export interface RecordMetricPointInput {
  featureId: string
  columnKey: string
  at: number
  value: number | null
  note?: string | null
}

// Coluna + série, com o tom do ponto mais recente já resolvido por
// `metricTone` (a UI não recalcula regra de negócio).
export interface FeatureMetricSeries {
  column: FeatureMetricColumn
  points: FeatureMetricPoint[]
  latest: FeatureMetricPoint | null
  tone: MetricTone
}

// Tudo que a UI do loop precisa numa leitura só. `liveness`/`issues` são
// derivados na hora (nunca lidos de coluna).
export interface FeatureLoopSnapshot {
  featureId: string
  pulse: FeaturePulse | null
  liveness: Liveness
  issues: LoopIssue[]
  ledger: FeatureLedgerEntry[]
  metrics: FeatureMetricSeries[]
  lastActivityAt: number
  // Foco (Fase 4): vem no snapshot pra a tela da feature não precisar de uma
  // segunda chamada só pra saber se o card está fixado.
  pinned: boolean
  focusRank: number | null
  /**
   * O candidato por trás da issue `duplicate_suspect` (null quando não há).
   * A issue só carrega mensagem; a AÇÃO de mesclar precisa do id — é aqui.
   */
  duplicateSuspect: FeatureDuplicateSuspect | null
}

// ---- Vínculos Feature → Objetivo/KR (Fase 3) ----

export type FeatureLinkTargetType = 'objective' | 'key_result'

// Vínculo polimórfico feature → objetivo/KR (sem FK real em targetId, espelho
// de TaskLink). Alimenta o rollup de objetivos/KRs auto_rollup.
export interface FeatureObjectiveLink {
  targetType: FeatureLinkTargetType
  targetId: string
}

export interface SetFeatureObjectiveLinksInput {
  featureId: string
  links: FeatureObjectiveLink[]
}

// Projeção enxuta de uma feature vinculada, pronta pra UI de Objetivos.
// progress = % de tarefas done da feature (ou 100 se status done sem tarefas;
// null = indeterminado, fica fora do rollup do pai).
export interface LinkedFeatureSummary {
  id: string
  title: string
  status: FeatureStatus
  progress: number | null
  // Feature arquivada depois de vinculada (Onda 1): sai do rollup (já era o
  // caso), mas continua aparecendo aqui sinalizada como "órfã de contexto" em
  // vez de sumir em silêncio da lista.
  archived: boolean
}

// ---- Objetivos / Key Results (camada genérica de OKRs, Fase 1) ----

export type ObjectiveKind = 'okr' | 'personal_goal' | 'project' | 'custom'
export type ObjectiveStatus = 'active' | 'paused' | 'done' | 'archived'
export type KeyResultStatus = 'active' | 'paused' | 'done' | 'cancelled'
export type ProgressMode = 'auto_rollup' | 'metric' | 'manual'
export type ProgressDirection = 'increase' | 'decrease' | 'maintain'

// Persistência SQLite-only (sem espelho .md). tags são strings opacas (JSON na
// coluna); progresso NÃO é persistido — calculado via shared/progress.ts.
export interface Objective {
  id: string
  title: string
  description: string | null
  kind: ObjectiveKind
  status: ObjectiveStatus
  period: string | null
  startDate: number | null
  endDate: number | null
  parentObjectiveId: string | null
  priority: 'low' | 'medium' | 'high' | null
  owner: string | null
  tags: string[]
  progressMode: ProgressMode
  // Escala 0–100 (null = indeterminado).
  progressManual: number | null
  baseline: number | null
  current: number | null
  target: number | null
  unit: string | null
  direction: ProgressDirection | null
  createdAt: number
  updatedAt: number
  completedAt: number | null
  archivedAt: number | null
}

export interface KeyResult {
  id: string
  objectiveId: string
  title: string
  owner: string | null
  status: KeyResultStatus
  // Peso no rollup do objetivo (default 1 quando null).
  weight: number | null
  progressMode: ProgressMode
  progressManual: number | null
  baseline: number | null
  current: number | null
  target: number | null
  unit: string | null
  direction: ProgressDirection | null
  createdAt: number
  updatedAt: number
}

// Objective enriquecido com o progresso calculado (0–100; null = indeterminado,
// a UI mostra "—").
export interface ObjectiveWithProgress extends Objective {
  progress: number | null
}

// Detalhe: objetivo + KRs (cada um com seu progresso calculado) + features
// vinculadas (Fase 3) — no nível do objetivo e por KR.
export interface ObjectiveDetail extends ObjectiveWithProgress {
  keyResults: Array<
    KeyResult & {
      progress: number | null
      linkedFeatures: LinkedFeatureSummary[]
    }
  >
  linkedFeatures: LinkedFeatureSummary[]
}

export interface CreateObjectiveInput {
  title: string
  description?: string | null
  kind: ObjectiveKind
  status?: ObjectiveStatus
  period?: string | null
  startDate?: number | null
  endDate?: number | null
  parentObjectiveId?: string | null
  priority?: 'low' | 'medium' | 'high' | null
  owner?: string | null
  tags?: string[]
  progressMode?: ProgressMode
  progressManual?: number | null
  baseline?: number | null
  current?: number | null
  target?: number | null
  unit?: string | null
  direction?: ProgressDirection | null
}

export interface UpdateObjectiveInput {
  id: string
  title?: string
  description?: string | null
  kind?: ObjectiveKind
  status?: ObjectiveStatus
  period?: string | null
  startDate?: number | null
  endDate?: number | null
  parentObjectiveId?: string | null
  priority?: 'low' | 'medium' | 'high' | null
  owner?: string | null
  tags?: string[]
  progressMode?: ProgressMode
  progressManual?: number | null
  baseline?: number | null
  current?: number | null
  target?: number | null
  unit?: string | null
  direction?: ProgressDirection | null
}

export interface CreateKeyResultInput {
  objectiveId: string
  title: string
  owner?: string | null
  status?: KeyResultStatus
  weight?: number | null
  progressMode?: ProgressMode
  progressManual?: number | null
  baseline?: number | null
  current?: number | null
  target?: number | null
  unit?: string | null
  direction?: ProgressDirection | null
}

export interface UpdateKeyResultInput {
  id: string
  title?: string
  owner?: string | null
  status?: KeyResultStatus
  weight?: number | null
  progressMode?: ProgressMode
  progressManual?: number | null
  baseline?: number | null
  current?: number | null
  target?: number | null
  unit?: string | null
  direction?: ProgressDirection | null
}

export interface ObjectiveListFilter {
  kind?: ObjectiveKind
  status?: ObjectiveStatus
  tags?: string[]
  search?: string
}

// ---- Tarefas (Fase 2) ----

export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done' | 'cancelled'
export type TaskPriority = 'low' | 'medium' | 'high'
export type TaskParentType = 'objective' | 'key_result' | 'feature'
// 'manual' = criada pelo usuário (IPC); 'auto' = criada via MCP tool task_create
// (chamada por uma sessão Claude Code). Mesmo padrão de FeatureOrigin.
export type TaskOrigin = 'manual' | 'auto'

// Vínculo polimórfico tarefa → parent (sem FK real em parentId; tarefa
// standalone = sem vínculos). Alimenta o rollup de KRs/objetivos auto_rollup.
export interface TaskLink {
  parentType: TaskParentType
  parentId: string
}

// Persistência SQLite-only (mesmo padrão de Objective): tags são strings
// opacas (JSON na coluna); position REAL p/ ordenação manual.
export interface Task {
  id: string
  title: string
  description: string | null
  status: TaskStatus
  priority: TaskPriority | null
  dueDate: number | null
  startedAt: number | null
  completedAt: number | null
  tags: string[]
  notes: string | null
  position: number
  links: TaskLink[]
  origin: TaskOrigin
  // Sessão MCP que criou a task (quando conhecida). O server MCP hoje é
  // stateless/compartilhado (electron/main/services/mcp/server.ts) — sem
  // identificação de sessão por request — então fica null por enquanto.
  sourceSessionId: string | null
  createdAt: number
  updatedAt: number
}

export interface CreateTaskInput {
  title: string
  description?: string | null
  status?: TaskStatus
  priority?: TaskPriority | null
  dueDate?: number | null
  tags?: string[]
  notes?: string | null
  position?: number
  links?: TaskLink[]
  // Default 'manual'. O handler MCP de task_create passa 'auto'.
  origin?: TaskOrigin
  sourceSessionId?: string | null
}

export interface UpdateTaskInput {
  id: string
  title?: string
  description?: string | null
  status?: TaskStatus
  priority?: TaskPriority | null
  dueDate?: number | null
  tags?: string[]
  notes?: string | null
  position?: number
}

export interface TaskListFilter {
  status?: TaskStatus
  priority?: TaskPriority
  tag?: string
  search?: string
  parentType?: TaskParentType
  parentId?: string
}

// ---- Dashboard / visão hierárquica (Fase 4) ----

// Projeção enxuta de tarefa pros nós da árvore do dashboard.
export interface OverviewTaskSummary {
  id: string
  title: string
  status: TaskStatus
  priority: TaskPriority | null
  dueDate: number | null
}

// Mesmo shape de LinkedFeatureSummary — alias nomeado pro contexto do overview.
export type OverviewFeatureSummary = LinkedFeatureSummary

export interface OverviewKeyResultNode {
  keyResult: KeyResult
  progress: number | null
  tasks: OverviewTaskSummary[]
  linkedFeatures: OverviewFeatureSummary[]
}

export interface OverviewObjectiveNode {
  objective: Objective
  progress: number | null
  keyResults: OverviewKeyResultNode[]
  // Tarefas vinculadas direto ao objetivo (sem passar por KR).
  directTasks: OverviewTaskSummary[]
  linkedFeatures: OverviewFeatureSummary[]
  // Sub-objetivos via parent_objective_id.
  children: OverviewObjectiveNode[]
}

// Referência resolvida (com título do pai) de uma tarefa pendente, p/ exibição.
export interface OverviewTaskParentRef {
  type: TaskParentType
  id: string
  title: string
}

// Tarefa pendente (todo|in_progress|blocked) com os parents resolvidos.
export type OverviewPendingTask = Task & { parents: OverviewTaskParentRef[] }

export interface OverviewCounts {
  activeObjectives: number
  pendingTasks: number
  // dueToday = due_date dentro do dia local corrente; overdue = antes do
  // começo do dia local (ambos só sobre tarefas pendentes).
  dueToday: number
  overdue: number
}

// Feature em andamento com a atividade real de sessões (card da Home):
// lastSessionAt = MAX(COALESCE(ended_at, started_at)) das sessions com
// feature_id apontando pra ela; null = nenhuma sessão linkada ainda.
export interface OverviewFeatureActivity {
  id: string
  title: string
  status: FeatureStatus
  projectId: string
  lastSessionAt: number | null
  sessionCount: number
  // COUNT de feature_links (0 = "sem OKR") — mesma projeção de Feature.objectiveLinkCount.
  objectiveLinkCount: number
}

// Payload agregado do dashboard: a árvore inteira numa chamada IPC (evita N+1
// de get/listByParent a partir do renderer).
// Saúde do acordador da mãe (handoff_wake_deliveries) numa janela de 24h.
// undelivered = não chegou e ninguém buscou por handoff_wait; missing = evento de
// handoff que deveria acordar a mãe e não deixou linha nenhuma no ledger.
export interface HandoffWakeHealth {
  windowHours: 24
  attempted: number
  delivered: number
  undelivered: number
  missing: number
  // Subconjunto de undelivered segurado por 'unparsed': a fila não reconheceu a
  // caixa de input da sessão alvo (wake da mãe ou resposta à filha).
  stuckUnparsed: number
  byOutcome: Partial<Record<string, number>>
  lastUndeliveredAt: number | null
}

// Contador consumível dos pedidos human_only (lei do fail-closed). hidden = aberto
// no banco, já visto por uma projeção, e fora da fila sem ninguém ter triado.
export interface HandoffRequestHealth {
  openHumanOnly: number
  visibleHumanOnly: number
  triagedHumanOnly: number
  hiddenHumanOnly: number
  oldestHiddenAt: number | null
  // Quando a fila foi calculada pela última vez (null = ainda não foi).
  projectedAt: number | null
}

export interface OverviewData {
  // Raízes (parent null) com status active|paused|done — archived fica fora.
  objectives: OverviewObjectiveNode[]
  // Pendentes ordenadas: prioridade (high>medium>low>null) → dueDate asc
  // (null por último) → position.
  pending: OverviewPendingTask[]
  counts: OverviewCounts
  // Features ativas (in-progress|blocked|paused, não-arquivadas) com atividade
  // de sessões, ordenadas pela última sessão (fallback updated_at) desc.
  features: OverviewFeatureActivity[]
  handoffWake: HandoffWakeHealth
  handoffRequests: HandoffRequestHealth
}

// Lazy restore: no boot as panes persistidas voltam dormindo (sem spawn), menos
// as eager. O main decide pelo estado durável (handoff ativo, pref); a pane
// ativa do layout e snapshots sem JSONL o renderer acrescenta sozinho.
export interface RestorePlan {
  mode: 'lazy' | 'eager'
  eagerCcSessionIds: string[]
}

// Pane dormindo no renderer, espelhada no main para a entrega cross-process
// (wake da mãe, send-prompt) conseguir acordá-la.
export interface DormantPaneInfo {
  ccSessionId: string
  paneId: string
  title: string | null
  repoId: string | null
}

// main → renderer: retome esta pane dormindo. Resposta por sessions:wake-result.
export interface WakeRequest {
  requestId: string
  ccSessionId: string
}

// sessionId = sessions.id da sessão retomada; null = não deu (error diz por quê).
export interface WakeResult {
  requestId: string
  sessionId: string | null
  error?: string
}

// main → renderer: o main retomou (handoffs:resume, adopt) a conversa de uma
// pane que está dormindo; a pane deve passar a mostrar esta sessão viva.
export interface DormantBecameLiveEvent {
  ccSessionId: string
  session: Session
}

// reattached = a conversa já tinha PTY viva e a guarda do main devolveu essa
// sessão; nada foi spawnado por esta chamada.
export interface ResumeSessionResult {
  session: Session
  reattached: boolean
}

export interface ResumeSessionInput {
  // null = sessão avulsa: retoma no scratch dir.
  repoId: string | null
  ccSessionId: string
  cols?: number
  rows?: number
  // Wake de uma pane hibernada. Informativo: quem decide se as flags do spawn
  // voltam é o sessions.hibernated_at no main (sobrevive a restart; isto não).
  fromHibernation?: boolean
}

export interface SessionSummary extends SessionHistoryIdentity {
  isResumable?: boolean
  /** `sessions.id` interno — chave do índice sessão → feature no renderer. */
  id: string
  ccSessionId: string
  /** Feature vinculada, quando há (vem da mesma linha, sem consulta extra). */
  featureId: string | null
  name: string | null
  // Título persistido no DB (rename manual/auto), distinto do name derivado do
  // transcript — fallback de exibição/busca quando o name é nulo.
  title: string | null
  status: 'working' | 'waiting' | 'idle' | 'ended'
  lastActivityAt: number | null
  isLive: boolean
}

/**
 * Sessão vinculada a uma feature — histórico de trabalho do painel da feature.
 * Distinto de SessionSummary (que é por repo e deriva tudo do transcript): aqui
 * o eixo é a linha do banco, porque é ela que carrega o vínculo com a feature.
 */
export interface FeatureSessionSummary {
  /** sessions.id interno (o id que o PTY manager conhece). */
  id: string
  /** session-id do Claude — é este valor que o `sessions.resume` consome. */
  ccSessionId: string | null
  repoId: string | null
  /** Título persistido (rename manual/auto) com fallback no título do transcript. */
  title: string | null
  titleSource: 'manual' | 'auto' | null
  status: 'running' | 'exited' | 'crashed' | 'closed_by_user'
  startedAt: number
  endedAt: number | null
  /** true = a PTY desta sessão está viva NESTE app agora. */
  isLive: boolean
  /** Mãe do handoff mais recente em que esta sessão é a filha (sessions.id). */
  motherSessionId?: string | null
}

/** Vínculo sessão → feature de uma linha de `sessions` (índice reverso do renderer). */
export interface SessionFeatureLink {
  /** sessions.id interno. */
  id: string
  featureId: string
  ccSessionId: string | null
}

// Legacy snapshots have no provider. Codex resumes by the last Pitwall session ID.
export type PaneSnapshot = (
  | { provider?: 'claude'; ccSessionId: string }
  | { provider: 'codex'; ccSessionId: null; codexSessionId: string }
) & {
  // null = sessão avulsa (sem repo/projeto).
  repo: Repo | null
  projectName: string | null
  projectIcon: string | null
  // Opcional: snapshots gravados antes desta feature não têm a cor (fallback null).
  projectColor?: string | null
  // Opcional: id do painel no dockview. Preservado pra que o layout salvo (que
  // referencia painéis por id) bata ao restaurar. Snapshots antigos não têm.
  paneId?: string
}

export interface WorkspaceBootState {
  openPanes: PaneSnapshot[]
  cleanShutdown: boolean
  restoreAttempts: number
  // Layout serializado do dockview (api.toJSON()). null se nunca salvo.
  dockLayout: string | null
}

export interface PtyDataEvent {
  sessionId: string
  data: string
}

/** Resposta de sessions:get-backlog, entregue por evento na fila dos pty:data. */
export type BacklogReply =
  | { requestId: string; backlog: string }
  | { requestId: string; error: string }

export interface PtyExitEvent {
  sessionId: string
  exitCode: number
  signal: number | null
  codexResumeInterrupted?: true
}

// 'session:feature-changed': o vínculo sessão→feature mudou no main (resolução
// contínua ou "Mover para feature…"). featureId null = sem feature.
export interface SessionFeatureChangedEvent {
  sessionId: string
  featureId: string | null
}

// Subagente (Task tool) visível no tail do transcript da sessão. 'running' =
// tool_use visto sem tool_result; 'ok'/'error' = tool_result chegou (is_error).
// Subagentes fora do tail (antigos) são omitidos da lista.
export interface SubagentActivity {
  name: string
  description: string
  state: 'running' | 'ok' | 'error'
}

export interface SessionActivity {
  ccSessionId: string
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'ended'
  name: string | null
  title: string | null
  lastText: string | null
  lastActivityAt: number | null
  tokens?: { output: number; context: number }
  // Model id da última msg assistant do transcript (ex: 'claude-opus-4-...').
  // Null até a primeira resposta — fonte de verdade pro ModelPill do Terminal.
  model: string | null
  // Subagentes ativos/recentes derivados do tail (só no watch per-sessão; o
  // batch global e a lista Agents não carregam isso).
  subagents?: SubagentActivity[]
}

// Snapshot de uma sessão viva (PTY rodando neste app) para a lista global "Agents".
// Cruza a linha do DB (id numérico/UUID, ccSessionId, repo) com o estado ao vivo
// dos sessions/<pid>.json e o enriquecimento do JSONL (lastText/tokens).
export interface LiveSessionInfo extends SessionHistoryIdentity {
  codexNative?: boolean
  id: string
  /** Claude conversation ID, or sessions.id for Codex. */
  ccSessionId: string
  name: string | null
  title: string | null
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'ended'
  // null = sessão avulsa (sem repo/projeto).
  repo: Repo | null
  projectName: string | null
  projectIcon: string | null
  projectColor: string | null
  lastActivityAt: number | null
  lastText: string | null
  tokens?: { output: number; context: number }
  isResumable?: boolean
  // Espelho de sessions.title_source: 'manual' faz `title` carregar o rename do
  // usuário (precedência sobre o nome automático) em chips/panes re-attachados.
  titleSource?: 'manual' | 'auto' | null
  // Por que a sessão espera você (tela da PTY parseada no main). Só enfeite:
  // ausente = sem motivo reconhecido, e a fila funciona exatamente como antes.
  attentionReason?: AttentionReason
  // cwd real da sessão (sessions/<pid>.json do claude): o worktree da feature,
  // não o checkout do repo. Ausente = sessão fora do índice.
  cwd?: string | null
  // Título de exibição (sessions.auto_title, só não-filha): vence o nome do CLI,
  // perde para o rename manual. Nunca é o endereço (`-n`).
  autoTitle?: string | null
  autoTitleSource?: AutoTitleSource | null
}

// Broadcast 'session:renamed': rename manual pela UI. title null = nome limpo,
// a sessão volta ao auto-título.
export interface SessionRenamedEvent {
  sessionId: string
  title: string | null
}

// Broadcast 'session:auto-titled': o rótulo troca sem refetch da lista viva.
export interface SessionAutoTitledEvent {
  sessionId: string
  ccSessionId: string | null
  autoTitle: string
  autoTitleSource: AutoTitleSource
}

// Batch de atualização de atividade de TODAS as sessões indexadas, emitido pelo
// watch global. Forma enxuta (sem repo/projeto) — o renderer já tem o snapshot.
export type GlobalActivityBatch = {
  ccSessionId: string
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'ended'
  lastActivityAt: number | null
  lastText?: string | null
  tokens?: { output: number; context: number }
  attentionReason?: AttentionReason
}[]

// Resposta inline da fila de atenção: o renderer manda a INTENÇÃO (qual opção) e
// o fingerprint do menu que o usuário viu; o main re-parseia a tela e só digita
// se o menu ainda é o mesmo — as teclas saem do menu fresco, nunca do renderer.
export type { AttentionReason } from '../tui/attention-reason'
export type { TuiMenu, TuiMenuOption } from '../tui/tui-menu-parser'
import type { PlanIntent } from '../tui/tui-menu-parser'

// menuSeq: aparição do menu na tela (sobe a cada menu que entra). O fingerprint
// sozinho não separa dois prompts idênticos seguidos (mesmo comando retentado).
export interface AttentionMenuSnapshot {
  sessionId: string
  fingerprint: string
  menuSeq: number
  menu: TuiMenu
}

export type AttentionAction =
  | { kind: 'select'; optionIndex: number }
  | { kind: 'other'; optionIndex: number; text: string }
  // "Tab to amend": a opção vai junto de um texto (negar explicando o porquê).
  | { kind: 'amend'; optionIndex: number; text: string }
  // Diálogo de plano: a opção sai do intent no menu fresco (buildPlanKeys).
  | { kind: 'plan'; intent: PlanIntent | 'reject'; text?: string }
  // Multi-select: alterna um checkbox (não envia nada).
  | { kind: 'toggle'; optionIndex: number }
  // Multi-select: vai à linha "Submit" e abre a revisão.
  | { kind: 'submit-multi' }
  // Sentinela "Chat about this": recusa a pergunta pedindo para esclarecer.
  | { kind: 'chat' }
  // Esc no diálogo (fecha o menu genérico, cancela a pergunta).
  | { kind: 'esc' }
  // Abas do diálogo genérico ("←/→ to switch") ou da pergunta.
  | { kind: 'tab'; direction: 'next' | 'prev' }

// Ações que apontam uma opção pelo índice (permissão, trust, pergunta, menu genérico).
export type MenuOptionAction = Extract<AttentionAction, { optionIndex: number }>

export interface AttentionRespondInput {
  sessionId: string
  fingerprint: string
  menuSeq: number
  action: AttentionAction
}

export type AttentionRespondResult =
  | { ok: true }
  | {
      ok: false
      // busy: outra resposta a este menu ainda está em voo.
      error: 'not-running' | 'no-menu' | 'menu-changed' | 'invalid-action' | 'busy'
      snapshot: AttentionMenuSnapshot | null
    }

// Contador consumível do gate de contract-drift: waiting com a tela cheia e
// nenhum menu/prompt reconhecido. Subindo sem parar = parser desatualizado.
export interface AttentionReasonCounters {
  attentionReasonUnparsed: number
  lastUnparsedAt: number | null
}

export type AttentionDebugCounters = AttentionReasonCounters & ChatFallbackCounters

// main → renderer: o kernel matou um processo da sessão por MemoryMax.
// claudeAlive false = o morto foi o próprio claude (a sessão acabou).
export interface ScopeOomEvent {
  sessionId: string
  maxGB: number
  claudeAlive: boolean
  // Claude morto por memória e dentro da cota de resume automático: o renderer
  // retoma esta conversa sozinho.
  resumeCcSessionId?: string
}

// oom-kills por sessão (sessions.id, inclusive das encerradas) e total desde o
// boot; watching = sessões com scope sendo observadas agora.
export interface ScopeStats {
  total: number
  bySession: Record<string, number>
  watching: number
}

export type UpdateFormat = 'appimage' | 'deb' | 'dmg' | 'nsis' | 'zip'

export interface GithubAsset {
  name: string
  browser_download_url: string
}

export type UpdateCheckResult = 'current' | 'available' | 'disabled' | 'error' | 'busy'

export type UpdateStatus =
  | { state: 'available'; version: string; format?: UpdateFormat }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; version: string }
  // deb: instalação silenciosa via pkexec apt-get em andamento.
  | { state: 'installing'; version: string }
  // deb: instalado in-place; só falta relaunch.
  | { state: 'installed'; version: string }
  | { state: 'awaiting-install'; version: string }
  | { state: 'error'; message: string }

export interface UsageWindow {
  utilization: number
  resetsAt: string
}

export interface UsageStatus {
  state: 'ok' | 'no-token' | 'unauthorized' | 'error' | 'rate-limited'
  fiveHour?: UsageWindow
  sevenDay?: UsageWindow
  fetchedAt: number
  // Dados anexados são do último 'ok' conhecido (429/erro de rede transitório).
  stale?: boolean
}

export interface NotificationPrefs {
  enabled: boolean
  sessionWaiting: boolean
  usageHigh: boolean
}

export interface NotificationEvent {
  title: string
  body: string
  at: number
  // Sessão associada ao evento (ex: "aguardando você"). Presente, o toast vira
  // acionável: clicar navega/abre a sessão correspondente.
  ccSessionId?: string
}

export interface PluginInfo {
  name: string
  marketplace: string
  enabled: boolean
}

// Referência a um componente individual de um plugin (skill, agent, etc).
export interface ComponentRef {
  name: string
  description?: string
}

export interface PluginComponents {
  skills: ComponentRef[]
  agents: ComponentRef[]
  commands: ComponentRef[]
  hooks: ComponentRef[]
  mcps: ComponentRef[]
}

// origin = 'user' (config user-level) ou o pluginId (`name@marketplace`).
export interface AgentInfo {
  name: string
  description: string
  origin: string
}

export interface SkillInfo {
  name: string
  description: string
  origin: string
}

// Item lançável pela command palette: uma skill ou um slash command, de origin
// 'user' ou pluginId. O `kind` decide a injeção no REPL ('/'+name p/ command).
export interface CommandInfo {
  name: string
  description: string
  origin: string
}

export interface LauncherItem {
  name: string
  description: string
  origin: string
  kind: 'skill' | 'command'
}

export interface McpInfo {
  name: string
  kind: string
  origin: string
}

export interface HookInfo {
  event: string
  origin: string
  summary: string
}

export interface ClaudeConfigs {
  plugins: PluginInfo[]
  agents: AgentInfo[]
  skills: SkillInfo[]
  mcps: McpInfo[]
  hooks: HookInfo[]
}

// Plugin gerenciado via CLI do claude (`claude plugin ...`).
export interface ManagedPluginInfo {
  id: string
  name: string
  marketplace: string
  version: string
  scope: string
  enabled: boolean
  installedAt: string | null
  maintainer: string | null
  category: string | null
  description: string | null
  author: string | null
}

export interface AvailablePlugin {
  id: string
  name: string
  marketplace: string
  maintainer: string | null
  description?: string
  category: string | null
  author: string | null
}

export interface PluginDetails {
  name: string
  description: string
  source: string
  components: {
    skills: number
    agents: number
    hooks: number
    mcpServers: number
    lspServers: number
  }
  alwaysOnTokens?: number
  raw?: string
  // Componentes nomeados lidos do installPath (complementa as contagens acima).
  componentRefs?: PluginComponents
}

export type PluginAction = 'enable' | 'disable' | 'uninstall' | 'update' | 'install'

export interface PluginActionResult {
  ok: boolean
  message: string
  restartRequired: boolean
}

// ---- Configurações do CLI claude (~/.claude/settings.json) ----

// Visão editável das chaves de alto uso. env expõe SÓ os nomes das chaves
// (valores podem ser secrets e nunca atravessam o IPC). statusLineCommand é o
// campo `command` do objeto statusLine (demais campos são preservados no write).
export interface ClaudeCliSettings {
  exists: boolean
  model: string | null
  effortLevel: string | null
  autoMemoryEnabled: boolean | null
  statusLineCommand: string | null
  language: string | null
  theme: string | null
  envKeys: string[]
}

// Escopo do editor de settings: user (~/.claude/settings.json) ou projeto
// (.claude/settings.json de um repo cadastrado). O renderer manda só o repoId —
// o main resolve o path pelo DB.
export interface ClaudeSettingsScopeInput {
  scope: 'user' | 'project'
  repoId?: string
}

export interface ClaudeSettingsWriteInput extends ClaudeSettingsScopeInput {
  patch: ClaudeCliSettingsPatch
}

// Patch parcial: chave ausente = não mexe; null = remove a chave do arquivo.
export interface ClaudeCliSettingsPatch {
  model?: string | null
  effortLevel?: string | null
  autoMemoryEnabled?: boolean | null
  statusLineCommand?: string | null
  language?: string | null
  theme?: string | null
}

export interface ClaudeWriteResult {
  ok: boolean
  message: string
}

export interface ClaudeMdFile {
  exists: boolean
  content: string
}

// Arquivo .md dentro de ~/.claude/rules (relPath relativo à pasta rules).
export interface RuleFileEntry {
  name: string
  relPath: string
}

// Script apontado por statusLine.command do settings.json (user). Editável só
// quando o path resolve pra dentro do HOME; senão ok=false com o motivo.
export interface StatuslineScriptFile {
  ok: boolean
  path?: string
  content?: string
  message?: string
}

// Entry individual de hooks[event] do ~/.claude/settings.json, com toggle.
// Para disabled=true, index é a posição no stash cc.disabledHooks (app_prefs),
// não no settings.json — é o handle usado pra religar. `entry` é o JSON cru da
// entry: no disable ele volta ao main pra casar por conteúdo (o índice fica
// stale se o arquivo mudou fora do app).
export interface HookToggleEntry {
  event: string
  index: number
  matcher: string | null
  summary: string
  disabled: boolean
  entry: unknown
}

// ---- MCP servers do CLI claude (user + projeto) ----

// target = url (http/sse) ou command+args (stdio). Headers/env NUNCA saem do
// main (podem carregar tokens).
export interface McpServerEntry {
  name: string
  scope: 'user' | 'project'
  transport: string
  target: string
  // Origem legível: caminho do arquivo de config ou label do repo.
  source: string
  repoId?: string
}

export interface McpAddInput {
  name: string
  transport: 'stdio' | 'http' | 'sse'
  target: string
  // Só stdio: argumentos do comando (passados após `--`).
  args?: string[]
  scope: 'user' | 'project'
  // Exigido quando scope=project; o main resolve o path pelo DB.
  repoId?: string
}

export interface McpRemoveInput {
  name: string
  scope: 'user' | 'project'
  repoId?: string
}

export interface McpActionResult {
  ok: boolean
  message: string
}

export type MetricsWindow = '7d' | '30d' | 'all'
export type SessionType = 'quick_chat' | 'iteration' | 'deep_solo' | 'agent_orchestration'

export interface MetricsTotals {
  sessions: number
  turns: number
  subagentTurns: number
  agentCalls: number
  skillCalls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  // cacheRead / (cacheRead + input)
  cacheHitRate: number
  // parallelRounds / agentRounds (0 se agentRounds==0)
  parallelizationRatio: number
  // Read+Grep+Glob+Bash da janela: com agentCalls, é a amostra da delegação.
  inlineExploreCalls: number
  // agentCalls / (agentCalls + inlineExploreCalls) (0 se denom==0)
  inlineDelegationRatio: number
  // subagentTurns / turns (0 se turns==0) — manager-mode score canônico
  managerModeScore: number
}

export interface MetricsDayPoint {
  day: string
  tokens: number
  costUsd: number
  turns: number
  sessions: number
}

export interface MetricsSessionRow {
  ccSessionId: string
  title: string | null
  sessionType: SessionType
  turns: number
  agentCalls: number
  costUsd: number
  lastTs: number | null
  projectId: string | null
  projectName: string
}

export interface MetricsProjectRow {
  projectId: string | null
  projectName: string
  sessions: number
  turns: number
  costUsd: number
  tokens: number
}

export interface MetricsToolRow {
  name: string
  count: number
}

export interface MetricsTypeBucket {
  type: SessionType
  sessions: number
  turns: number
  costUsd: number
}

export interface MetricsSnapshot {
  window: MetricsWindow
  generatedAt: number
  scanned: boolean
  totals: MetricsTotals
  // totais da janela imediatamente anterior (p/ delta). Ausente em 'all'.
  previousTotals?: MetricsTotals
  perDay: MetricsDayPoint[]
  perSession: MetricsSessionRow[]
  perProject: MetricsProjectRow[]
  sessionTypeDistribution: MetricsTypeBucket[]
  // distribuição de subagent_type sobre os tool_use Agent (desc por count)
  subagentTypeDistribution: { type: string; count: number }[]
  // sessões por modelo (de models_json; sessão multi-modelo conta em cada um)
  modelDistribution: { model: string; sessions: number }[]
  topTools: MetricsToolRow[]
  // modelos sem preço → custo parcial (aviso na UI)
  unknownModels: string[]
}

export interface MetricsScanProgress {
  processed: number
  total: number
  done: boolean
}

export interface AppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
}

// Status de GPU: o que está EM VIGOR neste processo (decidido no boot, imutável)
// vs as prefs atuais — que só aplicam no próximo relaunch. A UI mostra "requer
// reiniciar" quando os pares divergem.
export interface GpuStatus {
  hwAccelDisabled: boolean
  // CM_DISABLE_GPU=1: desligada pela variável de ambiente. Nenhuma pref religa e
  // reiniciar não muda nada enquanto ela estiver definida.
  envDisabled: boolean
  ozoneWayland: boolean
  prefDisabled: boolean
  prefOzone: boolean
  autoDisabled: GpuAutoDisabled | null
}

// Desligamento que o app fez sozinho depois de crashes do processo de GPU. Fica
// separado de gpu.disabled (escolha manual) porque só este é re-tentado.
export interface GpuAutoDisabled {
  at: number
  // details.reason do child-process-gone, ou 'legacy' para o gpu.disabled=true
  // que o automático antigo gravou sem deixar rastro.
  reason: string
  version: string
  strikes: number
}

// Status read-only do MCP server embutido (Settings → Geral). addCommand é o
// `claude mcp add ...` pronto (inclui o bearer token) pra sessões externas.
export interface McpStatus {
  running: boolean
  port: number | null
  url: string | null
  addCommand: string | null
}

// ---- Sincronização git-backed (Fase 2) ----

export interface SyncGitStatus {
  dirty: boolean
  ahead: number
  behind: number
  lastCommit: string | null
}

// Estado persistente de sync, atualizado pelo boot, pelo coordinator (auto-sync)
// e pelas ações manuais. Sobrevive a reabrir o dialog (mora no main, não na UI).
//  - idle            — sem repo configurado.
//  - in-sync         — em paridade com o remoto.
//  - ahead           — trabalho local não-empurrado.
//  - behind          — remoto à frente (há o que importar).
//  - syncing         — operação em andamento.
//  - conflict        — divergência (escolha do usuário necessária).
//  - schema-mismatch — bundle remoto exige app mais novo (bloqueado).
//  - stale           — offline/erro não-fatal; opera com dados locais.
export type SyncState =
  'idle' | 'in-sync' | 'ahead' | 'behind' | 'syncing' | 'conflict' | 'schema-mismatch' | 'stale'

// Snapshot agregado para a aba Sync: config machine-local + git + schema +
// estado persistente derivado do boot/coordinator/ações.
export interface SyncStatus {
  configured: boolean
  repoUrl: string | null
  machineId: string
  // Raiz absoluta dos projetos NESTA máquina (machine-local). null = não definida.
  // Paths sob ela viram <CM_ROOT>/... no bundle → portáveis entre máquinas.
  projectsRoot: string | null
  lastPullAt: number | null
  lastPushAt: number | null
  schemaVersion: number
  // null quando não configurado ou git indisponível (offline/erro).
  git: SyncGitStatus | null
  // Estado persistente (último resultado conhecido de boot/auto-sync/ação).
  lastSyncState: SyncState
  // Mensagem do último erro não-fatal (offline/transport), se houver.
  lastError: string | null
  // Quando o último estado foi registrado.
  lastSyncAt: number | null
}

export interface SyncConfigureInput {
  repoUrl: string
}

export interface SyncResolveConflictInput {
  keep: 'local' | 'remote'
}

// Define a pasta-raiz dos projetos desta máquina. root vazio → limpa (null).
export interface SyncSetProjectsRootInput {
  root: string
}

// Resultado de uma operação de sync. 'conflict' carrega ahead/behind p/ a UI.
export type SyncNowResult =
  | { state: 'not-configured' }
  | { state: 'up-to-date' }
  | { state: 'pushed' }
  | { state: 'pulled' }
  | { state: 'conflict'; ahead: number; behind: number }

// Resultado de um backup manual em .zip (independente do git). 'canceled' =
// o usuário fechou o dialog. 'exported'/'imported' carregam o path do .zip.
export type SyncBackupResult =
  { state: 'canceled' } | { state: 'exported'; path: string } | { state: 'imported'; path: string }

/**
 * Backend de cifragem em repouso (safeStorage). 'basic_text' é o fallback do
 * Chromium no Linux sem keyring: chave fixa e pública — ofuscação, não proteção.
 */
export type SecretEncryptionBackend = 'unavailable' | 'basic_text' | 'os_keyring'

export interface SecretsStatus {
  backend: SecretEncryptionBackend
  /** Chaves ainda gravadas em texto claro no banco. */
  plaintextKeys: string[]
  /** Chaves cujo ciphertext não decifra mais neste cofre (valor inacessível). */
  unreadableKeys: string[]
}

export interface CustomEnvEntry {
  key: string
  hasValue: boolean
  encrypted: boolean
  unreadable: boolean
}

// Importador de .env: o renderer só vê fingerprint (máscara + últimos 4 chars +
// tamanho) e o path de origem — o valor fica no main e é relido do arquivo no
// momento do apply.

export interface EnvSourceRef {
  path: string
  fingerprint: string
}

export interface ImportCandidate {
  key: string
  canonical?: string
  serviceId?: ServiceId
  sources: EnvSourceRef[]
  /**
   * 'same' = cofre já tem este valor; 'conflict' = fontes divergem entre si ou
   * do cofre; 'shadowed' = a chave é alias de serviço e a canônica já existe no
   * cofre — importar gravaria uma var que a resolução (canônica primeiro) ignora.
   */
  status: 'new' | 'same' | 'conflict' | 'shadowed'
}

export interface ImportSelection {
  key: string
  sourcePath: string
}

export interface ApplyImportResult {
  applied: string[]
  /** Chaves que não existiam (mais) no arquivo escolhido no momento do apply. */
  missing: string[]
  /** Chaves cujo sourcePath falhou a revalidação do apply (fora da raiz, symlink, nome inválido) — nada foi lido. */
  rejected: string[]
  /** Chaves gravadas em claro (cofre indisponível) — a UI avisa. */
  plaintext: string[]
}

// Status dos serviços do env hub (cards da aba Integrações). Health roda no
// main com cache TTL; a auditoria vem de service_proxy_calls (erros já
// redigidos antes de persistir — nenhum valor de credencial chega aqui).

export type ServiceHealthStatus = 'ok' | 'error' | 'unconfigured' | 'unsupported'

export interface ServiceHealth {
  status: ServiceHealthStatus
  checkedAt: number
  httpStatus?: number
  error?: string
}

export interface ServiceAuditEntry {
  id: string
  ts: number
  sessionId: string | null
  service: string
  operation: string
  status: 'ok' | 'error'
  durationMs: number
  error: string | null
}

export interface ServiceStatusEntry {
  id: ServiceId
  title: string
  configured: boolean
  health: ServiceHealth
  lastCall: ServiceAuditEntry | null
}

// ---------------------------------------------------------------------------
// Diagrams (canvas Excalidraw)
// ---------------------------------------------------------------------------

export type DiagramKind = 'architecture' | 'flow' | 'sequence' | 'er' | 'mindmap' | 'other'

export type DiagramStatus = 'active' | 'archived'

export type DiagramAuthor = 'claude' | 'human'

// Parents linkáveis: um diagrama pode ilustrar qualquer entidade do app.
export type DiagramParentType =
  | 'project'
  | 'repo'
  | 'feature'
  | 'task'
  | 'objective'
  | 'key_result'
  | 'session'
  | 'handoff'

// Origem da cena: skeleton (gerado pelo Claude via shared/diagram-skeleton),
// mermaid (convertido), scene (desenhado direto no canvas). null = desconhecida.
export type DiagramSourceFormat = 'skeleton' | 'mermaid' | 'scene'

// Cena Excalidraw. `elements` fica unknown[] de propósito: o shape é do
// Excalidraw, não nosso — o main não valida elemento a elemento.
export interface DiagramScene {
  elements: unknown[]
  appState?: Record<string, unknown>
}

export interface DiagramLink {
  diagramId: string
  parentType: DiagramParentType
  parentId: string
}

// Cabeçalho sem a cena: é o que o list() devolve (a cena pode ter megabytes;
// a lista não deve carregá-la). `thumbnail` viaja aqui porque é o preview.
export interface DiagramMeta {
  id: string
  title: string
  kind: DiagramKind
  status: DiagramStatus
  version: number
  sourceFormat: DiagramSourceFormat | null
  thumbnail: string | null
  // Pasta do hub (um nível); null = sem pasta.
  folderId: string | null
  createdAt: number
  updatedAt: number
}

// Pasta do hub de diagramas. Mesmo shape de DesignFolder de propósito: o hub
// reaproveita os componentes de pasta do Design. docCount = diagramas ativos.
export interface DiagramFolder {
  id: string
  name: string
  color: string | null
  sortOrder: number
  docCount: number
  createdAt: number
  updatedAt: number
}

export interface CreateDiagramFolderInput {
  name: string
  color?: string | null
}

export interface UpdateDiagramFolderInput {
  name?: string
  // null limpa a cor.
  color?: string | null
  sortOrder?: number
}

export type Diagram = DiagramMeta & {
  scene: DiagramScene
  links: DiagramLink[]
}

// Linha do histórico sem a cena — o que listVersions() devolve.
export interface DiagramVersionMeta {
  id: string
  diagramId: string
  version: number
  author: DiagramAuthor
  summary: string
  createdAt: number
}

export interface DiagramVersion extends DiagramVersionMeta {
  scene: DiagramScene
}

export interface DiagramListFilter {
  // Default 'active' no store: arquivado só aparece quando pedido.
  status?: DiagramStatus | 'all'
  kind?: DiagramKind
  parentType?: DiagramParentType
  parentId?: string
  search?: string
  // undefined = qualquer pasta; null = só os sem pasta.
  folderId?: string | null
}

export interface CreateDiagramInput {
  title: string
  kind?: DiagramKind
  scene: DiagramScene
  sourceFormat?: DiagramSourceFormat | null
  source?: string | null
  author: DiagramAuthor
  // Linha de changelog da versão 1 (o store aplica default quando omitida).
  summary?: string
  links?: Array<{ parentType: DiagramParentType; parentId: string }>
  folderId?: string | null
}

// snapshot=false: salva rascunho (só a cabeça). snapshot=true: bump de versão
// + linha no histórico — e aí `summary` é obrigatório (o store lança sem ele).
export interface UpdateDiagramSceneInput {
  id: string
  scene: DiagramScene
  // Default 'human' na camada IPC (a UI é sempre humana); o MCP passa 'claude'.
  author?: DiagramAuthor
  summary?: string
  snapshot: boolean
}

// ---------------------------------------------------------------------------
// Diagram shape library (.excalidrawlib)
// ---------------------------------------------------------------------------

export type DiagramLibraryStatus = 'published' | 'unpublished'

// Item da biblioteca de shapes do Excalidraw — GLOBAL (uma por app, não por
// diagrama), como no Excalidraw web. `elements` fica unknown[] pela mesma
// regra da cena: o shape é do Excalidraw, não nosso. `name` null ⇄ name?
// opcional do LibraryItem (SQL não tem undefined).
export interface DiagramLibraryItem {
  id: string
  name: string | null
  status: DiagramLibraryStatus
  elements: unknown[]
  created: number
}

// Resultado de instalar uma biblioteca: o conjunto completo pós-merge + quantos
// itens o arquivo instalado trouxe (pro toast "N shapes adicionados").
export interface InstallDiagramLibraryResult {
  items: DiagramLibraryItem[]
  added: number
}

// Catálogo curado + quais entradas já estão instaladas (derivado da biblioteca).
export interface DiagramLibraryCatalogState {
  entries: DiagramLibraryCatalogEntry[]
  installedIds: string[]
}

// Resultado da transcrição de um ditado. Erros já vêm em PT, prontos pra tela
// (porte das mensagens de vozapp/stt.py).
export type VoiceTranscribeResult = { ok: true; text: string } | { ok: false; error: string }

// Resultado da condensação de um ditado longo. Falha é fail-open: o texto volta
// intacto com condensed=false — o ditado nunca se perde.
export interface VoiceCondenseResult {
  text: string
  condensed: boolean
}

// Status da config de voz (~/.config/voz/voz.env) — alimenta a seção "Voz" das
// configurações. Nunca carrega credencial, só campos seguros de mostrar.
export type VoiceConfigStatus =
  | {
      ok: true
      path: string
      sttUrl: string
      sttModel: string
      sttLanguage: string
      ttsVoice: string
      ttsModel: string
      ttsSpeed: number
    }
  | { ok: false; path: string; error: string }

// Resultado da síntese de fala (ElevenLabs). bytes é o mp3 inteiro — o renderer
// toca via Blob/objectURL. Erros já vêm em PT (porte de vozapp/tts.py).
export type VoiceTtsResult =
  { ok: true; bytes: Uint8Array; mime: string } | { ok: false; error: string }

// Resumo de fim de turno: emitido pelo main em voice:summary quando um turno
// termina em texto de assistant e o resumo automático da sessão está ligado —
// ou quando o usuário pede um resumo sob demanda (voice:summarize-now).
export interface VoiceSummaryEvent {
  ccSessionId: string
  summary: string
}

// Resultado do resumo sob demanda. ok=true → o resumo (se houver) chega pelo
// broadcast voice:summary; erros já vêm em PT, prontos pra tela.
export type VoiceSummarizeNowResult = { ok: true } | { ok: false; error: string }

export interface Api {
  /** Prefs do boot lidas pelo main ao criar a janela (síncronas, sem IPC). */
  boot: BootPrefs
  projects: {
    list(): Promise<Project[]>
    create(input: CreateProjectInput): Promise<Project>
    update(input: UpdateProjectInput): Promise<Project>
    delete(id: string): Promise<void>
    reorder(ids: string[]): Promise<void>
    listRepos(projectId: string): Promise<Repo[]>
    createRepo(input: CreateRepoInput): Promise<Repo>
    updateRepo(input: UpdateRepoInput): Promise<Repo>
    deleteRepo(id: string): Promise<void>
    reorderRepos(input: ReorderReposInput): Promise<void>
    // Todos os repos de todos os projetos (vista de arquitetura global).
    listAllRepos(): Promise<Repo[]>
  }
  sessions: {
    spawn(input: SpawnSessionInput): Promise<Session>
    resume(input: ResumeSessionInput): Promise<ResumeSessionResult>
    isResumable(ccSessionId: string): Promise<boolean>
    /** Cada id trocado pela linha mais recente da mesma conversa (resume abre linha nova). */
    currentIds(sessionIds: string[]): Promise<string[]>
    listByRepo(repoId: string): Promise<SessionSummary[]>
    /** Sessões de uma feature, da mais recente pra mais antiga. */
    listByFeature(featureId: string): Promise<FeatureSessionSummary[]>
    /** Todas as sessões com feature, da mais recente pra mais antiga, numa chamada só. */
    listFeatureIndex(): Promise<SessionFeatureLink[]>
    getBacklog(sessionId: string): Promise<string>
    write(sessionId: string, data: string): Promise<void>
    /** Grava uma imagem (paste/drag) como binário em <userData>/tmp e devolve o path absoluto. */
    saveImage(sessionId: string, bytes: ArrayBuffer, mime: string): Promise<string>
    /** Rascunho durável do Composer (app.db), por pane. null = sem rascunho. */
    getDraft(key: string): Promise<ComposerDraft | null>
    /** Grava o rascunho com fsync (FULL); vazio (sem texto nem anexos) remove. */
    saveDraft(draft: VersionedDraftInput): Promise<void>
    /** Write-through de cada mudança (send assíncrono, NORMAL): sobrevive a kill -9. */
    writeDraft(draft: VersionedDraftInput): void
    /** Remove o rascunho — só depois do envio confirmado. */
    clearDraft(key: string): Promise<void>
    /** Pane nova sem rascunho herda o das panes fechadas da mesma conversa. */
    adoptDraft(target: {
      paneId: string
      ccSessionId: string
      openPaneIds: string[]
    }): Promise<ComposerDraft | null>
    /** Encerrar confirmado: apaga os rascunhos da conversa, menos os de panes abertas. */
    clearSessionDrafts(target: {
      ccSessionId: string | null
      paneId: string | null
      openPaneIds: string[]
    }): Promise<string[]>
    /** GC dos rascunhos — só depois de um restore bem-sucedido. */
    gcDrafts(
      openPanes: Array<{ paneId: string | null; ccSessionId: string | null }>,
    ): Promise<string[]>
    /** getDraft síncrono (sendSync): só no flush, antes da hidratação terminar. */
    getDraftSync(key: string): ComposerDraft | null
    /** saveDraft síncrono (sendSync): retorna depois do commit; erro vira throw. */
    saveDraftSync(draft: VersionedDraftInput): void
    /** Main pede o flush dos rascunhos (quit, exit de sessão); responder com draftFlushDone. */
    onDraftFlushRequest(handler: (requestId: string) => void): () => void
    draftFlushDone(requestId: string): void
    resize(sessionId: string, cols: number, rows: number): Promise<void>
    kill(sessionId: string): Promise<void>
    rename(sessionId: string, title: string): Promise<void>
    /** Vincula (ou desvincula, com null) a sessão a uma feature. */
    setFeature(sessionId: string, featureId: string | null): Promise<void>
    list(): Promise<Session[]>
    /** Bytes da PTY desta sessão; o main só os envia enquanto houver inscrito. */
    onSessionData(sessionId: string, handler: (data: string) => void): () => void
    onExit(handler: (event: PtyExitEvent) => void): () => void
    onFeatureChanged(handler: (event: SessionFeatureChangedEvent) => void): () => void
    watchActivity(ccSessionId: string): Promise<void>
    unwatchActivity(ccSessionId: string): Promise<void>
    onActivity(handler: (event: SessionActivity) => void): () => void
    listLiveGlobal(): Promise<LiveSessionInfo[]>
    codexModels(): Promise<import('../codex-native').CodexModel[]>
    codexNativeState(sessionId: string): Promise<import('../codex-native').CodexNativeState | null>
    onCodexNativeChanged(handler: (sessionId: string) => void): () => void
    codexSend(sessionId: string, text: string): Promise<void>
    codexInterrupt(sessionId: string): Promise<void>
    codexAnswer(sessionId: string, id: string, decision: 'accept' | 'decline'): Promise<void>
    codexMessages(sessionId: string): Promise<import('../codex-chat').CodexMessage[]>
    codexHistory(): Promise<CodexHistoryItem[]>
    resumeCodex(sessionId: string, source?: 'workspace'): Promise<Session>
    /** Closed conversations from both providers. Check isResumable before opening. */
    listEndedGlobal(): Promise<LiveSessionInfo[]>
    watchGlobalActivity(): void
    unwatchGlobalActivity(): void
    onGlobalActivity(handler: (batch: GlobalActivityBatch) => void): () => void
    /** Menu pendente na tela da PTY (parse fresco no main); null = nenhum menu reconhecido. */
    attentionMenu(sessionId: string): Promise<AttentionMenuSnapshot | null>
    /** Responde o menu sem abrir o terminal; recusa se o menu mudou desde o snapshot. */
    attentionRespond(input: AttentionRespondInput): Promise<AttentionRespondResult>
    attentionDebug(): Promise<AttentionDebugCounters>
    /** Informa o main qual sessão está no pane ativo/visível (supressão de notificação). */
    setRendererFocus(ccSessionId: string | null): void
    /** Lazy restore: quais destes cc_session_ids sobem eager no boot. */
    restorePlan(ccSessionIds: string[]): Promise<RestorePlan>
    /** Substitui a lista de panes dormindo que o main pode acordar; devolve-a com title/repoId completados pelo DB. */
    dormantSync(panes: DormantPaneInfo[]): Promise<DormantPaneInfo[]>
    /** O main pede para retomar uma pane dormindo; responda com wakeResult. */
    onWakeRequest(handler: (request: WakeRequest) => void): () => void
    wakeResult(result: WakeResult): Promise<void>
    /** O main retomou a conversa de uma pane dormindo (só com sessions.lazyRestore ligada). */
    onDormantBecameLive(handler: (event: DormantBecameLiveEvent) => void): () => void
    /** Contadores da hibernação por ociosidade e se o tick está ligado (e por que não). */
    hibernateStats(): Promise<HibernateStatsView>
    /** Uma PTY saiu pelo /exit da hibernação; chega ANTES do pty:exit da mesma PTY. */
    onHibernated(handler: (event: SessionHibernatedEvent) => void): () => void
    onAutoTitled(handler: (event: SessionAutoTitledEvent) => void): () => void
    onRenamed(handler: (event: SessionRenamedEvent) => void): () => void
    /** O main confirma a aba antes do /exit da hibernação; responda com paneCheckResult. */
    onPaneCheckRequest(handler: (request: PaneCheckRequest) => void): () => void
    paneCheckResult(result: PaneCheckResult): Promise<void>
    /** A aba de uma PTY viva foi fechada pelo X: um /exit da hibernação em curso não a recria. */
    paneClosed(sessionId: string): Promise<void>
    /** O kernel matou um processo da sessão por passar do teto de memória. */
    onOom(handler: (event: ScopeOomEvent) => void): () => void
    /** Contador de oom-kills por sessão/total (scopes do systemd). */
    scopeStats(): Promise<ScopeStats>
  }
  chat: {
    /** Lista ordenada de mensagens: o estado do watch (com o rev dele) ou, sem watch, o arquivo lido inteiro. */
    getTranscript(sessionId: string): Promise<ChatTranscript>
    /** Lê um arquivo de plano (validado dentro de ~/.claude/plans/); null se inválido/ilegível. */
    readPlanFile(path: string): Promise<string | null>
    /** Conta um caminho do chat que mandou o usuário ao terminal (ver shared/chat/fallback). */
    noteFallback(kind: ChatFallbackKind, reason: ChatFallbackReason): Promise<void>
    /** Inscreve esta janela no JSONL da sessão; cada mudança chega como delta em chat:transcript-update. */
    watch(sessionId: string): void
    /** Tira esta janela; o watcher para quando a última sai (e no pty:exit, para todas). */
    unwatch(sessionId: string): void
    onTranscriptUpdate(handler: (event: ChatTranscriptUpdate) => void): () => void
    /** Cauda do tile: observa só os últimos bytes do JSONL; emite chat:transcript-tail. */
    watchTail(sessionId: string): void
    unwatchTail(sessionId: string): void
    onTranscriptTail(handler: (event: ChatTranscriptTail) => void): () => void
  }
  shell: {
    openPath(path: string): Promise<void>
    openExternal(url: string): Promise<void>
  }
  app: {
    getInfo(): Promise<AppInfo>
  }
  gpu: {
    status(): Promise<GpuStatus>
    setDisabled(disabled: boolean): Promise<void>
    setOzone(ozone: boolean): Promise<void>
    /** Reinicia o app (aplica mudanças de GPU, que só valem antes do ready). */
    relaunch(): Promise<void>
    /** Sistema voltou de suspend (powerMonitor.resume) — terminais devem se curar. */
    onResumed(handler: () => void): () => void
    /** Processo de GPU crashou — terminais devem largar o WebGL (fallback DOM). */
    onCrashed(handler: () => void): () => void
  }
  dialog: {
    openDirectory(): Promise<string | null>
  }
  prefs: {
    /** Rejeita chaves de segredo (custom_env_vars) — essas vão por `secrets`. */
    get<T>(key: string): Promise<T | null>
    set(key: string, value: unknown): Promise<void>
  }
  voice: {
    /** Transcreve áudio gravado no renderer (webm/opus ou wav) via proxy STT. */
    transcribe(bytes: Uint8Array, mime: string): Promise<VoiceTranscribeResult>
    /** Condensa ditado longo num prompt limpo via claude -p (fail-open). */
    condense(text: string): Promise<VoiceCondenseResult>
    /** Status da config voz.env — nunca inclui credenciais. */
    configStatus(): Promise<VoiceConfigStatus>
    /** Sintetiza fala (mp3) do texto via ElevenLabs — bytes prontos pra tocar. */
    tts(text: string): Promise<VoiceTtsResult>
    /** Liga/desliga o resumo automático de fim de turno DESTA sessão. */
    autoSummarySet(ccSessionId: string, enabled: boolean): Promise<void>
    /** Estado atual do resumo automático da sessão (fonte da verdade: main). */
    autoSummaryGet(ccSessionId: string): Promise<boolean>
    /** Resume o último turno agora (bypass do gate automático; lock mantido). */
    summarizeNow(ccSessionId: string): Promise<VoiceSummarizeNowResult>
    /** Resumo do turno que acabou (2-3 frases, PT) — automático ou sob demanda. */
    onSummary(handler: (event: VoiceSummaryEvent) => void): () => void
  }
  secrets: {
    /** Estado da cifragem em repouso — alimenta o aviso da tela de configurações. */
    status(): Promise<SecretsStatus>
    /** Nomes das env vars + se têm valor. NUNCA devolve o valor. */
    list(): Promise<CustomEnvEntry[]>
    /** Valor decifrado de UMA chave, sob ação explícita do usuário. */
    reveal(key: string): Promise<string | null>
    set(key: string, value: string): Promise<SecretsStatus>
    remove(key: string): Promise<SecretsStatus>
    rename(from: string, to: string): Promise<SecretsStatus>
    /** Varre .env de ~/projetos e compara com o cofre. Só fingerprints, nunca valores. */
    importScan(): Promise<ImportCandidate[]>
    /** Grava as seleções; o main relê o valor do arquivo escolhido (segredo não trafega). */
    importApply(selections: ImportSelection[]): Promise<ApplyImportResult>
    /** Cards da aba Integrações: configurado + health (cache TTL) + última chamada auditada. */
    servicesStatus(): Promise<ServiceStatusEntry[]>
  }
  vault: {
    getRoot(): Promise<string>
    isConfigured(): Promise<boolean>
    setRoot(root: string): Promise<void>
    ensureDir(path: string): Promise<{ created: boolean; wasEmpty: boolean }>
    isInside(vaultPath: string, target: string): Promise<boolean>
    listUntracked(projectId: string): Promise<UntrackedFolder[]>
  }
  fs: {
    listDir(path: string): Promise<FsEntry[]>
    readFile(path: string): Promise<FsFile>
    writeFile(path: string, content: string): Promise<void>
  }
  repo: {
    moveIntoVault(source: string, vaultPath: string, label: string): Promise<{ path: string }>
    symlinkIntoVault(source: string, vaultPath: string, label: string): Promise<{ path: string }>
    removeSymlink(target: string): Promise<{ removed: boolean }>
    cloneUrl(url: string, vaultPath: string): Promise<{ path: string }>
    createBlank(vaultPath: string, name: string, gitInit: boolean): Promise<{ path: string }>
    listMissing(): Promise<MissingRepo[]>
    cloneMissing(): Promise<CloneMissingResult[]>
    pullAll(): Promise<PullRepoResult[]>
    pullOne(selector: { repoId?: string; path?: string }): Promise<PullRepoResult>
    lastPullRun(): Promise<LastPullRun | null>
  }
  workspace: {
    getActive(): Promise<string | null>
    setActive(projectId: string | null): Promise<void>
    savePanes(panes: PaneSnapshot[]): Promise<void>
    saveLayout(layout: string | null): Promise<void>
    getBootState(): Promise<WorkspaceBootState>
    bumpRestoreAttempts(): Promise<void>
    resetRestoreAttempts(): Promise<void>
  }
  ccConfigs: {
    read(): Promise<ClaudeConfigs>
    listLauncherItems(): Promise<LauncherItem[]>
  }
  ccPlugins: {
    list(): Promise<ManagedPluginInfo[]>
    available(): Promise<AvailablePlugin[]>
    details(name: string): Promise<PluginDetails>
    action(action: PluginAction, name: string): Promise<PluginActionResult>
  }
  ccSettings: {
    read(scope?: ClaudeSettingsScopeInput): Promise<ClaudeCliSettings>
    write(input: ClaudeSettingsWriteInput): Promise<ClaudeWriteResult>
    readClaudeMd(): Promise<ClaudeMdFile>
    writeClaudeMd(content: string): Promise<ClaudeWriteResult>
    listRules(): Promise<RuleFileEntry[]>
    readRule(relPath: string): Promise<ClaudeMdFile>
    listHooks(): Promise<HookToggleEntry[]>
    disableHook(event: string, index: number, entry: unknown): Promise<ClaudeWriteResult>
    enableHook(event: string, disabledIndex: number): Promise<ClaudeWriteResult>
    readKeybindings(): Promise<ClaudeMdFile>
    writeKeybindings(content: string): Promise<ClaudeWriteResult>
    readStatuslineScript(): Promise<StatuslineScriptFile>
    writeStatuslineScript(content: string): Promise<ClaudeWriteResult>
  }
  updates: {
    getStatus(): Promise<UpdateStatus | null>
    check(): Promise<UpdateCheckResult>
    onStatus(handler: (status: UpdateStatus) => void): () => void
    apply(): Promise<void>
    install(): Promise<void>
    openRelease(): Promise<void>
    openDownloads(): Promise<void>
  }
  usage: {
    get(): Promise<UsageStatus>
    getCodex(): Promise<UsageStatus>
    refresh(): Promise<UsageStatus>
    onStatus(handler: (status: UsageStatus) => void): () => void
  }
  metrics: {
    get(window: MetricsWindow): Promise<MetricsSnapshot>
    /** Reescaneia os transcripts; o snapshot vem do get da janela de quem chamou. */
    refresh(): Promise<void>
    onProgress(handler: (p: MetricsScanProgress) => void): () => void
  }
  features: {
    list(projectId?: string): Promise<Feature[]>
    listWithStats(opts?: FeatureListStatsOpts): Promise<FeatureWithStats[]>
    get(id: string): Promise<Feature | null>
    create(input: CreateFeatureInput): Promise<Feature>
    update(input: UpdateFeatureInput): Promise<Feature>
    archive(id: string): Promise<void>
    setRepos(input: SetFeatureReposInput): Promise<Feature>
    setObjectiveLinks(input: SetFeatureObjectiveLinksInput): Promise<Feature>
    listObjectiveLinks(featureId: string): Promise<FeatureObjectiveLink[]>
    backfill(): Promise<FeatureBackfillResult>
    // Foco da parede (Fase 4): vive no namespace `features` (e não em `loop`)
    // porque pinned/focus_rank são colunas de `features`, sincronizadas com a
    // tabela — o broadcast tem que ser 'feature:updated', que é o que pinga o
    // coordinator de sync.
    setFocus(input: SetFeatureFocusInput): Promise<Feature>
    /** "Não é duplicata": some com o aviso sem mexer em mais nada. */
    dismissDuplicate(featureId: string): Promise<Feature>
    /** Absorve o rascunho no destino e ARQUIVA a origem (nunca apaga). */
    mergeDuplicate(input: MergeFeatureDuplicateInput): Promise<Feature>
    /** Troca só uma seção do doc (painel da feature: notas fixadas, regras de negócio). */
    updateSection(input: UpdateFeatureSectionInput): Promise<Feature>
    /** "Fixar na feature": anexa o texto às notas fixadas. */
    appendFixedNote(input: AppendFeatureFixedNoteInput): Promise<Feature>
    /** Roda a síntese holística agora, sem esperar o debounce. */
    synthesizeNow(featureId: string): Promise<void>
    onUpdated(handler: (feature: Feature) => void): () => void
    onSynthError(handler: (event: FeatureSynthError) => void): () => void
  }
  // Loop da feature (pulso/ledger/métricas). Namespace próprio: o loop tem
  // ciclo de vida e canal de broadcast ('loop:updated') separados de features.
  loop: {
    snapshot(featureId: string): Promise<FeatureLoopSnapshot>
    setPulse(input: SetPulseInput): Promise<FeaturePulse>
    pulseHistory(featureId: string, limit?: number): Promise<FeaturePulse[]>
    appendLedger(input: AppendLedgerInput): Promise<FeatureLedgerEntry>
    listLedger(featureId: string, opts?: ListLedgerOpts): Promise<FeatureLedgerEntry[]>
    declareMetric(input: DeclareMetricInput): Promise<FeatureMetricColumn>
    recordMetricPoint(input: RecordMetricPointInput): Promise<FeatureMetricPoint>
    onUpdated(handler: (payload: { featureId: string }) => void): () => void
  }
  repoDeps: {
    list(projectId: string): Promise<RepoDependency[]>
    // Todas as arestas de todos os projetos (vista de arquitetura global).
    listAll(): Promise<RepoDependency[]>
    create(input: CreateRepoDependencyInput): Promise<RepoDependency>
    update(input: UpdateRepoDependencyInput): Promise<RepoDependency>
    delete(input: { id: string; projectId: string }): Promise<void>
    setRepoPosition(input: {
      repoId: string
      x: number
      y: number
      projectId: string
    }): Promise<void>
    setRepoHub(input: SetRepoHubInput): Promise<void>
    connectHubToAll(input: ConnectHubToAllInput): Promise<RepoDependency[]>
    onUpdated(handler: (event: { projectId: string | null }) => void): () => void
  }
  handoffs: {
    list(opts?: { status?: HandoffStatus | HandoffStatus[] }): Promise<Handoff[]>
    get(id: string): Promise<Handoff | null>
    approve(input: { id: string; composedPrompt?: string }): Promise<Handoff>
    // Cria um handoff na mão (diálogo de nova sessão): persiste o registro com o
    // briefing composto e devolve o apelido resolvido. NÃO spawna — o spawn é do
    // renderer, pelo mesmo dispatch do gate de aprovação.
    createManual(input: CreateManualHandoffInput): Promise<ManualHandoffCreated>
    // Adota uma sessão já aberta como filha: cria o handoff e RELANÇA a sessão
    // (mata a PTY e sobe de novo com --resume + apelido + accept-inbound).
    adoptSession(input: AdoptSessionInput): Promise<AdoptedSession>
    reject(id: string): Promise<Handoff>
    markRunning(input: { id: string; childSessionId: string }): Promise<Handoff>
    fail(input: { id: string; error: string }): Promise<Handoff>
    // Entrega uma mensagem do humano à sessão-filha (texto livre ou resposta a um
    // handoff_ask). Resolve o childSessionId pelo handoffId; rejeita se a filha não
    // estiver viva. Injeta via bracketed-paste (com submit), não write cru.
    sendMessage(input: { id: string; text: string }): Promise<void>
    // Resposta do humano a UM pedido tipado (Room). Resolve human_only.
    answerRequest(input: AnswerHandoffRequestInput): Promise<HandoffRequest>
    // Triagem da fila humana: só exibição (não muda handoff nem pedido).
    dismissAttention(input: { dedupKey: string; requestId?: string }): Promise<void>
    snoozeAttention(input: { dedupKey: string; requestId?: string; until: number }): Promise<void>
    spawnContext(id: string): Promise<HandoffSpawnContext>
    // Feedback humano sobre a utilidade de um handoff concluído (instrumentação).
    setOutcome(input: { id: string; outcome: HandoffOutcome }): Promise<Handoff>
    // Tira o handoff de vista no Crew Dock (carimba dismissedAt). Não altera o
    // status nem encerra a sessão-filha.
    dismiss(id: string): Promise<Handoff>
    // Inverso do dismiss: apaga o carimbo e o card volta ao Crew Dock. É o que o
    // "Desfazer" do toast de dispensa chama.
    undismiss(id: string): Promise<Handoff>
    // Solta a filha do painel: além de carimbar dismissedAt, ZERA o childSessionId
    // — o vínculo mãe→filha deixa de existir e a sessão volta a ser uma sessão
    // normal (strip/switcher, notificações próprias). Não encerra a PTY nem desfaz
    // as permissões restritas com que a filha foi lançada.
    // "Sempre permitir para filhas": deriva a regra do pedido lido da TUI e grava
    // na pref (o main valida; ok:false = comando que não vira regra).
    learnChildRule(input: {
      tool?: string
      command?: string
    }): Promise<{ ok: true; rule: string; added: boolean } | { ok: false; reason: string }>
    release(id: string): Promise<Handoff>
    // Encerrar pelo usuário (ended: true) e o Desfazer dele (false). Recebe a
    // SESSÃO: quem resolve se ela é filha vinculada é o main (null = não é, nada
    // muda). Só carimba o handoff — não mata a PTY nem desvincula.
    setChildEnded(input: { sessionId: string; ended: boolean }): Promise<Handoff | null>
    // Vínculo mãe/filha da sessão na régua única (childLinkState): decide entre
    // "Tornar filha", "Re-vincular", "Trocar mãe" e "Desvincular".
    childLink(sessionId: string): Promise<ChildLinkInfo>
    // Reativa o MESMO handoff de uma filha interrompida/dispensada (opcionalmente
    // com outra mãe), sem criar handoff novo nem reiniciar a sessão viva.
    relinkChild(input: { sessionId: string; motherSessionId?: string }): Promise<Handoff>
    // Troca a mãe de UMA filha (o bastão da mãe move todas).
    setMother(input: { id: string; motherSessionId: string }): Promise<Handoff>
    // Desvincula: o release do painel, resolvido pela sessão; ela volta a ser mãe.
    detachChild(sessionId: string): Promise<Handoff>
    // Retoma um handoff INTERROMPIDO: re-spawna a filha via `claude --resume`,
    // re-injeta o kickoff e devolve o handoff a 'running'. Rejeita se o status não
    // for 'interrupted' ou se o transcript da filha não existir mais.
    resume(id: string): Promise<Handoff>
    // Acorda a filha concluída que dorme (childAsleep): relança com a identidade
    // dela e sem kickoff. O handoff segue done.
    wakeChild(id: string): Promise<WokenHandoffChild>
    // Gate de UI do "Retomar": true só se o handoff está interrompido E o
    // transcript da filha ainda existe (mesma checagem do resume).
    isResumable(id: string): Promise<boolean>
    onUpdated(handler: (payload: unknown) => void): () => void
  }
  aiMemory: {
    query(sessionId: string, query: string): Promise<import('../ai-memory').MemoryResult>
  }
  baton: {
    // Destila o transcript da sessão no briefing que o humano vai editar. Síncrono
    // e caro (claude -p, até 90s): quem chama mostra progresso.
    distill(input: DistillBatonInput): Promise<string>
    // Sobe a sucessora com o briefing APROVADO, no mesmo repo/feature. Herda o papel
    // de filha de handoff quando houver. NÃO encerra a antecessora.
    pass(input: PassBatonInput, onConnecting?: (session: Session) => void): Promise<PassBatonResult>
    cancelConnection(sessionId: string): Promise<boolean>
    onChildrenMissed(handler: (payload: BatonChildrenMissed) => void): () => void
  }
  // Sessões como sistema conectado (mãe→filha, bastão, repos ligados, feature).
  // onUpdated recebe o grafo inteiro já recalculado pelo main.
  // "Essa é a mãe" por conversa (mother_pins) e "Tornar mãe" (promover filha).
  motherPins: {
    list(): Promise<MotherPin[]>
    set(input: SetMotherPinInput): Promise<MotherPin[]>
    importLegacy(input: ImportMotherPinsInput): Promise<MotherPin[]>
    promote(input: PromoteMotherInput): Promise<PromoteMotherResult>
    restartNow(sessionId: string): Promise<void>
    // Pane sem conversa reaberta como conversa nova: o pin do cc que não nasceu passa a ela.
    inherit(input: { fromKey: string; sessionId: string }): Promise<MotherPin[]>
    onUpdated(handler: (pins: MotherPin[]) => void): () => void
    onRestart(handler: (event: MotherRestartEvent) => void): () => void
  }
  sessionGraph: {
    get(): Promise<SessionGraph>
    handoffEvents(input: { handoffId: string }): Promise<HandoffEvent[]>
    onUpdated(handler: (graph: SessionGraph) => void): () => void
    // Uma sessão mandou algo para outra (session-link-pulse): o mapa anima o fio.
    onLinkPulse(handler: (pulse: SessionLinkPulse) => void): () => void
  }
  // Fila única de "precisa de você" (projeção do main). onChanged recebe a lista
  // inteira, coalescida e só quando mudou.
  attention: {
    list(): Promise<AttentionItem[]>
    debug(): Promise<AttentionCounters>
    onChanged(handler: (items: AttentionItem[]) => void): () => void
  }
  // Room da feature: só o que o renderer não tem (timeline, OKR, loop, wakes).
  // null = feature inexistente ou arquivada. onChanged só avisa; o renderer refaz o get.
  room: {
    get(featureId: string): Promise<RoomSnapshot | null>
    onChanged(handler: (e: { featureId: string | null }) => void): () => void
    // Pode o humano iniciar a mãe? MCP, repos da feature, worktree, purpose sugerido.
    motherPreflight(featureId: string, repoId?: string | null): Promise<MotherPreflight>
    // Rejeita com "MCP_NOT_READY: …" quando o MCP não subiu, sem criar sessão.
    startMother(input: StartMotherInput): Promise<StartMotherResult>
  }
  // Mapa de sessões (P8): posições, notas, grupos, propósito e "onde parei".
  canvas: {
    get(input: { scope: string }): Promise<CanvasState>
    setPositions(input: { scope: string; items: CanvasPositionInput[] }): Promise<void>
    setViewStates(input: { scope: string; items: CanvasViewStateInput[] }): Promise<void>
    clearPositions(input: { scope: string }): Promise<void>
    createNote(input: CreateCanvasNoteInput): Promise<CanvasNote>
    updateNote(input: UpdateCanvasNoteInput): Promise<CanvasNote>
    deleteNote(input: { id: string }): Promise<void>
    createGroup(input: CreateSessionGroupInput): Promise<SessionGroup>
    updateGroup(input: UpdateSessionGroupInput): Promise<SessionGroup>
    deleteGroup(input: { id: string }): Promise<void>
    setSessionGroup(input: { sessionId: string; groupId: string | null }): Promise<void>
    setPurpose(input: { sessionId: string; purpose: string | null }): Promise<void>
    summarize(input: { sessionId: string }): Promise<SummarizeSessionResult>
    onUpdated(handler: (event: CanvasUpdatedEvent) => void): () => void
  }
  // Enviar prompt pra qualquer sessão viva sem abri-la (agora ou quando terminar).
  sendTo: {
    send(input: SendPromptInput): Promise<SendPromptResult>
    cancel(id: string): Promise<boolean>
    // Item 'maybe-undelivered' (o app morreu no meio da entrega): o usuário confirma o reenvio.
    resend(id: string): Promise<boolean>
    queue(): Promise<PromptQueueSnapshot>
    // Fim da tela espelhada da PTY; null = sem espelho (shell, codex).
    preview(sessionId: string): Promise<ScreenPreview | null>
    // Saída ao vivo dos cartões abertos do mapa: a lista substitui a anterior (máx. 25).
    subscribeTail(sessionIds: string[]): Promise<void>
    onTail(handler: (update: ScreenTailUpdate) => void): () => void
    listRepoFiles(cwd: string): Promise<RepoFilesResult>
    onQueueUpdated(handler: (snapshot: PromptQueueSnapshot) => void): () => void
  }
  objectives: {
    list(filter?: ObjectiveListFilter): Promise<ObjectiveWithProgress[]>
    get(id: string): Promise<ObjectiveDetail | null>
    overview(): Promise<OverviewData>
    create(input: CreateObjectiveInput): Promise<Objective>
    update(input: UpdateObjectiveInput): Promise<Objective>
    archive(id: string): Promise<void>
    createKeyResult(input: CreateKeyResultInput): Promise<KeyResult>
    updateKeyResult(input: UpdateKeyResultInput): Promise<KeyResult>
    deleteKeyResult(id: string): Promise<void>
    // Payload varia por mutação (Objective completo, ou marcador {id, archived}
    // / {keyResultId, ...}) — o renderer trata como sinal de recarga.
    onUpdated(handler: (payload: unknown) => void): () => void
  }
  tasks: {
    list(filter?: TaskListFilter): Promise<Task[]>
    get(id: string): Promise<Task | null>
    listByParent(parentType: TaskParentType, parentId: string): Promise<Task[]>
    create(input: CreateTaskInput): Promise<Task>
    update(input: UpdateTaskInput): Promise<Task>
    delete(id: string): Promise<void>
    setLinks(taskId: string, links: TaskLink[]): Promise<Task>
    reorder(taskId: string, position: number): Promise<Task>
    // Payload varia por mutação (Task completa ou marcador {id, deleted}) —
    // o renderer trata como sinal de recarga. Mutações com parent
    // objective/key_result também emitem 'objective:updated' com {id}.
    onUpdated(handler: (payload: unknown) => void): () => void
  }
  diagrams: {
    // Sem a cena: lista leve. status default 'active'; 'all' inclui arquivados.
    list(filter?: DiagramListFilter): Promise<DiagramMeta[]>
    get(id: string): Promise<Diagram | null>
    // Cria a cabeça + versão 1 numa transação.
    create(input: CreateDiagramInput): Promise<Diagram>
    // Modelo de shared/diagram-templates; o main posiciona com ELK.
    createFromTemplate(templateId: string): Promise<Diagram>
    // Sempre atualiza a cabeça; snapshot=true bumpa versão e grava histórico
    // (cap de 30 snapshots por diagrama).
    updateScene(input: UpdateDiagramSceneInput): Promise<Diagram>
    rename(id: string, title: string): Promise<Diagram>
    archive(id: string): Promise<Diagram>
    unarchive(id: string): Promise<Diagram>
    // Delete direto (a UI confirma; o two-step archive→delete é regra do MCP).
    delete(id: string): Promise<void>
    link(input: DiagramLink): Promise<DiagramLink[]>
    unlink(input: DiagramLink): Promise<DiagramLink[]>
    listVersions(diagramId: string): Promise<DiagramVersionMeta[]>
    getVersion(diagramId: string, version: number): Promise<DiagramVersion | null>
    // Git-revert: copia o snapshot pra cabeça e grava versão NOVA — o
    // histórico nunca é reescrito.
    restoreVersion(diagramId: string, version: number, author?: DiagramAuthor): Promise<Diagram>
    // Só o preview: não versiona nem bumpa updated_at.
    setThumbnail(id: string, dataUrl: string): Promise<void>
    // Arquiva numa pasta do hub (null = sem pasta). Não bumpa updated_at.
    move(id: string, folderId: string | null): Promise<Diagram>
    foldersList(): Promise<DiagramFolder[]>
    folderCreate(input: CreateDiagramFolderInput): Promise<DiagramFolder>
    folderUpdate(id: string, input: UpdateDiagramFolderInput): Promise<DiagramFolder>
    // Os diagramas da pasta ficam sem pasta (ON DELETE SET NULL).
    folderDelete(id: string): Promise<void>
    // Payload = Diagram completo.
    onUpdated(handler: (payload: unknown) => void): () => void
    // Payload = { folderId: string | null } — sinal de recarga das pastas.
    onFoldersUpdated(handler: (payload: unknown) => void): () => void
    // Payload = { id }.
    onDeleted(handler: (payload: unknown) => void): () => void
    // Payload = { diagramId, links }.
    onLinksUpdated(handler: (payload: unknown) => void): () => void
    // Biblioteca de shapes (.excalidrawlib) — GLOBAL, compartilhada entre
    // diagramas. replace é o caminho do onLibraryChange do editor (array
    // completo, na ordem do painel); installUrl baixa no main (15s/5MB).
    library: {
      get(): Promise<DiagramLibraryItem[]>
      replace(items: DiagramLibraryItem[]): Promise<DiagramLibraryItem[]>
      remove(id: string): Promise<DiagramLibraryItem[]>
      installUrl(url: string): Promise<InstallDiagramLibraryResult>
      catalog(): Promise<DiagramLibraryCatalogState>
      installCatalog(catalogId: string): Promise<InstallDiagramLibraryResult>
      removeCatalog(catalogId: string): Promise<DiagramLibraryItem[]>
      // Payload = { items: DiagramLibraryItem[] }.
      onUpdated(handler: (payload: unknown) => void): () => void
    }
  }
  notifications: {
    onEvent(handler: (event: NotificationEvent) => void): () => void
    /** Clique na notificação NATIVA: o main pede pro renderer abrir/focar a sessão. */
    onOpenSession(handler: (ccSessionId: string) => void): () => void
  }
  mcp: {
    status(): Promise<McpStatus>
    // Gestão dos MCP servers do CLI claude (user + projeto). Listagem lê os
    // arquivos de config; add/remove fazem shell-out validado a `claude mcp`.
    listServers(): Promise<McpServerEntry[]>
    addServer(input: McpAddInput): Promise<McpActionResult>
    removeServer(input: McpRemoveInput): Promise<McpActionResult>
  }
  sync: {
    status(): Promise<SyncStatus>
    configure(input: SyncConfigureInput): Promise<SyncStatus>
    setProjectsRoot(input: SyncSetProjectsRootInput): Promise<SyncStatus>
    now(): Promise<SyncNowResult>
    exportForce(): Promise<SyncNowResult>
    importForce(): Promise<SyncNowResult>
    resolveConflict(input: SyncResolveConflictInput): Promise<SyncNowResult>
    // Backup manual em .zip (independente do git; abre dialog no main).
    backupExport(): Promise<SyncBackupResult>
    backupImport(): Promise<SyncBackupResult>
  }
  perf: {
    /** CM_PERF=1 no ambiente do app. Falso: o renderer não mede nem envia nada. */
    enabled: boolean
    /**
     * Envia o resumo da janela de medição ao main (canal `perf:renderer`, sem
     * resposta). Ele sai na próxima linha `[perf]`, em `renderer`.
     */
    report(summary: PerfRendererSummary): void
    /**
     * Marca de fase de um cenário e2e: o main fecha a janela corrente da sonda e
     * etiqueta as linhas `[perf]` seguintes com `phase`. Resolve quando a linha
     * da janela fechada já foi emitida. Sem CM_PERF não faz nada.
     */
    drain(phase: string): Promise<void>
  }
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    isMaximized(): Promise<boolean>
    onMaximizeChange(handler: (maximized: boolean) => void): () => void
  }
  design: DesignApi
}
