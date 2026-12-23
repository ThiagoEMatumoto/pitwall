// Context-engineering do handoff cross-repo: monta o prompt PT-BR estruturado que
// a sessão-filha recebe. Função PURA (sem I/O) — toda a info chega via args, para
// ser trivialmente testável. Segue o template de prompt-templates.md do usuário
// (Contexto / Tarefa / Restrições / Reporte), com o briefing de peer por cima:
// quem a filha é, com quem fala e como escala um bloqueio.

import { describeEdge, type KindEdge } from '../architecture/kind-phrase'
import type { AgentProviderId, HandoffMode } from '../../../../shared/types/ipc'
import { HANDOFF_CHILD_ALLOW, PROTECTED_BRANCHES } from '../spawn-flags'
import { hasSendMessage } from './peer-channel'

// HandoffEdge é a aresta orientada ao repo-mãe (ver KindEdge no módulo compartilhado).
//   'from-mother': a aresta sai do repo-mãe (mãe → este repo).
//   'to-mother':   a aresta entra no repo-mãe (este repo → mãe).
export type HandoffEdge = KindEdge

export const HANDOFF_ROLES = {
  investigate:
    'Investigação. Reproduza o problema, localize a causa e separe evidências de hipóteses.',
  implement: 'Implementação. Cubra a falha com teste e valide a mudança mínima no fluxo real.',
  test: 'Testes. Verifique o caminho principal, falhas e regressões. Registre os comandos e resultados.',
  review:
    'Revisão independente. Confira o diff e os testes. Informe riscos por gravidade, arquivo e linha.',
  architecture:
    'Arquitetura. Compare alternativas, contratos, riscos e reversibilidade. Recomende uma opção.',
  design: 'Design. Verifique estados, acessibilidade e tamanhos de tela no app quando possível.',
}

export interface ComposeHandoffArgs {
  role?: keyof typeof HANDOFF_ROLES
  targetRepoLabel: string
  targetRepoPath: string
  motherRepoLabel?: string
  task: string
  edges: HandoffEdge[]
  featureTitle?: string | null
  // Texto livre que a mãe passou em session_handoff({ context }). Sem esta seção
  // ele era gravado em context_json e nunca chegava à filha.
  context?: string | null
  handoffId: string
  // Apelido endereçável da filha (`<nome>-<escopo>`). É o `-n <name>` do spawn e
  // o `to` do SendMessage — a filha precisa saber o próprio, senão não consegue
  // se referir a si mesma nem entender por que foi chamada assim.
  alias: string
  // Modo de permissão com que a filha sobe — molda as restrições do prompt.
  mode?: HandoffMode
  // Provedor da filha e o da mãe: o par decide o canal (peer-channel.ts).
  provider?: AgentProviderId
  motherProvider?: AgentProviderId
  // Onde a filha trabalha (child-worktree.ts). Ausente = não resolvido.
  workspace?: { workDir: string; branch: string | null; created: boolean; warning?: string }
}

const PEER_CHANNELS = [
  '- Seu interlocutor é o remetente da primeira mensagem que você receber. Para responder, copie o `from` da <cross-session-message> para o `to` do SendMessage.',
  '- Você NÃO fala com o humano. Nenhuma pergunta sua vai para ele direto.',
  '- Você NÃO fala com outras sessões filhas. Coordenação cruzada é do orquestrador.',
  '- SendMessage é o canal em tempo real; `handoff_progress`/`handoff_report` é o LOG durável. Mudança de estado relevante vai nos DOIS.',
]

const MCP_CHANNELS = [
  '- As mensagens do orquestrador chegam a você como um novo turno desta conversa. Você responde a ele pelas tools `handoff_progress`, `handoff_ask` e `handoff_report` — é o único canal de volta.',
  '- Você NÃO fala com o humano. Nenhuma pergunta sua vai para ele direto.',
  '- Você NÃO fala com outras sessões filhas. Coordenação cruzada é do orquestrador.',
]

// Derivado do allow real da filha para o briefing não divergir da política: o
// texto antigo proibia push/PR que o settings libera, e a filha travava no conflito.
const PUSHABLE_BRANCH_PREFIXES = HANDOFF_CHILD_ALLOW.flatMap((rule) => {
  const m = /^Bash\(git push origin ([\w-]+)\/\*\)$/.exec(rule)
  return m ? [`${m[1]}/*`] : []
})

const PUBLISH_ALLOWED = `- [ ] Só publique dentro do escopo autorizado pelo usuário. Use \`git push -u origin <branch>\` com a branch EXPLÍCITA (${PUSHABLE_BRANCH_PREFIXES.join(', ')}) e \`gh pr create\`. \`git push\` sem nomear a branch pede confirmação.`

const PUBLISH_FORBIDDEN = `- [ ] Proibido: push em branch protegida (${PROTECTED_BRANCHES.join(', ')}), force push, merge de PR (é da mãe/humano), deploy, migration destrutiva, alterar config global.`

// O Codex pede aprovação para escrever no .git e usar a rede; quem aprova sozinho é
// codex-approval-policy.ts, que só lê comandos sem expansão, pipe ou redirecionamento.
const CODEX_PUBLISH_ALLOWED =
  "- [ ] Só publique dentro do escopo autorizado pelo usuário. O app pode aprovar automaticamente `git add`, `git commit -m '…'`, `git push -u origin <branch>` (só a sua branch, com o nome EXPLÍCITO) e `gh pr create`. Rode como comandos simples: sem pipe, redirecionamento, heredoc, variável ou `$(…)`; texto longo do PR vai por `--body-file` (arquivo em /tmp, fora do commit). Fora disso, o pedido espera um humano."

// plan é read-only (deny de commit/push no settings; sandbox read-only no Codex):
// nada para publicar.
const READ_ONLY_FORBIDDEN =
  '- [ ] Proibido: commit, git push, criar PR, deploy, migration destrutiva, alterar config global.'

// Onde a filha escreve. Worktree criado pelo app → a branch é dela: commit, push
// dessa branch e PR são o fluxo esperado (o allow do settings libera child/*; no
// Codex, a política de aprovação).
function workspaceLines(ws: NonNullable<ComposeHandoffArgs['workspace']>): string[] {
  const lines: string[] = []
  if (ws.created && ws.branch) {
    lines.push(
      `- [ ] Seu diretório de trabalho é um worktree próprio: ${ws.workDir} (branch \`${ws.branch}\`). Trabalhe só nele e confira a base antes de editar.`,
      `- [ ] Se a entrega autorizada inclui publicação, use \`git push -u origin ${ws.branch}\` e abra o PR com \`gh pr create\`. Não faça merge.`,
    )
  } else if (ws.branch) {
    lines.push(`- [ ] Seu diretório de trabalho: ${ws.workDir} (branch \`${ws.branch}\`).`)
  }
  if (ws.warning) lines.push(`- [ ] Aviso: ${ws.warning}`)
  return lines
}

export function composeHandoffPrompt(args: ComposeHandoffArgs): string {
  const motherLabel = args.motherRepoLabel ?? 'origem'
  const provider = args.provider ?? 'claude'
  const peerChannel = hasSendMessage(args.motherProvider, provider)
  const writes = args.mode !== 'plan'

  // O canal de volta NÃO depende de a filha saber quem é a mãe de antemão: ela
  // responde a quem escreveu primeiro (o `from` da <cross-session-message>).
  const identidade = [
    'Você é uma sessão de trabalho persistente sob um orquestrador.',
    '',
    '## Identidade',
    `- Seu apelido: ${args.alias}`,
    `- Seu escopo: ${args.targetRepoLabel} — ${args.task}`,
    `- handoffId: ${args.handoffId}`,
    ...(args.role ? [`- ${HANDOFF_ROLES[args.role]}`] : []),
    '',
    '## Canais',
    ...(peerChannel ? PEER_CHANNELS : MCP_CHANNELS),
  ]

  const contextLines: string[] = [
    '## Contexto',
    `Trabalho end-to-end vindo do repo ${motherLabel}; relação com este repo:`,
  ]
  for (const edge of args.edges) {
    contextLines.push(`- ${describeEdge(edge, motherLabel, args.targetRepoLabel)}`)
  }
  if (args.featureTitle) {
    contextLines.push(`- Feature relacionada: ${args.featureTitle}`)
  }

  const restricoes = [
    '## Restrições',
    `- [ ] Investigar/implementar SOMENTE neste repo (${args.targetRepoLabel}, ${args.targetRepoPath}). Precisou de outro repo → BLOQUEIO para o orquestrador, não vá lá.`,
    '- [ ] Se algo não está no código real, diga "não encontrado" em vez de inferir.',
    ...(writes
      ? [provider === 'codex' ? CODEX_PUBLISH_ALLOWED : PUBLISH_ALLOWED, PUBLISH_FORBIDDEN]
      : [READ_ONLY_FORBIDDEN]),
    '- [ ] Circuit breaker: 3 tentativas com abordagens DIFERENTES → BLOQUEIO, não a 4ª.',
  ]
  if (args.mode === 'plan') {
    restricoes.push(
      '- [ ] Você está em PLAN MODE (read-only): investigue e proponha, NÃO edite arquivos.',
    )
  } else if (args.mode === 'auto-edits') {
    restricoes.push(
      provider === 'codex'
        ? '- [ ] Modo auto-edits: edições no worktree são aplicadas automaticamente. `rm -r`, `git reset --hard`, `git clean` e force push são proibidos, mesmo quando a sandbox deixa passar.'
        : '- [ ] Modo auto-edits: edições são aplicadas automaticamente; `rm` pede confirmação; `rm -r`, `git reset --hard`, `git clean` e force push estão bloqueados.',
    )
  }
  if (writes && args.workspace) restricoes.push(...workspaceLines(args.workspace))

  const reporte = [
    '## Reporte',
    `- Ao começar: \`handoff_progress\` com handoffId="${args.handoffId}" e o primeiro passo.`,
    '- A cada mudança de passo MATERIAL (não a cada tool call). Progresso de verdade, não microação.',
    '- Se ficar >10 min sem progresso: `handoff_progress` com o motivo do stall.',
    `- Só após o trabalho concluído e verificado: \`handoff_report\` com handoffId="${args.handoffId}" e um summary com EVIDÊNCIA POSITIVA — comando rodado + output observado. "Parece pronto" e ausência de erro NÃO são evidência.`,
    '- O summary: até 250 palavras (descoberta principal + arquivos tocados + próximo passo). NÃO cole código longo.',
    writes
      ? '- Verifique o diff, os testes, tipos e lint aplicáveis. Acompanhe a CI quando fizer parte da entrega. Informe limites e falhas.'
      : '- Verifique a conclusão nas fontes e cite arquivos e linhas. Respeite o modo de leitura.',
  ]

  const decisao = [
    '## Quando precisar de decisão',
    '- Dentro do seu escopo: decida você e registre no summary.',
    `- Fora do escopo, ambiguidade material ou trade-off arquitetural: chame \`handoff_ask\` com handoffId="${args.handoffId}" e os campos estruturados${peerChannel ? ' (e avise o orquestrador por SendMessage)' : ''}:`,
    '  - `kind`: decision | confirmation | human_action | question',
    '  - `question`: o BLOQUEIO em 1 linha',
    '  - `options`: [{ key: "A", label: "…" }, { key: "B", label: "…" }] (obrigatório em decision, 2 a 6)',
    '  - `recommendation`: a key que você recomenda, e o porquê em 1 linha no detail da option',
    '  - `costOfError`: o que acontece se errar e se é reversível',
    '  - `risk`: "destructive_data" (migration destrutiva/dados) ou "deploy_infra_spend" (deploy/infra/gasto) quando for o caso; isso torna o pedido human_only e só o humano resolve',
    '- Uma pergunta por chamada. Duas dúvidas = duas chamadas; cada uma é respondida separadamente.',
    '- NUNCA pergunte só no terminal: pergunta fora do handoff_ask não existe para a mãe nem para o humano.',
    '- A resposta chega como <pitwall-answer request-id="…">. Só retome o que ela libera; com outras pendentes, continue esperando.',
    '- Depois de perguntar, PARE e espere. Não escolha sozinho e não invente requisito.',
  ]

  return [
    identidade.join('\n'),
    contextLines.join('\n'),
    ...(args.context?.trim() ? [['## Contexto da mãe', args.context.trim()].join('\n')] : []),
    ['## Tarefa', args.task].join('\n'),
    restricoes.join('\n'),
    reporte.join('\n'),
    decisao.join('\n'),
  ].join('\n\n')
}
