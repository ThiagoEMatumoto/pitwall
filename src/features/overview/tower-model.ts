import type { AttentionItem } from '@/features/session-switcher/attention-queue'
import { liveSessionLabel } from '@/features/session-switcher/session-label'
import {
  isMotherLike,
  motherOfChildMap,
  nestUnderMothers,
} from '@/features/sessions/conversation-hierarchy'
import type { LiveSessionCore } from '@/store/live-session-selectors'
import { classifyDue } from '../../../shared/pending'
import type { SessionGraphNode } from '../../../shared/types/session-graph'

// ---- Torre de tempos ----

export type TowerState = 'your-turn' | 'error' | 'running' | 'idle'

// Sentence case: maiúsculas espaçadas ficam só no título e nas colunas da Torre.
export const TOWER_STATE_LABEL: Record<TowerState, string> = {
  'your-turn': 'Sua vez',
  error: 'Erro',
  running: 'Andando',
  idle: 'Ocioso',
}

export interface TowerRow {
  key: string
  // sessions.id da sessão viva; null só em filha da equipe sem sessão viva.
  sessionId: string | null
  title: string
  projectName: string | null
  role: 'mãe' | 'filha' | null
  nested: boolean
  state: TowerState
  // Item da fila de atenção quando a linha precisa de você (abre por ele).
  attention: AttentionItem | null
}

type GraphNode = Pick<
  SessionGraphNode,
  'sessionId' | 'hierarchyMotherId' | 'isMother' | 'isPinnedMother' | 'hierarchyChildCount'
>

export interface TowerInput {
  queue: readonly AttentionItem[]
  sessions: readonly LiveSessionCore[]
  nodes: readonly GraphNode[]
}

// Falha de filha ou PTY órfã: o resto da fila é decisão sua, não erro.
const ERROR_KINDS = new Set(['child_failed', 'pty_orphan'])

export const TOWER_LIMIT = 8

// Quem precisa de você primeiro, na ordem da fila única (a mesma do "N no box");
// depois as que andam e, por fim, as paradas. Filha fica logo abaixo da mãe
// nessas duas faixas; na fila, a ordem da projeção manda.
export function buildTowerRows({ queue, sessions, nodes }: TowerInput): TowerRow[] {
  const motherOf = motherOfChildMap(nodes)
  const mothers = new Set(nodes.filter(isMotherLike).map((n) => n.sessionId))
  const roleOf = (id: string | null): TowerRow['role'] =>
    id && motherOf.has(id) ? 'filha' : id && mothers.has(id) ? 'mãe' : null

  const queued = new Set<string>()
  const attentionRows = queue.map((item): TowerRow => {
    if (item.sessionId) queued.add(item.sessionId)
    const role = item.kind === 'crew' ? 'filha' : roleOf(item.sessionId)
    return {
      key: item.key,
      sessionId: item.sessionId,
      title: item.title,
      projectName: item.projectName,
      role,
      nested: role === 'filha',
      state: item.projectedKind && ERROR_KINDS.has(item.projectedKind) ? 'error' : 'your-turn',
      attention: item,
    }
  })

  const running: LiveSessionCore[] = []
  const idle: LiveSessionCore[] = []
  for (const s of sessions) {
    if (s.status === 'ended' || queued.has(s.id)) continue
    if (s.status === 'working' || s.status === 'starting') running.push(s)
    else idle.push(s)
  }
  const runningIds = new Set(running.map((s) => s.id))
  const rest = nestUnderMothers([...running, ...idle], motherOf).map(
    ({ item, depth }): TowerRow => ({
      key: `session:${item.id}`,
      sessionId: item.id,
      title: liveSessionLabel(item),
      projectName: item.projectName ?? item.repo?.label ?? null,
      role: roleOf(item.id),
      nested: depth > 0,
      state: runningIds.has(item.id) ? 'running' : 'idle',
      attention: null,
    }),
  )
  return [...attentionRows, ...rest]
}

// "agora" / "6 min" / "3 h" / "2 d"; sem marca de tempo, "—".
export function fmtElapsed(since: number | null, now: number): string {
  if (since === null) return '—'
  const min = Math.floor((now - since) / 60_000)
  if (min < 1) return 'agora'
  if (min < 60) return `${min} min`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} h`
  return `${Math.floor(hours / 24)} d`
}

// Até `max` linhas da última fala, sem marcadores de lista nem linhas vazias.
export function speechLines(text: string | null | undefined, max = 3): string[] {
  if (!text) return []
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .slice(0, max)
}

// ---- Bandeiras (tarefas urgentes) ----

export type TaskFlag = 'overdue' | 'today' | 'doing'

export const TASK_FLAG_META: Record<TaskFlag, { label: string; className: string }> = {
  overdue: { label: 'atrasada', className: 'text-flag-error' },
  today: { label: 'vence hoje', className: 'text-flag-attention' },
  doing: { label: 'em andamento', className: 'text-flag-running' },
}

// A tarefa já passou por selectUrgentTasks: sem prazo urgente, é a em andamento.
export function taskFlag(dueDate: number | null, now: number): TaskFlag {
  const bucket = classifyDue(dueDate, now)
  if (bucket === 'overdue') return 'overdue'
  if (bucket === 'today') return 'today'
  return 'doing'
}

// ---- Rótulos da fila ----

// Sem motivo parseado na tela, o tipo do item da projeção diz o porquê.
const KIND_LABEL: Record<string, string> = {
  child_question: 'Pergunta pendente',
  child_failed: 'Falhou',
  child_interrupted: 'Interrompida',
  pty_orphan: 'Terminal caiu',
  result_unconsumed: 'Resultado pronto',
  request: 'Pedido pendente',
}

export function attentionKindLabel(item: Pick<AttentionItem, 'projectedKind'>): string {
  return (item.projectedKind && KIND_LABEL[item.projectedKind]) || 'Aguardando você'
}

// O verbo do botão primário segue o que a sessão pede.
export function attentionActionLabel(item: Pick<AttentionItem, 'detail'>): string {
  switch (item.detail) {
    case 'plan':
      return 'Revisar plano'
    case 'permission':
    case 'trust':
      return 'Decidir'
    case 'question':
    case 'handoff-input':
      return 'Responder'
    default:
      return 'Abrir'
  }
}
