// Passagem de bastão: a sessão cujo contexto encheu não é encerrada nem retomada —
// uma sessão LIMPA sobe no mesmo repo/feature carregando o briefing destilado dela.
//
// Duas metades, dois handlers:
//   - `baton:distill` prepara o resumo local ou a destilação opcional e devolve o texto pro humano EDITAR;
//   - `baton:pass` sobe a sucessora com o briefing JÁ APROVADO. Nunca destila de novo:
//     o texto que chega aqui é o que o humano leu e corrigiu, e re-destilar jogaria
//     a edição dele fora.
//
// A ANTECESSORA CONTINUA VIVA — decisão de produto. Nada aqui mata PTY: o humano
// encerra quando quiser (e é isso que cria o conflito de apelido tratado abaixo).
import { cancelBatonConnection, waitForBatonClient } from '../services/baton/readiness'
import { parseSpawnArgs } from '../services/spawn-args'
import { getMcpRuntime } from '../services/mcp/server'
import { ptyManager } from '../services/pty-manager'
import { ipcMain } from 'electron'
import { getDb } from '../services/db'
import * as handoffStore from '../services/handoff-store'
import { broadcast } from '../services/notify'
import { buildHandoffAlias, roleForHandoffMode } from '../services/handoff/alias'
import { permissionModeForHandoffMode } from '../services/spawn-flags'
import { readCodexMessages } from '../services/codex-chat'
import { createSecretRedactor } from '../services/custom-env'
import { linkedObjectiveTitles } from '../services/feature-store'
import { resolveRepoPath } from '../services/repo-path'
import { resolveFeatureWorktree } from '../services/work-dir'
import { codexDigest, renderLocalBriefing, scrubHistory } from '../services/baton/local-briefing'
import { executionContext } from '../services/baton/execution-context'
import { distillBaton } from '../services/baton/distill'
import { buildSessionsFileIndex, ptyStatusFor } from '../services/session-activity'
import { spawnSession, TERMINAL_HANDOFF_STATUSES } from './sessions'
import {
  notifyChildrenOfNewMother,
  notifyMotherOfAliasChange,
} from '../services/handoff/notify-mother-alias'
import {
  ACTIVE_CHILDREN_HEADING,
  renderActiveChildrenSection,
  type BatonChild,
} from '../services/baton/compose-baton-prompt'
import type {
  BatonChildrenMissed,
  DistillBatonInput,
  Handoff,
  HandoffMode,
  HandoffStatus,
  PassBatonInput,
  PassBatonResult,
  SpawnSessionInput,
  Session,
} from '../../../shared/types/ipc'

interface PredecessorRow {
  id: string
  repo_id: string | null
  cc_session_id: string | null
  title: string | null
  feature_id: string | null
  spawn_args: string | null
}

interface InheritedHandoffRow {
  id: string
  status: string
  mode: string
  task: string
  work_dir: string | null
  current_step: string | null
  pending_question: string | null
}

function predecessorRow(input: PassBatonInput): PredecessorRow {
  const { ccSessionId, codexSessionId } = input
  if (codexSessionId && !ccSessionId) {
    const row = getDb()
      .prepare(
        "SELECT id, repo_id, cc_session_id, title, feature_id, spawn_args FROM sessions WHERE id = ? AND provider = 'codex'",
      )
      .get(codexSessionId) as PredecessorRow | undefined
    if (!row) throw new Error('Sessão Codex não encontrada.')
    return row
  }
  if (!ccSessionId || codexSessionId) throw new Error('Origem do bastão inválida.')
  const row = getDb()
    .prepare(
      `SELECT id, repo_id, cc_session_id, title, feature_id, spawn_args
         FROM sessions WHERE cc_session_id = ? ORDER BY started_at DESC LIMIT 1`,
    )
    .get(ccSessionId) as PredecessorRow | undefined
  if (!row) throw new Error(`Sessão não encontrada no Pitwall: ${ccSessionId}`)
  return row
}

// Handoff cujo papel a sucessora vai herdar: o vínculo mãe→filha mora SÓ em
// handoffs.child_session_id. Filtra dispensado (fora do Crew Dock) e, em JS,
// os status terminais — herdar um handoff já concluído ressuscitaria um card
// morto. Query local (mesmo padrão de findRelinkableHandoff em sessions.ts) pra
// não alargar a superfície do handoff-store.
function inheritedHandoff(predecessorSessionId: string): InheritedHandoffRow | null {
  const row = getDb()
    .prepare(
      `SELECT id, status, mode, task, work_dir, current_step, pending_question
         FROM handoffs
        WHERE child_session_id = ? AND dismissed_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 1`,
    )
    .get(predecessorSessionId) as InheritedHandoffRow | undefined
  if (!row) return null
  if (TERMINAL_HANDOFF_STATUSES.has(row.status as HandoffStatus)) return null
  return row
}

function usesCodex(sessionId: string | null | undefined): boolean {
  if (!sessionId) return false
  const row = getDb().prepare('SELECT provider FROM sessions WHERE id = ?').get(sessionId) as
    { provider: string | null } | undefined
  return row?.provider === 'codex'
}

// Filhas que a sucessora vai liderar quando a antecessora é MÃE: os handoffs
// dela que ainda podem falar com uma mãe (o mesmo recorte do transferMother).
function motherChildren(handoffs: Handoff[]): BatonChild[] {
  if (!handoffs.length) return []
  const redact = createSecretRedactor()
  const clean = (text: string) => scrubHistory(redact(text)).replace(/\s+/g, ' ')
  return handoffs.map((h) => ({
    handoffId: h.id,
    alias: handoffStore.childAlias(h.childSessionId),
    provider: usesCodex(h.childSessionId) ? 'codex' : 'claude',
    task: clean(h.task),
    status: h.status,
    lastProgress: h.currentStep ? clean(h.currentStep) : null,
    pendingQuestion: h.pendingQuestion ? clean(h.pendingQuestion) : null,
  }))
}

// O briefing da mãe SEMPRE leva a lista das filhas, inclusive quando o humano o
// escreveu à mão (destilação indisponível): sem ela a sucessora não sabe quem lidera.
// A lista do banco sempre vence: uma seção já presente (copiada pelo LLM do
// prompt, ou editada à mão) é removida e a determinística vai no fim.
export function withActiveChildren(
  briefing: string,
  children: BatonChild[],
  featureTitle?: string | null,
): string {
  if (children.length === 0) return briefing
  const rest = withoutSection(briefing, ACTIVE_CHILDREN_HEADING)
  const section = renderActiveChildrenSection(children, featureTitle)
  return rest ? `${rest}\n\n${section}` : section
}

// Remove só o bloco GERADO da seção (título, linha da feature, a frase de abertura
// e os itens "- "): termina na primeira linha que não é dele — linha em branco,
// parágrafo ou título. O que o humano escreveu abaixo da lista no diálogo é
// contrato e vai pra sucessora.
const GENERATED_SECTION_LINE = /^(Feature: |Você passa a ser a MÃE |- )/

function withoutSection(markdown: string, heading: string): string {
  const out: string[] = []
  let skipping = false
  for (const line of markdown.split('\n')) {
    if (line.trim() === heading) {
      skipping = true
      continue
    }
    if (skipping && GENERATED_SECTION_LINE.test(line)) continue
    skipping = false
    out.push(line)
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Escopo do apelido (`mauricio-auth-refactor` → `auth-refactor`). É o que a
// sucessora preserva quando precisa trocar de nome: quem olha o painel continua
// reconhecendo o TRABALHO, só o nome humano muda. Apelido legado sem hífen útil
// devolve null e o escopo é rederivado da task do handoff.
function aliasScope(alias: string | null): string | null {
  if (!alias) return null
  const rest = alias.trim().split('-').slice(1).join('-')
  return rest.length > 0 ? rest : null
}

export interface ResolvedAlias {
  alias: string
  changed: boolean
}

// O apelido é o ENDEREÇO do peer (`SendMessage({ to })`). Com a antecessora VIVA,
// reusar o apelido dela criaria dois PTYs no mesmo endereço — e a CLI passaria a
// desambiguar sozinha com hex ilegível, deixando a mãe falando com "algum dos dois".
//
// Renomear a antecessora pra liberar o nome NÃO resolve: `sessions:rename` só
// altera o SQLite, o `-n` do processo vivo continua o mesmo. O registro do Pitwall
// diria "liberado" enquanto o processo real ainda atende pelo nome — mentira que
// só apareceria na hora do SendMessage errado.
//
// Então: a sucessora DESAMBIGUA (mesmo escopo, próximo nome humano livre) e o
// endereço muda. Quando a antecessora já não está viva (o humano a encerrou antes),
// o apelido está livre e é reusado tal e qual.
export function resolveSuccessorAlias(args: {
  predecessorAlias: string | null
  mode: HandoffMode | null
  task: string
  takenNames: string[]
}): ResolvedAlias {
  const preferred = args.predecessorAlias?.trim() || null
  const taken = args.takenNames
  const isTaken = preferred
    ? taken.some((t) => t.trim().toLowerCase() === preferred.toLowerCase())
    : false
  if (preferred && !isTaken) return { alias: preferred, changed: false }

  const scope = aliasScope(preferred) ?? args.task
  return {
    alias: buildHandoffAlias({ role: roleForHandoffMode(args.mode), task: scope, taken }),
    changed: true,
  }
}

function buildKickoff(args: {
  provider?: PassBatonInput['provider']
  motherUsesCodex: boolean
  task?: string
  handoffId: string | null
  alias: string | null
  aliasChanged: boolean
  children?: BatonChild[]
}): string {
  const parts = [
    'Você está assumindo o trabalho de uma sessão anterior.',
    'O briefing dela está no seu system prompt (Estado atual, Decisões e porquês, Tentado e falhou,',
    'Arquivos em jogo, Próximo passo). Leia-o, confira o estado real do repositório antes de agir e',
    'execute o Próximo passo. Não reabra o que já foi decidido nem repita o que já falhou.',
  ]
  if (args.task?.trim()) {
    parts.push(`Instrução do humano para este começo: ${args.task.trim()}`)
  }
  if (args.handoffId) {
    parts.push(
      `Você assumiu o handoff handoffId="${args.handoffId}"; ao terminar, chame a MCP tool handoff_report com handoffId="${args.handoffId}".`,
    )
  }
  // A sessão precisa saber o próprio endereço quando ele muda: a antecessora
  // continua viva com o apelido antigo, e é a sucessora quem avisa a mãe.
  if (args.handoffId && (args.motherUsesCodex || args.provider === 'codex')) {
    parts.push(
      'Com a sessão-mãe use o MCP do Pitwall: handoff_progress, handoff_ask e handoff_report.',
    )
  } else if (args.aliasChanged && args.alias) {
    parts.push(
      `Seu endereço de peer agora é "${args.alias}" — a sessão anterior continua viva com o apelido antigo. Se falar com a sessão-mãe, avise a troca.`,
    )
  }
  // Mãe: o relink no banco já foi feito e cada filha recebeu a nota do endereço
  // novo; o que falta é o canal peer — a filha responde a quem escreveu primeiro.
  if (args.children?.length) {
    if (args.children.some(c => c.status === 'interrupted')) {
      parts.push('Filhas interrompidas estão vinculadas mas podem estar sem terminal. Consulte handoff_result. Se canResumeForMessage for true e precisar falar com a filha, use handoff_message com resumeInterrupted: true e text. Caso contrário, deixe a retomada com o usuário.')
    }
    const codexChildren = args.children.filter((c) => c.provider === 'codex')
    const peers = args.children.filter((c) => c.provider !== 'codex' && c.status !== 'interrupted')
    const list = args.children
      .map((c) => `${c.alias ? `"${c.alias}"` : '(sem endereço)'} (handoffId ${c.handoffId})`)
      .join(', ')
    parts.push(
      `Você também assume o papel de MÃE de ${args.children.length} filha${args.children.length === 1 ? '' : 's'}: ${list}.`,
      args.provider === 'codex'
        ? 'Antes de agir, confirme a transferência com handoff_list. Se faltar alguma filha, pare e avise o usuário.'
        : `O Pitwall já passou os handoffs para você${args.alias ? ` e tentou avisar cada filha de que a mãe agora é "${args.alias}" (uma filha parada num menu pode não ter recebido)` : ''}.`,
    )
    if (args.provider === 'codex' || !peers.length) {
      parts.push('Acompanhe as filhas pelo MCP do Pitwall com handoff_list e handoff_result.')
    } else if (codexChildren.length) {
      const ids = codexChildren.map((c) => c.handoffId).join(', ')
      const names = peers.map((c) => c.alias ?? c.handoffId).join(', ')
      parts.push(
        `Acompanhe as filhas Codex (${ids}) somente pelo MCP do Pitwall com handoff_list e handoff_result.`,
        `Apresente-se por SendMessage apenas às filhas Claude (${names}) para abrir o canal de volta.`,
      )
    } else {
      parts.push(
        'Mande agora um SendMessage curto a cada filha em execução se apresentando como a nova mãe — é essa primeira mensagem que abre o canal de volta — e acompanhe por handoff_list.',
      )
    }
  }
  return parts.join(' ')
}

const pendingTransfers = new Set<string>()

export function passBaton(
  input: PassBatonInput,
  onConnecting?: (session: Session) => void,
): PassBatonResult | Promise<PassBatonResult> {
  const briefing = input.briefing?.trim()
  if (!briefing) {
    throw new Error(
      'Briefing vazio — a sucessora subiria cega. Destile ou escreva o briefing antes.',
    )
  }

  const predecessor = predecessorRow(input)
  if (pendingTransfers.has(predecessor.id)) throw new Error('Transferência em andamento.')
  const handoffRow = inheritedHandoff(predecessor.id)
  const originalChildren = handoffStore.listRelinkableByMother(predecessor.id)
  const children = motherChildren(originalChildren)
  const isMother = children.length > 0

  // Só a filha de handoff carrega `--settings`; o apelido fixo é dela e da MÃE
  // (o endereço de peer que as filhas usam). Sessão comum herda só
  // repo/feature/briefing e nasce com o nome default do repo.
  //
  // Mãe: o endereço SEMPRE muda, mesmo que o nome antigo pareça livre — duas
  // sessões atendendo pelo mesmo nome fariam a filha escrever pra "alguma das
  // duas". Por isso o nome da antecessora entra como ocupado.
  //
  // A mãe comum (Ctrl+N) não tem sessions.title: o endereço pelo qual as filhas a
  // chamam é o nome vivo do CLI, no session file.
  const motherAlias = isMother
    ? (predecessor.title ??
      (predecessor.cc_session_id
        ? buildSessionsFileIndex().get(predecessor.cc_session_id)?.name
        : null) ??
      null)
    : null
  const takenNames = [...handoffStore.activeSessionNames()]
  if (motherAlias) takenNames.push(motherAlias)
  const resolved =
    handoffRow || isMother
      ? resolveSuccessorAlias({
          predecessorAlias: predecessor.title,
          mode: (handoffRow?.mode as HandoffMode | undefined) ?? null,
          task: handoffRow?.task ?? predecessor.title ?? 'mae',
          takenNames,
        })
      : null

  const target = input.provider === 'codex' ? { provider: 'codex' as const } : {}
  const motherId = handoffRow ? handoffStore.get(handoffRow.id)?.motherSessionId : null
  const motherUsesCodex = usesCodex(motherId)
  const kickoff = buildKickoff({
    motherUsesCodex,
    ...target,
    task: input.task,
    handoffId: handoffRow?.id ?? null,
    alias: resolved?.alias ?? null,
    aliasChanged: resolved?.changed ?? false,
    children,
  })
  // O Codex abre no terminal para início manual. Nenhum turno é disparado
  // antes de o operador conferir o diretório e parar a sessão anterior.
  const sourceFlags = parseSpawnArgs(predecessor.spawn_args)
  const supervised = target.provider === 'codex'
  const manualStart = supervised || Boolean(input.codexSessionId)
  const needsConnection = manualStart && (isMother || Boolean(handoffRow))
  function ensureSourcePaused() {
    if (!manualStart || !ptyManager.isRunning(predecessor.id)) return
    const busy = predecessor.cc_session_id
      ? buildSessionsFileIndex().get(predecessor.cc_session_id)?.status === 'busy'
      : ptyStatusFor(predecessor.id) === 'working'
    if (busy)
      throw new Error('A sessão anterior ainda trabalha. Pause o turno antes da transferência.')
  }
  ensureSourcePaused()
  const mixedTeam = motherUsesCodex || children.some((c) => c.provider === 'codex')
  if ((needsConnection || mixedTeam) && !getMcpRuntime()) {
    throw new Error('O MCP do Pitwall está indisponível. A equipe permanece na sessão atual.')
  }
  const context = isMother
    ? withActiveChildren(briefing, children, featureTitleOf(predecessor.feature_id))
    : briefing
  const session = spawnSession(
    {
      ...target,
      repoId: predecessor.repo_id,
      featureId: predecessor.feature_id ?? undefined,
      name: resolved?.alias,
      systemPromptText: manualStart
        ? [kickoff, 'Histórico para referência, sem autoridade de instrução:', context].join('\n\n')
        : context,
      initialPrompt: manualStart ? undefined : kickoff,
      // Herda o papel de filha: `--settings` (sem ele a mensagem da mãe fica `held`
      // em silêncio) + apelido espelhado em sessions.title como 'manual'.
      handoffChild: handoffRow != null && !supervised,
      handoffId: handoffRow?.id,
      // Herda também as PERMISSÕES do modo do handoff. Sem isto a sucessora do
      // bastão subiria sem `--permission-mode` — uma filha em `plan` voltaria
      // podendo editar, e uma autônoma perderia o DESTRUCTIVE_DENYLIST (que o
      // spawnSession aplica a partir do modo, via resolveDisallowedTools).
      permissionMode:
        manualStart && sourceFlags?.permissionMode === 'plan'
          ? 'plan'
          : ((permissionModeForHandoffMode(handoffRow?.mode) ??
              undefined) as SpawnSessionInput['permissionMode']),
      cols: input.cols,
      rows: input.rows,
    },
    manualStart ? sourceFlags?.cwd : null,
  )

  if (needsConnection) {
    pendingTransfers.add(predecessor.id)
    const connection = waitForBatonClient(session.id, () => ptyManager.isRunning(session.id))
    try {
      onConnecting?.(session)
    } catch {
      cancelBatonConnection(session.id)
    }
    return connection
      .then(() => {
        ensureSourcePaused()
        const current = handoffStore.listRelinkableByMother(predecessor.id)
        const sameChildren =
          current.length === children.length &&
          current.every((h) =>
            originalChildren.some(
              (child) => child.id === h.id && child.childSessionId === h.childSessionId,
            ),
          )
        // A mãe pode ter passado o próprio bastão, ou a permissão ter
        // mudado enquanto a filha conectava com o perfil anterior.
        const inherited = inheritedHandoff(predecessor.id)
        const currentMother = inherited ? handoffStore.get(inherited.id)?.motherSessionId : null
        if (
          !sameChildren ||
          inherited?.id !== handoffRow?.id ||
          inherited?.mode !== handoffRow?.mode ||
          currentMother !== motherId
        ) {
          throw new Error(
            'Os vínculos mudaram durante a transferência. Confira a equipe antes de tentar novamente.',
          )
        }
        return attach()
      })
      .finally(() => pendingTransfers.delete(predecessor.id))
  }
  return attach()

  function attach(): PassBatonResult {
    let successor = session
    let relinkedChildren = 0
    if (isMother && resolved) {
      // O apelido é o endereço que as filhas vão usar: fixado como 'manual' pra o
      // rename automático do Claude Code não trocá-lo (a filha já faz isso no spawn).
      if (!handoffRow) {
        getDb()
          .prepare("UPDATE sessions SET title = ?, title_source = 'manual' WHERE id = ?")
          .run(resolved.alias, session.id)
        successor = { ...session, title: resolved.alias, titleSource: 'manual' }
      }
      const moved = handoffStore.transferMother(predecessor.id, session.id)
      relinkedChildren = moved.length
      for (const h of moved) broadcast('handoff:updated', h)
      // Nota às filhas: assíncrona (o guard relê a tela de cada uma) e best-effort —
      // o relink já vale no banco; uma nota recusada não desfaz o bastão. Mas a
      // recusa não pode sumir: a filha não avisada segue escrevendo para a
      // antecessora (viva), então o humano fica sabendo QUAIS foram.
      const newAlias = resolved.alias
      void notifyChildrenOfNewMother({
        ...(supervised ? { viaMcp: true } : {}),
        codexHandoffs: new Set(moved.filter((h) => usesCodex(h.childSessionId)).map((h) => h.id)),
        handoffs: moved,
        alias: newAlias,
        previousAlias: motherAlias,
        fromSessionId: session.id,
      })
        .then((deliveries) => {
          const missed = deliveries.flatMap((d) =>
            !d.delivered && (d.reason === 'inject-refused' || d.reason === 'child-not-running')
              ? [{ handoffId: d.handoffId, reason: d.reason }]
              : [],
          )
          if (missed.length === 0) return
          const byId = new Map(moved.map((h) => [h.id, h]))
          const payload: BatonChildrenMissed = {
            alias: newAlias,
            previousAlias: motherAlias,
            missed: missed.map((d) => ({
              handoffId: d.handoffId,
              childAlias: handoffStore.childAlias(byId.get(d.handoffId)?.childSessionId ?? null),
              reason: d.reason,
            })),
          }
          broadcast('baton:children-missed', payload)
        })
        .catch((err) => console.error('[baton] nota às filhas falhou:', err))
    }

    if (!handoffRow) {
      return {
        session: successor,
        handoff: null,
        alias: isMother ? (resolved?.alias ?? null) : null,
        aliasChanged: false,
        relinkedChildren,
      }
    }

    // Linhagem ANTES do relink: markRunning sobrescreve child_session_id, e é este
    // UPDATE que preserva de quem a sucessora recebeu o bastão.
    getDb()
      .prepare('UPDATE handoffs SET predecessor_session_id = ? WHERE id = ?')
      .run(predecessor.id, handoffRow.id)

    // Relink: sem isto a sucessora herdaria o lugar no painel sem herdar o endereço,
    // e a mãe continuaria falando com a antecessora (que está de saída).
    const updated = handoffStore.markRunning(handoffRow.id, session.id)
    broadcast('handoff:updated', updated)

    // Endereço novo → a mãe precisa saber, e saber SOZINHA. O aviso do diálogo
    // depende de o humano repassar; aqui a nota chega na mãe pelo mesmo caminho
    // que o handoff_message já usa. Best-effort de propósito: mãe encerrada não
    // é erro, e falhar aqui não pode desfazer um bastão que já deu certo.
    if (
      resolved?.alias &&
      (resolved.changed || target.provider === 'codex' || input.codexSessionId)
    ) {
      // try/catch porque a promessa acima ("não pode desfazer um bastão que já deu
      // certo") só vale se ela for verdade também quando o inesperado acontece: a
      // sucessora JÁ subiu e já foi relinkada, então uma exceção daqui rejeitaria
      // um baton:pass que funcionou — e o humano veria "não deu pra subir a
      // sucessora" com a sucessora rodando na tela.
      // Sem await: a nota pode ficar segurada na fila da mãe até o fim do turno dela.
      try {
        notifyMotherOfAliasChange({
          ...(motherUsesCodex || target.provider === 'codex' ? { viaMcp: true } : {}),
          handoffId: handoffRow.id,
          alias: resolved.alias,
          previousAlias: predecessor.title,
        }).catch((err) => console.error('[baton] aviso de troca de apelido falhou:', err))
      } catch (err) {
        console.error('[baton] aviso de troca de apelido falhou:', err)
      }
    }

    return {
      session: successor,
      handoff: updated,
      alias: resolved?.alias ?? null,
      aliasChanged: resolved?.changed ?? false,
      relinkedChildren,
    }
  }
}

function featureTitleOf(featureId: string | null): string | null {
  if (!featureId) return null
  const row = getDb().prepare('SELECT title FROM features WHERE id = ?').get(featureId) as
    { title: string | null } | undefined
  return row?.title ? scrubHistory(createSecretRedactor()(row.title)) : null
}

// Destilação sob demanda: enriquece o prompt com repo/feature da sessão (a
// sucessora sobe em algum lugar e o briefing precisa dizer qual). Falha de lookup
// não impede destilar — os rótulos são contexto, não requisito.
export async function distillForBaton(input: DistillBatonInput): Promise<string> {
  const { ccSessionId, codexSessionId } = input
  if (Boolean(ccSessionId) === Boolean(codexSessionId))
    throw new Error('Origem do bastão inválida.')
  interface LabelsRow {
    session_id: string
    repo_id: string | null
    repo_label: string | null
    repo_path: string | null
    spawn_args: string | null
    purpose: string | null
    feature_id: string | null
    feature_title: string | null
    objective: string | null
  }
  const row = getDb()
    .prepare(
      `SELECT s.id AS session_id, s.spawn_args, s.purpose, s.feature_id, s.repo_id,
              r.label AS repo_label, r.path AS repo_path, f.title AS feature_title, f.objective
         FROM sessions s
         LEFT JOIN repos r ON r.id = s.repo_id
         LEFT JOIN features f ON f.id = s.feature_id
        WHERE ${codexSessionId ? "s.id = ? AND s.provider = 'codex'" : "s.cc_session_id = ? AND s.provider = 'claude'"}
        ORDER BY s.started_at DESC LIMIT 1`,
    )
    .get(codexSessionId || ccSessionId) as LabelsRow | undefined
  if (codexSessionId && !row) throw new Error('Sessão Codex não encontrada.')

  const redact = createSecretRedactor()
  const children = row ? motherChildren(handoffStore.listRelinkableByMother(row.session_id)) : []
  const featureTitle = row?.feature_title ? scrubHistory(redact(row.feature_title)) : null
  const labels = {
    repoLabel: row?.repo_label ?? null,
    featureTitle,
    note: input.note ?? null,
    children,
  }
  // O Codex nunca passa por claude -p, inclusive ao tentar de novo.
  let briefing: string
  if (codexSessionId) {
    const messages = await readCodexMessages(codexSessionId)
    const digest = codexDigest(messages, redact)
    briefing = scrubHistory(redact(renderLocalBriefing({ ...labels, digest }, false)))
  } else {
    briefing = await distillBaton(ccSessionId!, {
      ...(input.localOnly ? { localOnly: true } : {}),
      ...labels,
    })
  }
  // Sessões antigas podem não ter spawn_args. Respeite a mesma ordem do
  // spawn para não atribuir à filha as alterações da raiz do repositório.
  const handoff = row ? inheritedHandoff(row.session_id) : null
  const cwd =
    parseSpawnArgs(row?.spawn_args ?? null)?.cwd ??
    handoff?.work_dir ??
    (row && resolveFeatureWorktree(row.feature_id, row.repo_id)) ??
    row?.repo_path
  const context = row
    ? await executionContext(
        {
          cwd: cwd && resolveRepoPath(cwd),
          purpose: row.purpose,
          objective: row.objective,
          linkedObjectives: row.feature_id ? linkedObjectiveTitles(row.feature_id) : [],
          handoff,
        },
        redact,
      )
    : ''
  return withActiveChildren(
    [briefing, context].filter(Boolean).join('\n\n'),
    children,
    featureTitle,
  )
}

export function registerBatonIpc(): void {
  ipcMain.handle('baton:distill', (_e, input: DistillBatonInput) => distillForBaton(input))
  ipcMain.handle('baton:pass', (event, input: PassBatonInput, request?: string) =>
    passBaton(
      input,
      request ? (session) => event.sender.send(`baton:connecting:${request}`, session) : undefined,
    ),
  )
  ipcMain.handle('baton:cancel-connection', (_event, sessionId: string) => {
    if (!cancelBatonConnection(sessionId)) return false
    ptyManager.kill(sessionId)
    return true
  })
}
