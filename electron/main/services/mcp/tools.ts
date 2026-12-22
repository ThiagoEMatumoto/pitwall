// Tools MCP — handlers finos: validação zod → store → notify → retorno.
// Sem lógica de negócio própria; os broadcasts espelham 1:1 o que a camada IPC
// emite (mesmos canais/payloads), então a UI atualiza ao vivo pra writes MCP.
// Sem deletes destrutivos: archive (reversível) é o máximo de remoção exposto.
// Exceção única: diagram_delete — destrutivo, mas two-step por construção
// (exige o diagrama já arquivado via diagram_archive + confirm: true; o store
// recusa delete de diagrama ativo porque agente não recebe diálogo de
// confirmação).
import * as z from 'zod/v4'
import { serviceTools } from './service-tools'
import { designTools } from './design-tools'
import { loopTools } from './loop-tools'
import { canvasTools } from './canvas-tools'
import type { McpServer } from '@modelcontextprotocol/server'
import * as objectiveStore from '../objective-store'
import * as overviewStore from '../overview-store'
import { attentionResponseStats } from '../attention-response-store'
import * as taskStore from '../task-store'
import * as featureStore from '../feature-store'
import { FEATURE_SECTIONS, USER_OWNED_SECTIONS } from '../../../../shared/feature-sections'
import * as repoDepStore from '../repo-dependency-store'
import * as handoffStore from '../handoff-store'
import { waitForUpdates, wakeMotherFor } from '../handoff/handoff-wake'
import * as requestStore from '../handoff-requests'
import { HumanOnlyError } from '../handoff-requests'
import { deliverAnswer, trackQueued } from '../handoff/answer-delivery'
import { UNCONFIRMED_DETAIL, type DeliveryReport } from '../handoff/delivery-report'
import { nativeActivity } from '../codex-native'
import type { HandoffRequest } from '../../../../shared/types/handoff-request'
import { MAX_WAIT_SECONDS } from '../handoff/envelope-text'
import * as repoPullStore from '../repo-pull-store'
import * as diagramStore from '../diagram-store'
import * as diagramLibraryStore from '../diagram-library-store'
import { folderCrudTools, folderListTool } from './folder-tools'
import { recordDiagramAuthorship, withAuthorLinks } from './artifact-authorship'
import {
  installCatalogLibrary,
  installedCatalogIds,
  installLibraryFromUrl,
  installLibraryJson,
} from '../diagram-library-install'
import { DIAGRAM_LIBRARY_CATALOG } from '../../../../shared/diagram-library-catalog'
import { elementsToSkeleton } from '../../../../shared/diagram-skeleton'
import { directlyNestedFrames } from '../../../../shared/diagram-compound'
import { applyPatch, skeletonToElements } from '../diagram-layout'
import { requireDiagramTemplate, templateScene } from '../diagram-template-scene'
import { DIAGRAM_TEMPLATES } from '../../../../shared/diagram-templates'
import { composeHandoffPrompt, type HandoffEdge } from '../handoff/compose-prompt'
import { hasSendMessage } from '../handoff/peer-channel'
import { sessionProvider, sessionsHaveSendMessage } from '../session-provider'
import { inheritFeatureId } from '../feature-session-resolver'
// Seam de injeção mãe→filha (guarded-inject → inject.ts, não ipc/sessions.ts —
// evita arrastar electron/ipcMain pros handlers e permite mockar nos testes).
import {
  ChildWriteRefusedError,
  injectIntoChildGuarded,
  type ChildWriteReport,
} from '../handoff/guarded-inject'
import { lostMessages } from '../handoff/message-loss'
import type { QueuedPrompt } from '../../../../shared/types/send-prompt'
import { messageAsleepChild, messageRestartedChild } from '../handoff/message-asleep-child'
import { ORPHANED_AT_BOOT_ERROR } from '../handoff/boot-sweep'
// Seam de spawn da filha (impl real em ipc/sessions.ts) — mesma motivação do
// injectIntoChild acima: nada de electron/ipcMain nos handlers.
import { spawnHandoffChild } from '../handoff/spawn-child'
import { buildHandoffAlias, roleForHandoffMode } from '../handoff/alias'
import { discardChildWorkspace, ensureChildWorkspace } from '../handoff/child-worktree'
import { resolveHandoffWorkDir } from '../work-dir'
import { getActivityFor, ptyStatusFor } from '../session-activity'
import { emitSessionLinkPulse } from '../session-link-pulse'
import { ptyManager } from '../pty-manager'
import { getDb } from '../db'
import { getPref } from '../prefs-store'
import {
  assertAutonomousSpawnGuarded,
  permissionModeForHandoffMode,
  resolvePermissionMode,
} from '../spawn-flags'
import { randomUUID } from 'node:crypto'
import type {
  AgentProviderId,
  Diagram,
  DiagramLibraryItem,
  DiagramScene,
  FeatureObjectiveLink,
  Handoff,
  HandoffMode,
  RepoDependency,
  TaskLink,
} from '../../../../shared/types/ipc'

// Injeção do broadcast (testável sem electron/janelas): o server monta a
// implementação real a partir de services/notify.ts.
export interface McpNotify {
  broadcast(channel: string, payload: unknown): void
  affectedObjectives(links: TaskLink[]): void
  affectedObjectivesForFeatureLinks(links: FeatureObjectiveLink[]): void
}

// Identidade carimbada pelo APP no spawn da sessão (mcp-config por sessão →
// ?s=<sessions.id> → server.ts). Nunca vem do modelo. null = sessão sem carimbo
// (config global legada) — o dedup de handoff volta ao escopo por repo.
export interface McpRequestContext {
  motherSessionId: string | null
}

export const ANONYMOUS_CONTEXT: McpRequestContext = { motherSessionId: null }

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  structuredContent: Record<string, unknown>
  [key: string]: unknown
}

export interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: z.ZodType
  // Promise SÓ pra tools com IO real ou trabalho async (hoje: o fetch de
  // diagram_library_install, o proxy de service_call e o layout ELK dos
  // diagramas) — o registerTool do SDK aceita
  // CallToolResult | Promise<CallToolResult>.
  handler: (args: unknown) => ToolResult | Promise<ToolResult>
}

// structuredContent precisa ser objeto JSON (spec); listas vão como { items }.
export function ok(structured: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
  }
}

// ---- enums espelhando shared/types/ipc.ts ----

const objectiveKind = z.enum(['okr', 'personal_goal', 'project', 'custom'])
const objectiveStatus = z.enum(['active', 'paused', 'done', 'archived'])
const keyResultStatus = z.enum(['active', 'paused', 'done', 'cancelled'])
const progressMode = z.enum(['auto_rollup', 'metric', 'manual'])
const progressDirection = z.enum(['increase', 'decrease', 'maintain'])
const priority = z.enum(['low', 'medium', 'high'])

// Campos de métrica compartilhados por objetivos e KRs (todos opcionais).
const metricFields = {
  progressMode: progressMode.optional(),
  progressManual: z.number().min(0).max(100).nullish(),
  baseline: z.number().nullish(),
  current: z.number().nullish(),
  target: z.number().nullish(),
  unit: z.string().nullish(),
  direction: progressDirection.nullish(),
}

// ---- objectives / key results ----

const objectiveListSchema = z.object({
  kind: objectiveKind.optional(),
  status: objectiveStatus.optional(),
  tags: z.array(z.string()).optional(),
  search: z.string().optional(),
})

const idSchema = z.object({ id: z.string().min(1) })

// Espelha CreateObjectiveInput.
const objectiveCreateSchema = z.object({
  title: z.string().min(1),
  description: z.string().nullish(),
  kind: objectiveKind,
  status: objectiveStatus.optional(),
  period: z.string().nullish(),
  startDate: z.number().nullish(),
  endDate: z.number().nullish(),
  parentObjectiveId: z.string().nullish(),
  priority: priority.nullish(),
  owner: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  ...metricFields,
})

// Espelha UpdateObjectiveInput (id obrigatório, resto parcial).
const objectiveUpdateSchema = objectiveCreateSchema.partial().extend({ id: z.string().min(1) })

// Espelha CreateKeyResultInput.
const keyResultCreateSchema = z.object({
  objectiveId: z.string().min(1),
  title: z.string().min(1),
  owner: z.string().nullish(),
  status: keyResultStatus.optional(),
  weight: z.number().nullish(),
  ...metricFields,
})

// Espelha UpdateKeyResultInput.
const keyResultUpdateSchema = keyResultCreateSchema
  .partial()
  .omit({ objectiveId: true })
  .extend({ id: z.string().min(1) })

function objectiveTools(notify: McpNotify): ToolDef[] {
  return [
    {
      name: 'objective_list',
      title: 'List objectives',
      description:
        'List objectives (OKRs, personal goals, projects) with computed progress (0-100, null = indeterminate). Optional filters: kind, status, tags, free-text search.',
      inputSchema: objectiveListSchema,
      handler: (args) => {
        const filter = objectiveListSchema.parse(args)
        return ok({ items: objectiveStore.list(filter) })
      },
    },
    {
      name: 'objective_get',
      title: 'Get objective detail',
      description:
        'Get one objective by id, including key results (with progress) and linked features. Returns { objective: null } when not found.',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        return ok({ objective: objectiveStore.get(id) })
      },
    },
    {
      name: 'objective_create',
      title: 'Create objective',
      description:
        'Create an objective. kind: okr | personal_goal | project | custom. Progress is computed (auto_rollup from key results/tasks/features by default).',
      inputSchema: objectiveCreateSchema,
      handler: (args) => {
        const input = objectiveCreateSchema.parse(args)
        const objective = objectiveStore.create(input)
        notify.broadcast('objective:updated', objective)
        return ok({ objective })
      },
    },
    {
      name: 'objective_update',
      title: 'Update objective',
      description: 'Update fields of an existing objective by id. Only provided fields change.',
      inputSchema: objectiveUpdateSchema,
      handler: (args) => {
        const input = objectiveUpdateSchema.parse(args)
        const objective = objectiveStore.update(input)
        notify.broadcast('objective:updated', objective)
        return ok({ objective })
      },
    },
    {
      name: 'objective_archive',
      title: 'Archive objective',
      description: 'Archive an objective (reversible soft-delete; it leaves active listings).',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        objectiveStore.archive(id)
        notify.broadcast('objective:updated', { id, archived: true })
        return ok({ id, archived: true })
      },
    },
    {
      name: 'key_result_create',
      title: 'Create key result',
      description: 'Create a key result under an objective (objectiveId required).',
      inputSchema: keyResultCreateSchema,
      handler: (args) => {
        const input = keyResultCreateSchema.parse(args)
        const keyResult = objectiveStore.createKeyResult(input)
        notify.broadcast('objective:updated', {
          id: keyResult.objectiveId,
          keyResultId: keyResult.id,
        })
        return ok({ keyResult })
      },
    },
    {
      name: 'key_result_update',
      title: 'Update key result',
      description: 'Update fields of an existing key result by id. Only provided fields change.',
      inputSchema: keyResultUpdateSchema,
      handler: (args) => {
        const input = keyResultUpdateSchema.parse(args)
        const keyResult = objectiveStore.updateKeyResult(input)
        notify.broadcast('objective:updated', {
          id: keyResult.objectiveId,
          keyResultId: keyResult.id,
        })
        return ok({ keyResult })
      },
    },
  ]
}

// ---- tasks ----

const taskStatus = z.enum(['todo', 'in_progress', 'blocked', 'done', 'cancelled'])
const taskParentType = z.enum(['objective', 'key_result', 'feature'])

const taskLinkSchema = z.object({
  parentType: taskParentType,
  parentId: z.string().min(1),
})

// Espelha TaskListFilter.
const taskListSchema = z.object({
  status: taskStatus.optional(),
  priority: priority.optional(),
  tag: z.string().optional(),
  search: z.string().optional(),
  parentType: taskParentType.optional(),
  parentId: z.string().optional(),
})

// Espelha CreateTaskInput.
const taskCreateSchema = z.object({
  title: z.string().min(1),
  description: z.string().nullish(),
  status: taskStatus.optional(),
  priority: priority.nullish(),
  dueDate: z.number().nullish(),
  tags: z.array(z.string()).optional(),
  notes: z.string().nullish(),
  position: z.number().optional(),
  links: z.array(taskLinkSchema).optional(),
})

// Espelha UpdateTaskInput (sem links — vínculos mudam via task_set_links).
const taskUpdateSchema = taskCreateSchema
  .partial()
  .omit({ links: true })
  .extend({ id: z.string().min(1) })

const taskSetLinksSchema = z.object({
  taskId: z.string().min(1),
  links: z.array(taskLinkSchema),
})

function taskTools(notify: McpNotify): ToolDef[] {
  return [
    {
      name: 'task_list',
      title: 'List tasks',
      description:
        'List tasks. Optional filters: status, priority, tag, free-text search, or parent (parentType objective|key_result|feature + parentId).',
      inputSchema: taskListSchema,
      handler: (args) => {
        const filter = taskListSchema.parse(args)
        return ok({ items: taskStore.list(filter) })
      },
    },
    {
      name: 'task_create',
      title: 'Create task',
      description:
        'Create a task. Optional links attach it to objectives/key results/features (feeds auto-rollup progress).',
      inputSchema: taskCreateSchema,
      handler: (args) => {
        const input = taskCreateSchema.parse(args)
        // Todo task_create MCP vem de uma sessão Claude Code — origin='auto'
        // não é client-settable (Onda 0: coluna origin first-class).
        const task = taskStore.create({ ...input, origin: 'auto' })
        notify.broadcast('task:updated', task)
        notify.affectedObjectives(task.links)
        return ok({ task })
      },
    },
    {
      name: 'task_update',
      title: 'Update task',
      description:
        'Update fields of an existing task by id (status, priority, dueDate, etc). Links are managed via task_set_links.',
      inputSchema: taskUpdateSchema,
      handler: (args) => {
        const input = taskUpdateSchema.parse(args)
        const task = taskStore.update(input)
        notify.broadcast('task:updated', task)
        notify.affectedObjectives(task.links)
        return ok({ task })
      },
    },
    {
      name: 'task_set_links',
      title: 'Set task links',
      description:
        'Replace the full set of parent links of a task (objective/key_result/feature). Pass an empty array to detach.',
      inputSchema: taskSetLinksSchema,
      handler: (args) => {
        const { taskId, links } = taskSetLinksSchema.parse(args)
        const previous = taskStore.setLinks(taskId, links)
        const task = taskStore.get(taskId)
        if (!task) throw new Error(`task not found: ${taskId}`)
        notify.broadcast('task:updated', task)
        // Notifica tanto quem ganhou quanto quem perdeu a tarefa.
        notify.affectedObjectives([...previous, ...links])
        return ok({ task })
      },
    },
  ]
}

// ---- features ----

const featureStatus = z.enum(['pending', 'in-progress', 'blocked', 'done', 'paused'])
const featureSynthMode = z.enum(['auto', 'manual', 'threshold'])
const featureOrigin = z.enum(['manual', 'auto'])
const featureLinkTargetType = z.enum(['objective', 'key_result'])

const featureRepoLinkSchema = z.object({
  repoId: z.string().min(1),
  branch: z.string().nullable().default(null),
  worktreePath: z.string().nullable().default(null),
})

const featureListSchema = z.object({ projectId: z.string().optional() })

// Espelha CreateFeatureInput.
const featureCreateSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().min(1),
  objective: z.string().nullish(),
  status: featureStatus.optional(),
  synthMode: featureSynthMode.optional(),
  model: z.string().nullish(),
  repos: z.array(featureRepoLinkSchema).optional(),
  origin: featureOrigin.optional(),
  overview: z.string().optional(),
  approach: z.string().optional(),
})

// Regras de negócio e notas fixadas são do USUÁRIO e só ele as escreve, pelo
// painel da feature. As regras entram no system prompt de toda sessão futura da
// feature rotuladas "definidas pelo usuário"; aceitá-las de um agente (que pode
// ter lido um PR/issue/página hostil) abriria um canal persistente de prompt
// injection entre sessões — a restrição na descrição da tool não é enforcement.
const USER_OWNED_REFUSAL =
  'Regras de negócio e notas fixadas são do usuário: peça a ele para editá-las no painel da feature.'

// Espelha UpdateFeatureInput.
const featureUpdateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).optional(),
  status: featureStatus.optional(),
  objective: z.string().nullish(),
  synthMode: featureSynthMode.optional(),
  model: z.string().nullish(),
  // Troca só UMA seção do doc. Regras de negócio e notas fixadas são recusadas
  // no handler (USER_OWNED_REFUSAL).
  section: z.enum(FEATURE_SECTIONS).optional(),
  markdown: z.string().max(100_000).optional(),
})

const featureObjectiveLinkSchema = z.object({
  targetType: featureLinkTargetType,
  targetId: z.string().min(1),
})

const featureSetObjectiveLinksSchema = z.object({
  featureId: z.string().min(1),
  links: z.array(featureObjectiveLinkSchema),
})

function featureTools(notify: McpNotify): ToolDef[] {
  return [
    {
      name: 'feature_list',
      title: 'List features',
      description:
        'List features (index fields only, no markdown body). Optional projectId filter. Archived features and hidden auto-drafts are excluded.',
      inputSchema: featureListSchema,
      handler: (args) => {
        const { projectId } = featureListSchema.parse(args)
        return ok({ items: featureStore.list(projectId) })
      },
    },
    {
      name: 'feature_get',
      title: 'Get feature',
      description:
        'Get one feature by id including its markdown body. Returns { feature: null } when not found.',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        return ok({ feature: featureStore.get(id) })
      },
    },
    {
      name: 'feature_create',
      title: 'Create feature',
      description:
        'Create a feature in a project (writes its markdown doc). Optional seed sections: overview, approach. Business rules are written only by the user, in the feature panel.',
      inputSchema: featureCreateSchema,
      handler: (args) => {
        if ((args as { businessRules?: unknown } | null)?.businessRules !== undefined) {
          throw new Error(USER_OWNED_REFUSAL)
        }
        const input = featureCreateSchema.parse(args)
        const feature = featureStore.create(input)
        notify.broadcast('feature:updated', feature)
        return ok({ feature })
      },
    },
    {
      name: 'feature_update',
      title: 'Update feature',
      description:
        'Update index fields of an existing feature by id (title, status, objective, synthMode, model). Pass section + markdown to replace ONE section of the feature doc (only that section changes). "Regras de negócio" and "Notas fixadas" belong to the user and are refused here: the user edits them in the feature panel.',
      inputSchema: featureUpdateSchema,
      handler: (args) => {
        const { section, markdown, ...input } = featureUpdateSchema.parse(args)
        if ((section === undefined) !== (markdown === undefined)) {
          throw new Error('section and markdown must be passed together')
        }
        if (section !== undefined && USER_OWNED_SECTIONS.includes(section)) {
          throw new Error(USER_OWNED_REFUSAL)
        }
        if (section !== undefined && markdown !== undefined) {
          featureStore.updateSection(input.id, section, markdown)
        }
        const feature = featureStore.update(input)
        notify.broadcast('feature:updated', feature)
        return ok({ feature })
      },
    },
    {
      name: 'feature_archive',
      title: 'Archive feature',
      description: 'Archive a feature (reversible soft-delete; it leaves active listings).',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        featureStore.archive(id)
        notify.broadcast('feature:updated', { id, archived: true })
        return ok({ id, archived: true })
      },
    },
    {
      name: 'feature_set_objective_links',
      title: 'Set feature objective links',
      description:
        'Replace the full set of objective/key-result links of a feature (feeds auto-rollup progress). Pass an empty array to detach.',
      inputSchema: featureSetObjectiveLinksSchema,
      handler: (args) => {
        const { featureId, links } = featureSetObjectiveLinksSchema.parse(args)
        const previous = featureStore.setObjectiveLinks(featureId, links)
        const feature = featureStore.get(featureId)
        if (!feature) throw new Error(`feature not found: ${featureId}`)
        notify.broadcast('feature:updated', feature)
        // Notifica tanto os objetivos que ganharam quanto os que perderam a feature.
        notify.affectedObjectivesForFeatureLinks([...previous, ...links])
        return ok({ feature })
      },
    },
  ]
}

// ---- overview ----

const emptySchema = z.object({})

function overviewTools(): ToolDef[] {
  return [
    {
      name: 'overview_get',
      title: 'Get overview',
      description:
        'Aggregated dashboard snapshot: objective tree with progress, pending tasks (sorted), counts, and active features with session activity. attentionResponses: TUI menu answers given from the UI in the last windowDays (count, median wait in ms since the menu appeared, crew-child subset, by choice).',
      inputSchema: emptySchema,
      handler: (args) => {
        emptySchema.parse(args ?? {})
        return ok({
          overview: overviewStore.getOverview(),
          attentionResponses: attentionResponseStats(),
        })
      },
    },
  ]
}

// ---- handoffs cross-repo ----

interface ResolvedRepo {
  id: string
  label: string
  path: string
  role: string | null
  projectId: string
  projectName: string
}

interface RepoLookupRow {
  id: string
  label: string
  path: string
  role: string | null
  project_id: string
  project_name: string
}

// Resolve um repo por label OU path (a mãe não conhece os ids internos). Lança
// erros legíveis (consumidos por outra sessão Claude): 0 → não encontrado;
// >1 → lista os candidatos pra a mãe desambiguar.
function resolveRepo(ref: string): ResolvedRepo {
  const rows = getDb()
    .prepare(
      `SELECT r.id, r.label, r.path, r.role, r.project_id, p.name AS project_name
         FROM repos r JOIN projects p ON p.id = r.project_id
        WHERE r.label = ? OR r.path = ?`,
    )
    .all(ref, ref) as RepoLookupRow[]
  if (rows.length === 0) throw new Error(`repo não encontrado: ${ref}`)
  if (rows.length > 1) {
    const candidates = rows
      .map((r) => `- label="${r.label}" path="${r.path}" project="${r.project_name}"`)
      .join('\n')
    throw new Error(
      `repo ambíguo: ${ref} corresponde a ${rows.length} repos. Desambigue pelo path exato:\n${candidates}`,
    )
  }
  const r = rows[0]
  return {
    id: r.id,
    label: r.label,
    path: r.path,
    role: r.role,
    projectId: r.project_id,
    projectName: r.project_name,
  }
}

// Somente a mãe identificada pode retomar uma órfã do reinício. Outras
// interrupções (inclusive substituição por force) continuam sob controle humano.
function canResumeForMessage(h: Handoff, ctx: McpRequestContext): boolean {
  if (
    h.status !== 'interrupted' ||
    h.error !== ORPHANED_AT_BOOT_ERROR ||
    !ctx.motherSessionId ||
    h.motherSessionId !== ctx.motherSessionId ||
    h.endedByUserAt != null ||
    h.dismissedAt != null ||
    !h.resumable ||
    !h.childSessionId ||
    ptyManager.isRunning(h.childSessionId)
  ) return false
  return !!getDb().prepare("SELECT 1 FROM sessions WHERE id = ? AND provider = 'claude'").get(h.childSessionId)
    && !requestStore.listOpen({ handoffId: h.id }).some(r => r.resolver === 'human_only')
}

// Resolve a atividade ao vivo da sessão-filha de um handoff: childSessionId
// (sessions.id) → cc_session_id → derivação do session-activity (status do PID +
// tail do JSONL). Null se não há filha atrelada ou se ela não está mais no índice.
// Reusa getActivityFor (mesma derivação do watcher) — sem duplicar a lógica de
// status/enrichment. Filha Codex: no Chat, o estado do app-server (aprovação aberta =
// waiting); no Terminal, o status da PTY, que nunca diz waiting.
function childActivity(childSessionId: string | null): ReturnType<typeof getActivityFor> {
  if (!childSessionId) return null
  const native = nativeActivity(childSessionId)
  if (native) return { tokens: undefined, ...native }
  const row = getDb()
    .prepare('SELECT cc_session_id, provider FROM sessions WHERE id = ?')
    .get(childSessionId) as { cc_session_id: string | null; provider: string | null } | undefined
  if (!row) return null
  if (row.cc_session_id) return getActivityFor(row.cc_session_id)
  if (!row.provider || row.provider === 'claude') return null
  return {
    status: ptyStatusFor(childSessionId),
    lastActivityAt: ptyManager.getActivitySample(childSessionId)?.lastByteAt ?? null,
    lastText: null,
    tokens: undefined,
  }
}

function handoffDispatchMessage(alias: string, repoLabel: string, peer: boolean): string {
  if (!peer) {
    return `Filha "${alias}" despachada para ${repoLabel}. Ela já começou, não precisa de uma primeira mensagem. Fale com ela por handoff_message e responda aos pedidos dela por handoff_answer; as novidades chegam a você em <pitwall-handoff-update>, e o estado completo está em handoff_result.`
  }
  return `Filha "${alias}" despachada para ${repoLabel}. Mande AGORA a primeira SendMessage({ to: "${alias}", ... }) — é ela que abre o canal de volta (a filha responde a quem escreveu primeiro).`
}

// Resolve label+role de um repo por id (pra descrever a ponta oposta de uma aresta).
// Recusa do dedup por repo-alvo, montada a partir do handoff que o create achou
// dentro da transação. Diz de quem é a filha (sem entregar o handle) e como forçar.
function duplicateMessage(
  existing: Handoff,
  targetLabel: string,
  mother: string | null,
): string {
  const alias = handoffStore.childAlias(existing.childSessionId)
  const who = alias ? `a filha "${alias}"` : 'uma filha (ainda sem alias)'
  const status = `(status: ${existing.status})`
  const tail =
    'Para trabalhar em paralelo no mesmo repo, use outro worktree (featureId com worktree registrado) ou mode "plan" se a filha só lê. Se este trabalho precisa substituir a atual, chame de novo com force: true e forceReason explicando o motivo (a atual vira interrupted); senão aguarde a atual concluir.'
  if (mother && existing.motherSessionId === mother) {
    const channel = sessionsHaveSendMessage(mother, existing.childSessionId)
      ? `SendMessage({ to: "${alias ?? ''}" })`
      : 'handoff_message (o handoffId está em handoff_list)'
    return `Você JÁ despachou ${who} para ${targetLabel} ${status} — ela é sua. Fale com ela por ${channel} ou acompanhe por handoff_result em vez de despachar outra. ${tail}`
  }
  if (mother) {
    return `${targetLabel} já tem ${who} ativa ${status} e ela NÃO é sua — foi despachada por outra sessão-mãe. Não assuma o controle de uma filha que você não despachou. ${tail}`
  }
  return `${targetLabel} já tem ${who} ativa ${status} — e ela pode NÃO ser sua: sem identidade da sessão-mãe, a posse é por diretório de trabalho. Não assuma o controle de uma filha que você não despachou. ${tail}`
}

function repoBrief(id: string): {
  id: string
  label: string
  role: string | null
} {
  const row = getDb().prepare('SELECT id, label, role FROM repos WHERE id = ?').get(id) as
    { id: string; label: string; role: string | null } | undefined
  if (!row) return { id, label: id, role: null }
  return row
}

const repoConnectionsGetSchema = z.object({ repo: z.string().min(1) })

const handoffMode = z.enum(['plan', 'auto-edits', 'interactive'])

// Sem mode explícito a filha implementa (auto-edits). No Codex, editar é escolha
// explícita: o default dele continua 'plan'.
export function defaultHandoffMode(
  mode: HandoffMode | undefined,
  provider: AgentProviderId,
): HandoffMode {
  return mode ?? (provider === 'claude' ? 'auto-edits' : 'plan')
}

const sessionHandoffSchema = z.object({
  targetRepo: z.string().min(1),
  task: z.string().min(1),
  fromRepo: z.string().min(1).optional(),
  featureId: z.string().min(1).optional(),
  context: z.string().optional(),
  // Modo de permissão da filha. 'plan' (read-only) p/ investigação; 'auto-edits'
  // (edita, com denylist destrutivo) p/ implementação; 'interactive' = pergunta
  // tudo (legado). Default: 'auto-edits' — filha despachada é implementer; em
  // branch protegida ela ganha worktree próprio (child-worktree.ts).
  mode: handoffMode.optional(),
  // Substitui a filha que escreve no mesmo diretório de trabalho (default: recusa
  // com erro, sem entregar o handle da filha que já está lá). Exige forceReason,
  // gravado em handoff_events: só existe UMA filha que escreve por diretório
  // (índice da migration 057).
  force: z.boolean().optional(),
  forceReason: z.string().trim().min(1).max(500).optional(),
  // CLI da filha. Default 'claude'. 'codex' (experimental) sobe em 'plan' ou, com
  // worktree sempre próprio, em 'auto-edits'.
  provider: z.enum(['claude', 'codex']).optional(),
})

const handoffResultSchema = z.object({ handoffId: z.string().min(1) })

// Espelha HandoffStatus em shared/types/ipc.ts. needs_input é in-flight (vivo);
// interrupted é recuperável (filha morreu sem erro real, NÃO conta como ativo).
const handoffStatusEnum = z.enum([
  'pending',
  'approved',
  'running',
  'needs_input',
  'done',
  'rejected',
  'failed',
  'interrupted',
])

const handoffListSchema = z.object({
  status: z.union([handoffStatusEnum, z.array(handoffStatusEnum)]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  scope: z.enum(['mine', 'all']).optional(),
})

const handoffWaitSchema = z.object({
  handoffIds: z.array(z.string().min(1)).max(50).optional(),
  waitSeconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional(),
})

const handoffReportSchema = z.object({
  handoffId: z.string().min(1),
  summary: z.string().min(1),
})

const handoffProgressSchema = z.object({
  handoffId: z.string().min(1),
  step: z.string().min(1),
})

// Mensagem da MÃE → filha (resposta a um needs_input, ou orientação no meio do
// trabalho). text não-vazio, cap 4096 (uma colagem; prompts longos vão no kickoff).
const handoffMessageSchema = z.object({
  resumeInterrupted: z.boolean().optional(),
  handoffId: z.string().min(1),
  text: z.string().min(1).max(4096),
  // Com requestId a mensagem é a resposta àquele pedido (mesmo caminho de handoff_answer).
  requestId: z.string().min(1).optional(),
})

const requestOptionSchema = z.object({
  key: z.string().min(1).max(8),
  label: z.string().min(1).max(300),
  detail: z.string().max(600).optional(),
})
const requestKindEnum = z.enum(['decision', 'confirmation', 'human_action', 'question'])
const requestRiskEnum = z.enum(['destructive_data', 'deploy_infra_spend'])

// Campos estruturados comuns ao ask e ao escalate. decision exige 2+ opções, e a
// recomendação, quando há opções, tem de ser uma key delas.
function refineRequestFields(
  v: { kind?: string; options?: Array<{ key: string }>; recommendation?: string },
  c: z.RefinementCtx,
): void {
  const options = v.options ?? []
  if (v.kind === 'decision' && options.length < 2) {
    c.addIssue({ code: 'custom', path: ['options'], message: 'kind "decision" exige de 2 a 6 options.' })
  }
  if (v.recommendation && options.length > 0 && !options.some((o) => o.key === v.recommendation)) {
    c.addIssue({
      code: 'custom',
      path: ['recommendation'],
      message: 'recommendation tem de ser a key de uma das options.',
    })
  }
  if (new Set(options.map((o) => o.key)).size !== options.length) {
    c.addIssue({ code: 'custom', path: ['options'], message: 'keys de options repetidas.' })
  }
}

// Pergunta levantada PELA FILHA → mãe (decisão/bloqueio). Só handoffId+question
// é o formato antigo (briefings velhos, Codex): continua valendo, vira kind question.
const handoffAskSchema = z
  .object({
    handoffId: z.string().min(1),
    question: z.string().min(1).max(4096),
    kind: requestKindEnum.optional(),
    options: z.array(requestOptionSchema).max(6).optional(),
    recommendation: z.string().max(600).optional(),
    costOfError: z.string().max(600).optional(),
    risk: requestRiskEnum.optional(),
    resolver: z.enum(['mother', 'human_only']).optional(),
    idempotencyKey: z.string().max(120).optional(),
  })
  .superRefine(refineRequestFields)

// Resposta da MÃE a um pedido da filha, por id.
const handoffAnswerSchema = z.object({
  handoffId: z.string().min(1),
  requestId: z.string().min(1),
  choice: z.string().min(1).max(8).optional(),
  text: z.string().max(4096).optional(),
  reject: z.boolean().optional(),
  idempotencyKey: z.string().min(1).max(120).optional(),
})

// Escalação da MÃE ao humano: de um pedido existente (requestId) ou de um novo.
const handoffEscalateSchema = z
  .object({
    handoffId: z.string().min(1),
    requestId: z.string().min(1).optional(),
    kind: requestKindEnum.optional(),
    question: z.string().min(1).max(4096).optional(),
    options: z.array(requestOptionSchema).max(6).optional(),
    recommendation: z.string().max(600).optional(),
    costOfError: z.string().max(600).optional(),
    risk: requestRiskEnum.optional(),
  })
  .superRefine((v, c) => {
    if (!v.requestId && !v.question) {
      c.addIssue({ code: 'custom', path: ['question'], message: 'sem requestId, question é obrigatório.' })
    }
    refineRequestFields(v, c)
  })

function requestView(r: HandoffRequest) {
  return {
    id: r.id,
    kind: r.kind,
    question: r.question,
    options: r.options,
    recommendation: r.recommendation,
    costOfError: r.costOfError,
    resolver: r.resolver,
    status: r.status,
    answer: r.answer,
    answerNote: r.answerNote,
  }
}

// Só quando há o que dizer: a lista vazia custaria contexto em toda leitura.
function undeliveredView(handoffId: string, textCap?: number) {
  const undelivered = lostMessages(handoffId, textCap)
  return undelivered.length > 0 ? { undelivered } : {}
}

// GUARD DE POSSE das tools de filha (report/progress/ask). O carimbo de sessão do
// MCP identifica QUEM chamou — para a filha, é o mesmo `sessions.id` que mora em
// handoffs.child_session_id.
//
// Por que existe: depois da passagem de bastão a ANTECESSORA continua viva
// (decisão de produto) e ainda tem o handoffId no contexto dela. Sem esta
// checagem, o handoff_report dela ao fim do próprio turno marcaria como `done` um
// trabalho que agora é da sucessora — o card fecharia no painel com a sucessora
// ainda trabalhando.
//
// RETROCOMPATIBILIDADE (o que NÃO pode quebrar): handoff sem filha atrelada, ou
// chamador sem carimbo (config MCP global/legada, sessão que subiu antes do
// carimbo por sessão), passa direto — não dá pra distinguir "legado" de
// "passou o bastão" quando não há identidade, e recusar aí quebraria handoffs em
// curso. O guard só morde quando as DUAS identidades existem e divergem.
function assertCurrentChild(
  handoff: { id: string; childSessionId: string | null },
  ctx: McpRequestContext,
  action: string,
): void {
  const caller = ctx.motherSessionId
  if (!caller || !handoff.childSessionId) return
  if (handoff.childSessionId === caller) return
  const nowAlias = handoffStore.childAlias(handoff.childSessionId)
  throw new Error(
    `${action} recusado: este handoff (${handoff.id}) já não é seu. Você passou o bastão — quem responde por ele agora é ${nowAlias ? `a sessão "${nowAlias}"` : 'a sessão sucessora'}, e fechar/atualizar o card daqui apagaria o trabalho dela. Se tem algo a dizer sobre esse trabalho, ${sessionsHaveSendMessage(caller, handoff.childSessionId) ? 'mande por SendMessage' : 'diga ao usuário'}; encerre o SEU turno sem tocar no handoff.`,
  )
}

// Simétrica a assertCurrentChild, para as tools da MÃE. Só a mãe real do handoff
// responde ou escala:
//   - a filha nunca responde nem escala o próprio pedido;
//   - handoff sem mãe identificada (motherSessionId nulo) só o humano resolve, pela Room;
//   - carimbo divergente da mãe é recusado.
// strict=true (handoff_escalate, sem legado a proteger): sem carimbo recusa.
// strict=false (handoff_answer, handoff_message{requestId}): sem carimbo passa,
// como assertCurrentChild (config MCP legada não tem identidade). A trava
// human_only NÃO depende daqui: ela está no resolver do pedido.
function assertCurrentMother(
  handoff: { id: string; motherSessionId: string | null; childSessionId: string | null },
  ctx: McpRequestContext,
  action: string,
  opts: { strict: boolean },
): void {
  const caller = ctx.motherSessionId
  const verb = action === 'handoff_escalate' ? 'escalar' : 'responder'
  if (caller && handoff.childSessionId && caller === handoff.childSessionId) {
    throw new Error(
      `${action} recusado: só a mãe deste handoff (${handoff.id}) pode ${verb} — você é a filha, e a filha nunca resolve o próprio pedido. Use handoff_ask e espere a resposta.`,
    )
  }
  if (!handoff.motherSessionId) {
    throw new Error(
      `${action} recusado: o handoff ${handoff.id} não tem sessão-mãe identificada — só o humano resolve os pedidos dele, pela Room.`,
    )
  }
  if (caller === handoff.motherSessionId) return
  if (!caller && !opts.strict) return
  throw new Error(
    `${action} recusado: só a mãe deste handoff (${handoff.id}) pode ${verb} — ${caller ? 'você não é ela' : 'esta sessão não tem carimbo de identidade'}. Se você é a filha, use handoff_ask.`,
  )
}

// Caminho comum de handoff_answer e handoff_message{requestId}: resolve como mãe,
// entrega a resposta a quem perguntou e devolve o que segue aberto.
function answerAsMother(
  notify: McpNotify,
  ctx: McpRequestContext,
  args: {
    handoffId: string
    requestId: string
    choice?: string
    text?: string
    reject?: boolean
    idempotencyKey?: string
  },
  action: string,
) {
  const handoff = handoffStore.get(args.handoffId)
  if (!handoff) throw new Error(`handoff não encontrado: ${args.handoffId}`)
  assertCurrentMother(handoff, ctx, action, { strict: false })
  const req = requestStore.get(args.requestId)
  if (!req || req.handoffId !== args.handoffId) {
    throw new Error(`pedido ${args.requestId} não pertence ao handoff ${args.handoffId}.`)
  }
  if (!args.reject && args.choice === undefined && !args.text?.trim()) {
    throw new Error(`${action}: informe choice (key de uma option) ou text.`)
  }
  let resolved: requestStore.ResolveResult
  try {
    resolved = requestStore.resolveRequest(args.requestId, {
      choice: args.choice,
      text: args.text,
      reject: args.reject,
      idempotencyKey: args.idempotencyKey,
      by: 'mother',
    })
  } catch (err) {
    if (err instanceof HumanOnlyError) throw new Error(`${action} recusado: ${err.message}`)
    throw err
  }
  // Retry da mesma resposta: devolve o gravado sem entregar de novo à filha.
  const answered = resolved.request
  let reads = true
  const delivery = resolved.replayed ? null : deliverAnswer(answered, () => reads)
  const updated = handoffStore.get(args.handoffId)!
  notify.broadcast('handoff:updated', updated)
  if (updated.childSessionId) {
    emitSessionLinkPulse({
      fromSessionId: ctx.motherSessionId ?? updated.motherSessionId,
      toSessionId: updated.childSessionId,
      kind: 'answer',
    })
  }
  const result = {
    status: updated.status,
    requestStatus: answered.status,
    openRequestIds: requestStore.listOpen({ handoffId: args.handoffId }).map((r) => r.id),
  }
  if (!delivery) {
    return ok({
      ...result,
      deliveryDetail: 'Este pedido já estava respondido: a resposta gravada não foi reenviada.',
    })
  }
  return withinReportWindow(delivery, () => (reads = false)).then((report) => {
    if (report.delivery !== 'undelivered') return ok({ ...result, ...report })
    // A recusa reabriu o pedido (answer-delivery): o estado de antes da entrega mentiria.
    const requestStatus = requestStore.get(args.requestId)?.status ?? answered.status
    const why =
      requestStatus === 'open'
        ? 'A resposta não chegou à filha e o pedido voltou a ficar aberto: responda de novo quando houver canal.'
        : 'A resposta está gravada no pedido, mas a entrega à filha não se confirmou.'
    return ok({
      status: handoffStore.get(args.handoffId)?.status,
      requestStatus,
      openRequestIds: requestStore.listOpen({ handoffId: args.handoffId }).map((r) => r.id),
      ...report,
      deliveryDetail: `${why} ${report.deliveryDetail}`,
    })
  })
}

// Acordar uma pane dormindo leva até 2 min, mais que o prazo de uma chamada MCP.
const DELIVERY_REPORT_MS = 20_000

function withinReportWindow(
  delivery: Promise<DeliveryReport>,
  onTimeout: () => void,
): Promise<DeliveryReport> {
  let timer: NodeJS.Timeout
  const pending = new Promise<DeliveryReport>((resolve) => {
    timer = setTimeout(
      () => {
        onTimeout()
        resolve({
          delivery: 'queued',
          deliveryDetail:
            'A entrega ainda está em andamento. Não reenvie: você será avisada se ela falhar.',
        })
      },
      DELIVERY_REPORT_MS,
    )
  })
  return Promise.race([delivery, pending]).finally(() => clearTimeout(timer))
}

function handoffTools(notify: McpNotify, ctx: McpRequestContext): ToolDef[] {
  return [
    {
      name: 'repo_connections_get',
      title: 'Get repo connections',
      description:
        'Inspect a repo (by label or path) and its dependency-graph connections to other repos. Optional context for session_handoff — not required to delegate.',
      inputSchema: repoConnectionsGetSchema,
      handler: (args) => {
        const { repo } = repoConnectionsGetSchema.parse(args)
        const r = resolveRepo(repo)
        const connections = repoDepStore.listByRepo(r.id).map((edge) => {
          const outgoing = edge.fromRepoId === r.id
          const otherId = outgoing ? edge.toRepoId : edge.fromRepoId
          return {
            id: edge.id,
            kind: edge.kind,
            label: edge.label,
            direction: (outgoing ? 'outgoing' : 'incoming') as 'outgoing' | 'incoming',
            otherRepo: repoBrief(otherId),
          }
        })
        return ok({
          repo: {
            id: r.id,
            label: r.label,
            path: r.path,
            role: r.role,
            project: r.projectName,
          },
          connections,
        })
      },
    },
    {
      name: 'session_handoff',
      title: 'Hand off work to another repo',
      description:
        'Delegate end-to-end work to any other registered repo. Repo dependencies, when they exist, only add context to the child briefing. Spawns the child session immediately — no human approval step. Pass fromRepo = the repo you are working in (orients the context). Choose mode (default "auto-edits"; "plan" only when passed explicitly): "plan" (for investigation: starts in plan mode with Edit/Write/commit/push denied, but it is NOT a sandbox — if the user approves ExitPlanMode in the child, Bash can still write files via cp, sed -i, redirection, etc.; it does not hold the directory lock), "auto-edits" (default — child edits files, runs installs/builds/tests and commits autonomously, destructive commands blocked; if the target checkout is on a protected branch (main/master/staging/develop) the child gets its own worktree at <repo>/.worktrees/child-<alias> on branch child/<alias>-<id> and may push it and open a PR), or "interactive" (asks for everything; Claude only). Ownership is per WORKING DIRECTORY (the feature worktree of the target repo, else the repo root), and only children that WRITE count: several children may share a repo in different worktrees, and a "plan" child may share the same checkout with a writer. If another writing child is already active in the same directory the call is REFUSED with an error — either because you already dispatched it, or because it belongs to another mother session and you do not inherit it. force=true together with forceReason (required, recorded in the handoff trail) REPLACES that writer (it becomes interrupted; its child session is not killed). Returns { handoffId, alias, status }. `alias` is the child session name. When both sessions are Claude it is also the SendMessage ADDRESS: send it the first SendMessage({ to: alias, message: ... }) right after this call — that message establishes the channel back to you (the child answers whoever wrote first). With Codex on either side there is no SendMessage: talk through handoff_message and answer requests with handoff_answer. Durable state stays in handoff_list / handoff_result. Optional provider: "claude" (default) or "codex" (experimental). A Codex child defaults to mode "plan" (read-only). With mode "auto-edits" it edits, commits, pushes its branch and opens a PR, always in its own new worktree on a child/* branch, even when the target checkout is not on a protected branch: it starts from the last commit there, so commit anything it needs first. The call is refused when that worktree cannot be created. Commands outside the Codex sandbox may wait for the user\'s approval. Mode "interactive" is refused for Codex.',
      inputSchema: sessionHandoffSchema,
      handler: (args) => {
        const input = sessionHandoffSchema.parse(args)
        const provider = input.provider ?? 'claude'
        if (provider === 'codex' && input.mode === 'interactive') {
          throw new Error(
            'mode "interactive" não existe para uma filha Codex. Use "auto-edits" (edita num worktree próprio; o que sai da sandbox pede aprovação) ou "plan" (somente leitura).',
          )
        }
        // O gate humano spawna pelo renderer, que não sabe o provider (o handoff
        // não o guarda): a filha subiria como claude em silêncio.
        if (provider !== 'claude' && getPref('handoffs.requireApproval', false)) {
          throw new Error(
            'provider "codex" não é suportado com a aprovação humana ligada (pref handoffs.requireApproval). Desligue a aprovação ou use provider "claude".',
          )
        }

        // Reconcilia órfãos ANTES do dedup: filha morta/crashada não pode barrar
        // um despacho novo pro mesmo repo-alvo como falso-ativo.
        // A mãe chamadora pode ter filhas de outros repos entre as órfãs: elas
        // ficam sabendo pelo wake (o filtro de eco não vale, ela não foi a autora).
        handoffStore.reconcileStuck(undefined, (id) => void wakeMotherFor(id, 'interrupted'))

        const target = resolveRepo(input.targetRepo)
        const from = input.fromRepo ? resolveRepo(input.fromRepo) : null

        // force sem motivo é recusado antes de qualquer efeito: o motivo é o que
        // fica na trilha quando um handoff ativo é substituído.
        if (input.force && !input.forceReason) {
          return ok({
            error:
              'force: true exige forceReason (por que substituir a filha que escreve neste diretório). Ele fica gravado na trilha do handoff.',
          })
        }

        // Arestas do target → shape do compose, orientadas pela MÃE (fromRepo).
        // Prioriza as que tocam o fromRepo; se não há fromRepo, ainda inclui as
        // do target com uma direção plausível.
        const allEdges = repoDepStore.listByRepo(target.id)
        const toCompose = (edge: RepoDependency): HandoffEdge => {
          const targetIsFrom = edge.fromRepoId === target.id
          return {
            kind: edge.kind,
            label: edge.label,
            // from-mother: mãe → target (aresta entra no target).
            // to-mother:   target → mãe (aresta sai do target).
            direction: targetIsFrom ? 'to-mother' : 'from-mother',
          }
        }
        const edges: HandoffEdge[] = from
          ? allEdges
              .filter((e) => e.fromRepoId === from.id || e.toRepoId === from.id)
              .map(toCompose)
          : allEdges.map(toCompose)

        // Sem featureId explícito a filha trabalha na frente da mãe — mesma regra
        // do prepareHandoff e do spawn-child. Resolvido aqui (e não só no spawn)
        // pra que o registro do handoff e o briefing falem da mesma feature.
        const motherFeatureId = ctx.motherSessionId
          ? ((
              getDb().prepare('SELECT feature_id FROM sessions WHERE id = ?').get(
                ctx.motherSessionId,
              ) as { feature_id: string | null } | undefined
            )?.feature_id ?? null)
          : null
        const featureId = inheritFeatureId(input.featureId, motherFeatureId)
        const featureTitle = featureId
          ? ((
              getDb().prepare('SELECT title FROM features WHERE id = ?').get(featureId) as
                { title: string } | undefined
            )?.title ?? null)
          : null

        const handoffId = randomUUID()
        const mode = defaultHandoffMode(input.mode, provider)
        // Alias = identidade endereçável da filha. Resolvido ANTES do compose
        // porque o briefing anuncia à filha o próprio apelido, e antes do spawn
        // porque é o `-n <name>` — o endereço do SendMessage.
        const alias = buildHandoffAlias({
          role: roleForHandoffMode(mode),
          task: input.task,
          taken: handoffStore.activeSessionNames(),
        })
        // Filha que escreve não cai numa branch protegida: ganha worktree próprio
        // (child-worktree.ts). A do Codex, sempre: é o que libera a edição. plan fica
        // onde está.
        const baseWorkDir = resolveHandoffWorkDir(target.id, featureId)
        const workspace =
          mode !== 'plan' && baseWorkDir
            ? ensureChildWorkspace({
                workDir: baseWorkDir,
                alias,
                handoffId,
                always: provider === 'codex',
              })
            : undefined
        // Recusa ANTES de criar o handoff: filha Codex que editaria sem trava nunca
        // vira linha no inbox. O spawnSession repete a checagem (autoridade).
        try {
          assertAutonomousSpawnGuarded(
            provider,
            resolvePermissionMode(permissionModeForHandoffMode(mode)),
            true,
            { native: true, ownWorktree: workspace?.created ?? false },
          )
        } catch (err) {
          discardChildWorkspace(workspace)
          const why = workspace?.warning ? ` ${workspace.warning}` : ''
          throw new Error((err instanceof Error ? err.message : String(err)) + why)
        }
        const composed = composeHandoffPrompt({
          targetRepoLabel: target.label,
          targetRepoPath: target.path,
          motherRepoLabel: from?.label,
          task: input.task,
          edges,
          featureTitle,
          context: input.context,
          handoffId,
          alias,
          mode,
          provider: input.provider,
          motherProvider: sessionProvider(ctx.motherSessionId),
          workspace,
        })

        // Posse do diretório de trabalho decidida DENTRO do create, numa
        // transação (o índice UNIQUE da 057 é a garantia por baixo). Nunca devolve
        // o handle do handoff encontrado: entregar { handoffId, alias, status }
        // fazia uma mãe adotar a filha de OUTRA e passar a conversar com ela.
        let handoff: Handoff
        try {
          handoff = handoffStore.create(
            {
              id: handoffId,
              // Carimbo do app (null quando a sessão veio da config global legada).
              motherSessionId: ctx.motherSessionId,
              targetRepoId: target.id,
              // Origem da delegação (a mãe), pra instrumentação cross-repo. Null se
              // a MCP não passou fromRepo.
              fromRepoId: from?.id ?? null,
              featureId,
              task: input.task,
              contextJson: input.context ?? null,
              composedPrompt: composed,
              mode,
              workDir: workspace?.workDir,
            },
            input.force && input.forceReason ? { force: { reason: input.forceReason } } : {},
          )
        } catch (err) {
          // Recusado (posse) ou falhou: o worktree recém-criado não tem dono.
          discardChildWorkspace(workspace)
          if (!handoffStore.isHandoffDuplicateError(err)) throw err
          return ok({
            duplicate: true,
            error: duplicateMessage(err.existing, target.label, ctx.motherSessionId),
          })
        }

        // Kill-switch: com handoffs.requireApproval ligado o handoff nasce pending
        // e o gate humano da UI decide (e spawna pelo renderer). Default false —
        // delegar não pede aprovação.
        if (getPref('handoffs.requireApproval', false)) {
          notify.broadcast('handoff:updated', handoff)
          return ok({
            handoffId,
            alias: null,
            status: 'pending',
            message:
              'Aprovação humana está LIGADA (pref handoffs.requireApproval): o handoff aguarda o gate no app. Acompanhe com handoff_list/handoff_result — o alias aparece quando a filha subir.',
          })
        }

        // Spawn direto no MAIN (seam spawn-child), sem passar pelo renderer. O
        // broadcast abaixo é o que mantém a UI viva agora que ela não spawna mais.
        try {
          const kickoff = `Comece a tarefa do handoff descrita no seu contexto de sistema. Ao terminar, chame a MCP tool handoff_report com handoffId="${handoffId}".`
          const child = spawnHandoffChild({
            repoId: target.id,
            name: alias,
            featureId,
            motherSessionId: ctx.motherSessionId,
            initialPrompt: kickoff,
            systemPromptText: composed,
            permissionMode: permissionModeForHandoffMode(mode),
            provider: input.provider,
            handoffId,
          })
          const running = handoffStore.markRunning(handoffId, child.id)
          notify.broadcast('handoff:updated', running)
          emitSessionLinkPulse({ fromSessionId: ctx.motherSessionId, toSessionId: child.id, kind: 'task' })
          return ok({
            handoffId,
            alias,
            status: running.status,
            message: handoffDispatchMessage(
              alias,
              target.label,
              hasSendMessage(sessionProvider(ctx.motherSessionId), input.provider),
            ),
          })
        } catch (err) {
          // Spawn falhou (repo sumiu do disco, PTY não subiu): o handoff não pode
          // ficar preso em pending — vira failed com o erro visível no inbox.
          const msg = err instanceof Error ? err.message : String(err)
          const failed = handoffStore.fail(handoffId, msg)
          notify.broadcast('handoff:updated', failed)
          // Eco no caso normal (a mãe recebe o erro neste retorno): o filtro decide.
          // Sem carimbo (config legada) vira linha not_running no ledger.
          void wakeMotherFor(handoffId, 'spawn_failed', { actorSessionId: ctx.motherSessionId })
          return ok({
            handoffId,
            alias: null,
            status: failed.status,
            error: msg,
          })
        }
      },
    },
    {
      name: 'handoff_result',
      title: 'Poll handoff result',
      description:
        'Read the durable state and live TELEMETRY of one handoff — not the conversation channel (that is SendMessage to the child alias when both sessions are Claude, handoff_message otherwise). Returns { status, currentStep, stepUpdatedAt, pendingQuestion, summary, error } plus { liveStatus, lastActivityAt, lastText, tokens }, which cross-session messaging does NOT give you: liveStatus (working|waiting|idle|ended) reflects the child PTY in real time, so it is how you tell genuine progress from a stall. status=needs_input means the child raised a blocker (pendingQuestion) — answer it with handoff_answer, or over SendMessage when both sessions are Claude. needs_input only clears when the answer goes through handoff_answer, handoff_message or the app inbox; the child reporting progress does NOT clear it, so a needs_input whose currentStep keeps advancing means the child already got your answer off-band and resumed. undelivered (only when non-empty) lists your messages and answers that did not reach the child: text, requestId, reason, at, and resend (true = it will never arrive, send it again; false = it may still go through, do not resend). Read this when a <pitwall-handoff-update> arrives or you need detail; do not busy-poll in place of talking to the child.',
      inputSchema: handoffResultSchema,
      handler: (args) => {
        const { handoffId } = handoffResultSchema.parse(args)
        const handoff = handoffStore.get(handoffId)
        if (!handoff) throw new Error(`handoff não encontrado: ${handoffId}`)

        // A mãe está lendo o resultado: se já está done, marca como consumido
        // (proxy de "a mãe consumiu o resultado"). Idempotente no store.
        if (handoff.status === 'done') handoffStore.markConsumed(handoffId)

        // Enriquecimento ao vivo: resolve childSessionId (sessions.id) → cc_session_id
        // e cruza com a derivação do session-activity (índice de PIDs + tail do JSONL).
        // Null quando a filha ainda não foi atrelada ou já não está no índice.
        const activity = childActivity(handoff.childSessionId)

        return ok({
          status: handoff.status,
          currentStep: handoff.currentStep,
          stepUpdatedAt: handoff.stepUpdatedAt,
          pendingQuestion: handoff.pendingQuestion,
          summary: handoff.summary,
          error: handoff.error,
          ...(handoff.status === 'interrupted' ? { canResumeForMessage: canResumeForMessage(handoff, ctx) } : {}),
          liveStatus: activity?.status ?? null,
          lastActivityAt: activity?.lastActivityAt ?? null,
          lastText: activity?.lastText ?? null,
          tokens: activity?.tokens ?? null,
          requests: requestStore.listFor(handoffId).map(requestView),
          ...undeliveredView(handoffId),
        })
      },
    },
    {
      name: 'handoff_message',
      title: 'Message the child session',
      description:
        'Send a message to the child; it arrives as a new turn. With Codex on either side this IS the channel. When both sessions are Claude it is the FALLBACK: the primary way is SendMessage({ to: <alias from handoff_list>, ... }), and handoff_message is for when the child never bound a cross-session socket or your message came back held/undelivered. It requires the handoff in-flight (running or needs_input) AND the child process alive; after delivery the child resumes (status back to running). For an interrupted child check handoff_result first. Only when canResumeForMessage is true, set resumeInterrupted: true with text and no requestId to resume the original Claude session after an app restart. Otherwise leave recovery to the user. A child that delivered (done) and went to sleep has no process, so SendMessage cannot reach it — handoff_message wakes it in the background and delivers the text (woke: true). The handoff stays done and is NOT reopened: the child answers over SendMessage (with Codex on either side, read its reply in handoff_result lastText) and you will not be woken by this handoff again; new work needs a new session_handoff. A child the user ended is never woken by you (the error says so). Read the pending blocker with handoff_result first. ANSWERING A REQUEST = handoff_answer(requestId) or handoff_message with requestId (between two Claude sessions, also SendMessage citing the requestId): that closes exactly that request and takes it off the queue. Without requestId the text only closes a request when exactly one non-human_only request is open; it is REFUSED when every open request is human_only (only the human resolves those — use handoff_escalate), and otherwise the return lists the requests still open. The return says what really happened: delivery = "delivered" | "queued" (accepted, not read yet: do not resend) | "undelivered", with deliveryDetail saying how to proceed.',
      inputSchema: handoffMessageSchema,
      handler: (args) => {
        const { handoffId, text, requestId, resumeInterrupted } = handoffMessageSchema.parse(args)
        if (resumeInterrupted) {
          const h = handoffStore.get(handoffId)
          if (requestId || !h || !canResumeForMessage(h, ctx)) {
            throw new Error('Retomada recusada. Confira canResumeForMessage em handoff_result e envie apenas texto, sem requestId.')
          }
          return messageRestartedChild(h, text).then((delivery) => {
            const openRequestIds = requestStore.listOpen({ handoffId }).map((r) => r.id)
            return ok({
              status: handoffStore.get(handoffId)?.status,
              resumed: true,
              delivered: delivery.delivered,
              queued: !delivery.delivered,
              delivery: delivery.delivered ? 'delivered' : 'queued',
              ...(delivery.deliveryDetail && { deliveryDetail: delivery.deliveryDetail }),
              childAlias: delivery.childAlias,
              openRequestIds,
              ...(openRequestIds.length > 0 && {
                warning: 'A retomada preservou as perguntas abertas. Responda com handoff_answer antes de aguardar a entrega.',
              }),
            })
          })
        }
        if (requestId) {
          return answerAsMother(notify, ctx, { handoffId, requestId, text }, 'handoff_message')
        }
        const handoff = handoffStore.get(handoffId)
        if (!handoff) throw new Error(`handoff não encontrado: ${handoffId}`)
        if (handoff.motherSessionId) {
          assertCurrentMother(handoff, ctx, 'handoff_message', { strict: false })
        }
        if (handoff.status !== 'running' && handoff.status !== 'needs_input') {
          // Encerrada pelo usuário vem antes de tudo: a mãe não a traz de volta.
          if (handoff.endedByUserAt != null) {
            throw new Error(
              `handoff ${handoffId}: o usuário encerrou esta filha no Pitwall (status: ${handoff.status}). A mãe não a acorda: ela segue vinculada e só o usuário a retoma. A mensagem não foi entregue; não re-despache este trabalho por conta própria.`,
            )
          }
          // Dormindo = concluída que hibernou. Com a PTY ainda viva (o /exit não
          // saiu) não há o que acordar, e um segundo processo escreveria no mesmo
          // transcript. A filha Codex não hiberna: concluída sem processo (app
          // reaberto) é o sono dela.
          if (
            (handoff.childAsleep ||
              (handoff.status === 'done' &&
                sessionProvider(handoff.childSessionId) === 'codex')) &&
            handoff.childSessionId &&
            !ptyManager.isRunning(handoff.childSessionId)
          ) {
            return messageAsleepChild(
              handoff,
              text,
              ctx.motherSessionId ?? handoff.motherSessionId,
            ).then((woken) => {
              const to = woken.childAlias ? `SendMessage({ to: "${woken.childAlias}" })` : 'SendMessage'
              const reply = sessionsHaveSendMessage(handoff.motherSessionId, woken.childSessionId)
                ? `ela responde por ${to}, não por handoff_report, e você não será acordada por este handoff`
                : 'ela responde na própria conversa, e você não será acordada: leia o lastText em handoff_result'
              return ok({
                status: handoff.status,
                woke: true,
                delivered: woken.delivered,
                queued: !woken.delivered,
                delivery: woken.delivered ? 'delivered' : 'queued',
                childAlias: woken.childAlias,
                note: `A filha dormia e foi acordada em segundo plano. ${woken.delivered ? 'A mensagem foi entregue.' : (woken.deliveryDetail ?? 'A mensagem está na fila e entra quando a TUI dela ficar ociosa.')} O handoff continua done e não foi reaberto: ${reply}. Trabalho novo pede um novo session_handoff.`,
              })
            })
          }
          throw new Error(
            `handoff ${handoffId} não está em andamento (status: ${handoff.status}); só dá pra mandar mensagem a uma filha viva (running/needs_input).`,
          )
        }
        if (!handoff.childSessionId) {
          throw new Error(`handoff ${handoffId} ainda não tem sessão-filha atrelada.`)
        }
        if (!ptyManager.isRunning(handoff.childSessionId)) {
          throw new Error(
            `a sessão-filha do handoff ${handoffId} não está mais viva (PTY encerrada) — não dá pra entregar a mensagem.`,
          )
        }
        // Só pedidos human_only abertos: o texto da mãe seria lido pela filha como a
        // resposta que ela espera, e essa resposta só o humano pode dar.
        const openBefore = requestStore.listOpen({ handoffId })
        if (openBefore.length > 0 && openBefore.every((r) => r.resolver === 'human_only')) {
          throw new Error(
            `handoff_message recusado: todos os pedidos abertos deste handoff (${openBefore.map((r) => r.id).join(', ')}) são human_only — só o humano resolve, pela Room. A mensagem não foi entregue. Se o humano ainda não está vendo, use handoff_escalate.`,
          )
        }
        // A mãe não vê a tela da filha: o Enter do paste não pode cair num menu.
        const childId = handoff.childSessionId
        const track = (queued: QueuedPrompt | undefined, answered: string | null) => {
          if (!queued) return
          trackQueued(
            queued,
            { handoffId, reason: 'message' },
            { text, requestId: answered, by: 'mother' },
          )
        }
        const onAccepted = ({ queued, ...report }: ChildWriteReport): ToolResult => {
          // Sem requestId: fecha o pedido só se houver exatamente 1 aberto e ele
          // não for human_only. Com 0 ou ≥2, o status fica e a mãe recebe os ids.
          const {
            handoff: updated,
            openRequestIds,
            closedRequestId,
          } = handoffStore.resume(handoffId, { text, by: 'mother' })
          track(queued, closedRequestId)
          notify.broadcast('handoff:updated', updated)
          emitSessionLinkPulse({
            fromSessionId: ctx.motherSessionId ?? handoff.motherSessionId,
            toSessionId: childId,
            kind: handoff.status === 'needs_input' ? 'answer' : 'message',
          })
          const delivered = report.delivery === 'delivered'
          return ok({
            status: updated.status,
            delivered,
            ...(!delivered && { queued: true }),
            ...report,
            openRequestIds,
            ...(openRequestIds.length > 0 && {
              warning: `A mensagem ${delivered ? 'foi entregue' : 'está na fila'}, mas não respondeu ${openRequestIds.length === 1 ? 'o pedido' : 'os pedidos'} ${openRequestIds.join(', ')}: ${openRequestIds.length === 1 ? 'ele continua aberto' : 'eles continuam abertos'}. Responda cada um com handoff_answer(requestId) ou handoff_message com requestId.`,
            }),
          })
        }
        return injectIntoChildGuarded(childId, text).then(onAccepted, (err: unknown) => {
          // Sem prova de que chegou: nenhum pedido é fechado por esta mensagem.
          if (!(err instanceof ChildWriteRefusedError) || err.reason !== 'unconfirmed') throw err
          track(err.queued, null)
          return ok({
            status: handoffStore.get(handoffId)?.status,
            delivered: false,
            delivery: 'undelivered',
            deliveryDetail: UNCONFIRMED_DETAIL,
            openRequestIds: openBefore.map((r) => r.id),
          })
        })
      },
    },
    {
      name: 'handoff_ask',
      title: 'Ask the mother a question',
      description:
        'Called by the CHILD session when it hits a blocker it must NOT decide alone (out-of-scope work, material ambiguity, architectural trade-off, missing credential). Records ONE typed request and moves the handoff to needs_input. Structured fields (all optional except question): kind (decision | confirmation | human_action | question), options [{ key, label, detail? }] (decision needs 2 to 6), recommendation (the option key you recommend), costOfError (what breaks if wrong, and whether it is reversible), risk ("destructive_data" for destructive migration/data, "deploy_infra_spend" for deploy/infra/spend) — risk makes the request human_only: only the human resolves it, never the mother. Pushing to a protected branch and scope changes are NOT risk values. One question per call; two doubts = two calls, each answered separately by requestId. Never ask only in the terminal: a question outside handoff_ask does not exist for the mother or the human. The answer arrives as <pitwall-answer request-id="...">. When you and your orchestrator are both Claude sessions, send it the same blocker over SendMessage too. Then STOP and wait. Do NOT use for routine progress (handoff_progress) or completion (handoff_report).',
      inputSchema: handoffAskSchema,
      handler: (args) => {
        const { handoffId, ...input } = handoffAskSchema.parse(args)
        const existing = handoffStore.get(handoffId)
        if (!existing) throw new Error(`handoff não encontrado: ${handoffId}`)
        assertCurrentChild(existing, ctx, 'handoff_ask')
        // Filha sem carimbo (Codex/config legada) ainda tem destinatário para a resposta.
        const asker = ctx.motherSessionId ?? existing.childSessionId
        const { handoff: updated, request, created } = handoffStore.ask(
          handoffId,
          { ...input, kind: input.kind ?? 'question' },
          asker,
        )
        notify.broadcast('handoff:updated', updated)
        emitSessionLinkPulse({
          fromSessionId: existing.childSessionId ?? ctx.motherSessionId,
          toSessionId: updated.motherSessionId,
          kind: 'question',
        })
        // Toda pergunta nova acorda; a repetida por idempotencyKey não.
        if (created && updated.status === 'needs_input')
          void wakeMotherFor(handoffId, 'asked', { actorSessionId: ctx.motherSessionId })
        return ok({
          status: updated.status,
          requestId: request?.id ?? null,
          resolver: request?.resolver ?? null,
          pendingQuestion: updated.pendingQuestion,
        })
      },
    },
    {
      name: 'handoff_answer',
      title: 'Answer a child request',
      description:
        'Called by the MOTHER to answer ONE typed request of a child, by requestId (read them in handoff_result.requests). Equivalent: handoff_message with requestId or, between two Claude sessions, SendMessage to the child citing the requestId. choice = the option key; text = free answer or a note. reject: true declines the request (the child is told). Repeating the same answer (or the same idempotencyKey) on an already answered request returns the recorded answer instead of an error. The answer reaches the child as <pitwall-answer> at the end of its turn; the handoff only resumes when no request is left open. human_only requests (risk destructive_data / deploy_infra_spend, or escalated) are REFUSED here: only the human resolves them in the Room. If you think a request needs the human, call handoff_escalate. The return says what really happened: delivery = "delivered" | "queued" (accepted, not read yet: do not resend) | "undelivered", with deliveryDetail saying how to proceed.',
      inputSchema: handoffAnswerSchema,
      handler: (args) => answerAsMother(notify, ctx, handoffAnswerSchema.parse(args), 'handoff_answer'),
    },
    {
      name: 'handoff_escalate',
      title: 'Escalate a request to the human',
      description:
        'Called by the MOTHER of the handoff (only her) to put a decision in front of the human. With requestId: the child request becomes human_only and goes to the human queue (the answer reaches the child AND you). Without requestId: opens a new human_only request from you (kind, question, options, recommendation, costOfError, risk). You never decide a human_only request yourself. Use it for destructive migration/data or deploy/infra/spend, or anything you are not authorised to decide.',
      inputSchema: handoffEscalateSchema,
      handler: (args) => {
        const { handoffId, requestId, ...input } = handoffEscalateSchema.parse(args)
        const handoff = handoffStore.get(handoffId)
        if (!handoff) throw new Error(`handoff não encontrado: ${handoffId}`)
        assertCurrentMother(handoff, ctx, 'handoff_escalate', { strict: true })
        const mother = ctx.motherSessionId!
        let request: HandoffRequest
        if (requestId) {
          const existing = requestStore.get(requestId)
          if (!existing || existing.handoffId !== handoffId) {
            throw new Error(`pedido ${requestId} não pertence ao handoff ${handoffId}.`)
          }
          request = requestStore.escalateRequest(requestId, mother)
        } else {
          if (handoff.status !== 'running' && handoff.status !== 'needs_input') {
            throw new Error(
              `handoff ${handoffId} não está em andamento (status: ${handoff.status}); não há o que escalar.`,
            )
          }
          request = requestStore.createRequest(
            handoffId,
            {
              ...input,
              question: input.question!,
              kind: input.kind ?? 'question',
              resolver: 'human_only',
              escalatedBy: mother,
            },
            mother,
          ).request
        }
        // Escalar não acorda a mãe: ela é a autora.
        notify.broadcast('handoff:updated', handoffStore.get(handoffId))
        return ok({ requestId: request.id, resolver: request.resolver })
      },
    },
    {
      name: 'handoff_list',
      title: 'List handoffs',
      description:
        'Lists YOUR handoffs (the ones this session dispatched) by default — pass scope "all" to see every handoff — optionally filtered by status, most recent first, up to limit (default 20, max 100). When more match than limit, truncated is true and total says how many exist — raise limit or filter by status to see the rest. Returns { items, truncated, total }, each item { handoffId, alias, targetRepo, status, mode, currentStep, pendingQuestion, task }. `alias` is the child session name (e.g. "mauricio-auth-refactor") — when both sessions are Claude it is the ADDRESS for SendMessage({ to: alias }), so use it to talk to a running child in real time; with Codex on either side use handoff_message with the handoffId. null when the child has not spawned (or already died). This is the source of truth for the roster: prefer it over ListAgents, which also lists sessions that are not yours.',
      inputSchema: handoffListSchema,
      handler: (args) => {
        const { status, limit = 20, scope = 'mine' } = handoffListSchema.parse(args)
        // Sem carimbo (config legada) não há identidade para filtrar: todos, como antes.
        const mine = scope === 'mine' && ctx.motherSessionId ? ctx.motherSessionId : undefined
        const total = handoffStore.count({ status, motherSessionId: mine })
        const items = handoffStore
          .list({ status, motherSessionId: mine, limit })
          .map((h) => ({
            handoffId: h.id,
            alias: handoffStore.childAlias(h.childSessionId),
            targetRepo: h.targetRepoLabel,
            status: h.status,
            mode: h.mode,
            currentStep: h.currentStep,
            pendingQuestion: h.pendingQuestion,
            openRequests: requestStore.listOpen({ handoffId: h.id }).length,
            ...undeliveredView(h.id, 120),
            task: h.task,
          }))
        return ok({ items, truncated: total > items.length, total })
      },
    },
    {
      name: 'handoff_wait',
      title: 'Wait for updates from your children',
      description:
        'Fallback for when no <pitwall-handoff-update> can reach you, for example while you are yourself a child blocked in needs_input. Returns the child updates (asked/reported/failed/interrupted) not yet fetched, waiting up to waitSeconds (max 60) for the next one. Mothers, Claude or Codex, are woken automatically at the end of their turn and do NOT need this. Never call it in a loop: one call per stretch of work.',
      inputSchema: handoffWaitSchema,
      handler: async (args) => {
        const { handoffIds, waitSeconds = 0 } = handoffWaitSchema.parse(args)
        if (!ctx.motherSessionId)
          throw new Error(
            'handoff_wait exige a identidade da sessão (config MCP por sessão do Pitwall).',
          )
        const res = await waitForUpdates(ctx.motherSessionId, { handoffIds, waitSeconds })
        return ok(res as unknown as Record<string, unknown>)
      },
    },
    {
      name: 'handoff_progress',
      title: 'Report handoff progress',
      description:
        'Called by the CHILD session to report a NON-TERMINAL progress step (does NOT mark done). Use this throughout the work so handoff_result stays informative; progress does NOT wake the mother. It does NOT close a blocker you raised with handoff_ask: the handoff stays needs_input until the mother answers. Only handoff_report marks the work done.',
      inputSchema: handoffProgressSchema,
      handler: (args) => {
        const { handoffId, step } = handoffProgressSchema.parse(args)
        const existing = handoffStore.get(handoffId)
        if (!existing) throw new Error(`handoff não encontrado: ${handoffId}`)
        assertCurrentChild(existing, ctx, 'handoff_progress')
        const updated = handoffStore.progress(handoffId, step)
        notify.broadcast('handoff:updated', updated)
        // Só passo novo: repetir o mesmo passo não é notícia para a mãe.
        if (existing.currentStep !== updated.currentStep)
          emitSessionLinkPulse({
            fromSessionId: existing.childSessionId ?? ctx.motherSessionId,
            toSessionId: updated.motherSessionId,
            kind: 'progress',
          })
        // Progresso não responde pergunta aberta: se a filha segue bloqueada,
        // devolve o bloqueio junto (antes o progresso apagava a pergunta e a mãe
        // nunca chegava a vê-la).
        if (updated.status === 'needs_input') {
          return ok({
            status: updated.status,
            currentStep: updated.currentStep,
            pendingQuestion: updated.pendingQuestion,
            note: 'Progresso registrado, mas sua pergunta continua ABERTA — o handoff segue needs_input até a mãe responder. Não trate isto como resposta.',
          })
        }
        return ok({ status: updated.status, currentStep: updated.currentStep })
      },
    },
    {
      name: 'handoff_report',
      title: 'Report handoff result',
      description:
        'Called by the CHILD session ONLY when the handed-off work is fully complete AND verified (tests/typecheck pass). Records the summary and marks the handoff done. The mother is woken automatically. Do NOT call this before the work is actually finished — use handoff_progress for interim updates.',
      inputSchema: handoffReportSchema,
      handler: (args) => {
        const { handoffId, summary } = handoffReportSchema.parse(args)
        const existing = handoffStore.get(handoffId)
        if (!existing) throw new Error(`handoff não encontrado: ${handoffId}`)
        assertCurrentChild(existing, ctx, 'handoff_report')
        const updated = handoffStore.report(handoffId, summary)
        notify.broadcast('handoff:updated', updated)
        emitSessionLinkPulse({
          fromSessionId: existing.childSessionId ?? ctx.motherSessionId,
          toSessionId: updated.motherSessionId,
          kind: 'report',
        })
        // Só a 1ª transição para done acorda: o report duplicado não é notícia.
        if (existing.status !== 'done' && updated.status === 'done')
          void wakeMotherFor(handoffId, 'reported', { actorSessionId: ctx.motherSessionId })
        // Segundo report no mesmo handoff: o store preserva o summary original e
        // guarda este na trilha. Avisa em vez de responder um 'done' que finge
        // sucesso — antes o resultado duplicado sumia silenciosamente.
        if (existing.status === 'done') {
          return ok({
            status: updated.status,
            duplicate: true,
            warning: `handoff ${handoffId} já havia sido reportado — o summary original foi MANTIDO e este segundo ficou só na trilha de eventos. Se o resultado mudou de verdade, ${sessionsHaveSendMessage(existing.motherSessionId, existing.childSessionId) ? 'avise a mãe por SendMessage' : 'diga isso na sua resposta: a mãe lê a sua última mensagem por handoff_result'}.`,
          })
        }
        return ok({ status: updated.status })
      },
    },
  ]
}

// Espelha ListPullRunsFilter (repo-pull-store).
const repoPullRunListSchema = z.object({
  limit: z.number().int().positive().optional(),
})

// Histórico do auto-pull de repos (repo_pull_runs, migration 033) —
// visibilidade direta de "está funcionando?".
function repoPullTools(): ToolDef[] {
  return [
    {
      name: 'repo_pull_run_list',
      title: 'List repo auto-pull runs',
      description:
        'List the run history of the repo auto-pull/pull-all job (trigger auto|manual, timing, counts per status, per-repo results with branch breakdown), most recent first. Optional filter: limit (default 20).',
      inputSchema: repoPullRunListSchema,
      handler: (args) => {
        const filter = repoPullRunListSchema.parse(args)
        return ok({ items: repoPullStore.listPullRuns(filter) })
      },
    },
  ]
}

// ---- diagrams ----
//
// O caminho de escrita PREFERIDO do agente é o skeleton (shared/diagram-skeleton):
// nós/setas semânticos sem x/y, auto-layout no conversor. diagram_patch opera em
// cima da cena vigente (preserva o refino manual do humano); diagram_update
// substitui a cena inteira e só deve ser usado quando o redesenho é intencional.
// Delete é a exceção documentada no topo: two-step archive → delete + confirm.

// Espelha o CHECK de diagrams.kind (migration 038). Não há kind de UML: um
// valor novo exigiria migration recriando a tabela, então diagrama de classes
// usa 'other' (documentado na descrição do diagram_create).
const diagramKind = z.enum(['architecture', 'flow', 'sequence', 'er', 'mindmap', 'other'])

// Espelha DiagramParentType (shared/types/ipc.ts).
const diagramParentType = z.enum([
  'project',
  'repo',
  'feature',
  'task',
  'objective',
  'key_result',
  'session',
  'handoff',
])

// Espelha DiagramSkeletonElement (shared/diagram-skeleton.ts).
const skeletonElementType = z.enum([
  'rectangle',
  'ellipse',
  'diamond',
  'text',
  'arrow',
  'line',
  'entity',
  'class',
  'group',
  'frame',
])

// ER/UML (shared/diagram-shapes.ts): entity = tabela, class = 3 compartimentos;
// relation vira as pontas da seta.
const entityFieldSchema = z.object({
  name: z.string().min(1),
  type: z.string().optional(),
  pk: z.boolean().optional(),
  fk: z.boolean().optional(),
})
const diagramRelation = z.enum([
  '1:1',
  '1:N',
  'N:M',
  'association',
  'inheritance',
  'composition',
  'aggregation',
])
const blockFields = {
  name: z.string().optional(),
  fields: z.array(entityFieldSchema).optional(),
  attributes: z.array(z.string()).optional(),
  methods: z.array(z.string()).optional(),
  relation: diagramRelation.optional(),
}

const skeletonElementSchema = z.object({
  id: z.string().min(1),
  type: skeletonElementType,
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  label: z.object({ text: z.string() }).optional(),
  text: z.string().optional(),
  start: z.object({ id: z.string().min(1) }).optional(),
  end: z.object({ id: z.string().min(1) }).optional(),
  strokeColor: z.string().optional(),
  backgroundColor: z.string().optional(),
  ...blockFields,
  children: z.array(z.string().min(1)).optional(),
})

const skeletonSchema = z.array(skeletonElementSchema).superRefine((els, ctx) => {
  const nested = directlyNestedFrames(els)
  if (nested.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: `a frame cannot contain another frame (Excalidraw does not nest frames): ${nested.join(', ')}. Put a group between them or place the frame beside it.`,
    })
  }
})

// Layout ELK (electron/main/services/diagram-layout.ts). auto: o layout
// posiciona todo nó não pinado (x/y do skeleton são ignorados); keep: nada se
// move. direction: camadas LR (default) ou TB.
const diagramDirection = z.enum(['LR', 'TB'])
const diagramLayoutMode = z.enum(['auto', 'keep'])

// Cena Excalidraw crua (shape do Excalidraw, não nosso — elementos ficam unknown).
const diagramSceneSchema = z.object({
  elements: z.array(z.unknown()),
  appState: z.record(z.string(), z.unknown()).optional(),
})

const diagramLinkInputSchema = z.object({
  parentType: diagramParentType,
  parentId: z.string().min(1),
})

// Exatamente UM de elements|scene: skeleton e cena crua são caminhos exclusivos.
const exactlyOneSceneInput = (v: { elements?: unknown; scene?: unknown }) =>
  (v.elements !== undefined) !== (v.scene !== undefined)
const EXACTLY_ONE_MSG = 'provide exactly one of elements (skeleton) or scene (raw Excalidraw scene)'

const diagramCreateSchema = z
  .object({
    title: z.string().trim().min(1),
    kind: diagramKind.optional(),
    summary: z.string().min(1),
    elements: skeletonSchema.optional(),
    scene: diagramSceneSchema.optional(),
    links: z.array(diagramLinkInputSchema).optional(),
    direction: diagramDirection.optional(),
    layout: diagramLayoutMode.optional(),
    template: z.string().min(1).optional(),
    // Nome da pasta do hub: reaproveitada sem diferenciar caixa, criada se faltar.
    folder: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (v) => [v.elements, v.scene, v.template].filter((x) => x !== undefined).length === 1,
    { message: 'provide exactly one of elements (skeleton), scene (raw Excalidraw scene) or template (starter template id)' },
  )

const diagramGetSchema = z.object({
  id: z.string().min(1),
  format: z.enum(['skeleton', 'full']).default('skeleton'),
  // Geometria fora por padrão: coordenada lida tende a voltar velha num update.
  includeGeometry: z.boolean().default(false),
})

const diagramListSchema = z.object({
  status: z.enum(['active', 'archived', 'all']).default('active'),
  kind: diagramKind.optional(),
  parentType: diagramParentType.optional(),
  parentId: z.string().optional(),
  search: z.string().optional(),
  // Nome da pasta (sem diferenciar caixa); null = só os diagramas sem pasta.
  folder: z.string().trim().min(1).nullable().optional(),
})

const diagramMoveSchema = z.object({
  diagramId: z.string().min(1),
  folder: z.string().trim().min(1).max(200).nullable(),
})

// Espelha DiagramPatchOp: update = id + campos parciais do skeleton.
const diagramPatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), element: skeletonElementSchema }),
  z.object({
    op: z.literal('update'),
    id: z.string().min(1),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    label: z.object({ text: z.string() }).optional(),
    text: z.string().optional(),
    start: z.object({ id: z.string().min(1) }).optional(),
    end: z.object({ id: z.string().min(1) }).optional(),
    strokeColor: z.string().optional(),
    backgroundColor: z.string().optional(),
    ...blockFields,
  }),
  z.object({ op: z.literal('delete'), id: z.string().min(1) }),
])

const diagramPatchSchema = z.object({
  id: z.string().min(1),
  summary: z.string().min(1),
  ops: z.array(diagramPatchOpSchema).min(1),
  direction: diagramDirection.optional(),
  layout: diagramLayoutMode.optional(),
})

const diagramUpdateSchema = z
  .object({
    id: z.string().min(1),
    summary: z.string().min(1),
    elements: skeletonSchema.optional(),
    scene: diagramSceneSchema.optional(),
    direction: diagramDirection.optional(),
    layout: diagramLayoutMode.optional(),
  })
  .refine(exactlyOneSceneInput, { message: EXACTLY_ONE_MSG })

const diagramDeleteSchema = z.object({
  id: z.string().min(1),
  confirm: z.literal(true),
})

const diagramLinkSchema = z.object({
  id: z.string().min(1),
  parentType: diagramParentType,
  parentId: z.string().min(1),
})

// Meta + links, sem a cena: o retorno padrão das tools de diagrama (a cena crua
// tem centenas de KB; o agente trabalha no skeleton).
function diagramToMeta(diagram: Diagram): Record<string, unknown> {
  const { scene: _scene, ...meta } = diagram
  return meta
}

function diagramTools(notify: McpNotify, ctx: McpRequestContext): ToolDef[] {
  const foldersUpdated = (folderId: string | null) =>
    notify.broadcast('diagram:folders-updated', { folderId })
  const folderTools = {
    prefix: 'diagram' as const,
    items: 'diagrams',
    store: diagramStore,
    onChange: foldersUpdated,
  }
  return [
    {
      name: 'diagram_create',
      title: 'Create diagram',
      description:
        `Create a diagram on the Excalidraw canvas. Preferred input: elements = a SKELETON (semantic nodes/arrows WITHOUT coordinates; arrows reference node ids via start/end and support label). Node types: rectangle | ellipse | diamond | text, entity {name, fields:[{name,type,pk,fk}]} (ER table), class {name, attributes[], methods[]} (UML), group {label?, children[]} and frame {name, children[]} (containers laid out around their children; a frame cannot be a direct child of another frame). Arrow relation: 1:1 | 1:N | N:M (crow's foot) | association | inheritance (start = subclass) | composition | aggregation (start = the whole). The canvas lays it out with ELK: layered, orthogonal (elbow) arrows, parents centered on their children. direction = "LR" (default) | "TB". layout = "auto" (default; x/y in elements are IGNORED) | "keep" (honors x/y given in elements). Alternatively pass scene = a raw Excalidraw scene, or template = a starter template id (${DIAGRAM_TEMPLATES.map((t) => `${t.id} (${t.name})`).join(', ')}) laid out the same way — kind defaults to the template's; refine it afterwards with diagram_patch. Exactly one of elements|scene|template. kind = architecture | flow | sequence | er | mindmap | other; a UML class diagram uses kind "other" (there is no class/uml kind). Optional links attach it to parents (feature, task, objective, ...). Optional folder = hub folder name (reused case-insensitively, created if missing; see diagram_folder_list). Returns the diagram meta plus the skeleton derived from the stored scene (no geometry).`,
      inputSchema: diagramCreateSchema,
      handler: async (args) => {
        const input = diagramCreateSchema.parse(args)
        const template = input.template ? requireDiagramTemplate(input.template) : null
        const skeleton = input.elements ?? template?.skeleton
        const scene: DiagramScene = template
          ? await templateScene(template, { direction: input.direction, layout: input.layout })
          : skeleton
            ? {
                elements: await skeletonToElements(skeleton, {
                  direction: input.direction,
                  layout: input.layout,
                }),
              }
            : (input.scene as DiagramScene)
        // Pasta e diagrama na mesma transação: se o create falhar, a pasta recém-criada
        // não pode sobrar vazia no hub.
        const diagram = getDb().transaction(() =>
          diagramStore.create({
            title: input.title,
            kind: input.kind ?? template?.kind,
            scene,
            sourceFormat: skeleton ? 'skeleton' : 'scene',
            source: skeleton ? JSON.stringify(skeleton) : null,
            author: 'claude',
            summary: input.summary,
            links: withAuthorLinks(input.links, ctx),
            folderId: input.folder ? diagramStore.ensureFolder(input.folder).id : undefined,
          }),
        )()
        notify.broadcast('diagram:updated', diagram)
        if (diagram.folderId) foldersUpdated(diagram.folderId)
        return ok({
          diagram: diagramToMeta(diagram),
          skeleton: elementsToSkeleton(diagram.scene.elements),
        })
      },
    },
    {
      name: 'diagram_get',
      title: 'Get diagram',
      description:
        'Get one diagram by id. format "skeleton" (default) returns the meta, the semantic skeleton derived from the current scene, and the version history (metas); format "full" returns the raw Excalidraw scene. The skeleton omits x/y/width/height unless includeGeometry: true — never send coordinates back unless you mean to pin a node there. Returns { diagram: null } when not found.',
      inputSchema: diagramGetSchema,
      handler: (args) => {
        const { id, format, includeGeometry } = diagramGetSchema.parse(args)
        const diagram = diagramStore.get(id)
        if (!diagram) return ok({ diagram: null })
        if (format === 'full') return ok({ diagram })
        return ok({
          diagram: diagramToMeta(diagram),
          skeleton: elementsToSkeleton(diagram.scene.elements, { includeGeometry }),
          versions: diagramStore.listVersions(id),
        })
      },
    },
    {
      name: 'diagram_list',
      title: 'List diagrams',
      description:
        'List diagrams (metas only, no scene; each with its folderId). Optional filters: status (active default | archived | all), kind, parent (parentType + parentId), free-text search on title, folder by name (null = diagrams without a folder).',
      inputSchema: diagramListSchema,
      handler: (args) => {
        const { folder, ...filter } = diagramListSchema.parse(args)
        let folderId: string | null | undefined = folder === null ? null : undefined
        if (folder) {
          const match = diagramStore.findFolderByName(folder)
          if (!match) return ok({ items: [], note: `no folder named "${folder}"` })
          folderId = match.id
        }
        // Sem thumbnail: é um data-url de imagem, payload inútil pro agente.
        const items = diagramStore
          .list({ ...filter, folderId })
          .map(({ thumbnail: _thumb, ...meta }) => meta)
        return ok({ items })
      },
    },
    folderListTool(folderTools),
    ...folderCrudTools(folderTools),
    {
      name: 'diagram_move',
      title: 'Move diagram to a folder',
      description:
        'File a diagram into a hub folder by name (reused case-insensitively, created if missing); folder null takes it out of any folder. Does not count as an edit (no version, updatedAt unchanged).',
      inputSchema: diagramMoveSchema,
      handler: (args) => {
        const { diagramId, folder } = diagramMoveSchema.parse(args)
        // Antes do ensureFolder: id errado não pode deixar pasta vazia criada.
        if (!diagramStore.get(diagramId)) throw new Error(`diagram not found: ${diagramId}`)
        const folderId = folder === null ? null : diagramStore.ensureFolder(folder).id
        const diagram = diagramStore.move(diagramId, folderId)
        notify.broadcast('diagram:updated', diagram)
        foldersUpdated(folderId)
        return ok({ diagram: diagramToMeta(diagram) })
      },
    },
    {
      name: 'diagram_patch',
      title: 'Patch diagram (preferred edit)',
      description:
        'PREFERRED way to edit a diagram: applies incremental ops (add | update | delete, addressing elements by skeleton id) on top of the CURRENT scene. With layout "auto" (default) ELK re-lays out the graph, but only nodes the layout placed move: nodes the human dragged, or that a patch gave x/y, are PINNED and stay put (their arrows are rerouted). An update with x/y pins that node. An update with fields/attributes/methods/name rebuilds an entity/class block in place; relation swaps an arrow\'s heads; deleting a group/frame keeps its children. layout "keep" moves nothing. direction "LR" | "TB" overrides the scene\'s direction. Records a version snapshot (summary is the changelog line). Use diagram_update only for an intentional full redraw.',
      inputSchema: diagramPatchSchema,
      handler: async (args) => {
        const { id, summary, ops, direction, layout } = diagramPatchSchema.parse(args)
        const existing = diagramStore.get(id)
        if (!existing) throw new Error(`diagram não encontrado: ${id}`)
        const elements = await applyPatch(existing.scene.elements, ops, { direction, layout })
        const diagram = diagramStore.updateScene({
          id,
          scene: { ...existing.scene, elements },
          snapshot: true,
          summary,
          author: 'claude',
        })
        notify.broadcast('diagram:updated', diagram)
        recordDiagramAuthorship(notify, ctx, diagram.id)
        return ok({
          diagram: diagramToMeta(diagram),
          skeleton: elementsToSkeleton(diagram.scene.elements),
        })
      },
    },
    {
      name: 'diagram_update',
      title: 'Replace diagram scene',
      description:
        'FULL replacement of the scene (exactly one of elements = skeleton | scene = raw Excalidraw). This DISCARDS any human layout/styling refinement of the current scene — prefer diagram_patch for edits; use this only when redrawing from scratch is intentional. direction and layout work as in diagram_create. Records a version snapshot (summary is the changelog line).',
      inputSchema: diagramUpdateSchema,
      handler: async (args) => {
        const input = diagramUpdateSchema.parse(args)
        const fromSkeleton = input.elements !== undefined
        const scene: DiagramScene = fromSkeleton
          ? {
              elements: await skeletonToElements(input.elements!, {
                direction: input.direction,
                layout: input.layout,
              }),
            }
          : (input.scene as DiagramScene)
        const diagram = diagramStore.updateScene({
          id: input.id,
          scene,
          snapshot: true,
          summary: input.summary,
          author: 'claude',
        })
        notify.broadcast('diagram:updated', diagram)
        recordDiagramAuthorship(notify, ctx, diagram.id)
        return ok({
          diagram: diagramToMeta(diagram),
          skeleton: elementsToSkeleton(diagram.scene.elements),
        })
      },
    },
    {
      name: 'diagram_archive',
      title: 'Archive diagram',
      description:
        'Archive a diagram (reversible; it leaves active listings). Also the mandatory first step before diagram_delete.',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        const diagram = diagramStore.archive(id)
        notify.broadcast('diagram:updated', diagram)
        return ok({ id, status: diagram.status })
      },
    },
    {
      name: 'diagram_unarchive',
      title: 'Unarchive diagram',
      description: 'Restore an archived diagram to active.',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        const diagram = diagramStore.unarchive(id)
        notify.broadcast('diagram:updated', diagram)
        return ok({ id, status: diagram.status })
      },
    },
    {
      name: 'diagram_delete',
      title: 'Delete diagram (two-step)',
      description:
        'PERMANENTLY delete a diagram, its version history and links. Two-step guard: only an ARCHIVED diagram can be deleted, and confirm must be true. If the diagram is still active the call fails — archive first (diagram_archive), then delete.',
      inputSchema: diagramDeleteSchema,
      handler: (args) => {
        const { id } = diagramDeleteSchema.parse(args)
        try {
          // Sem force: o store recusa delete de diagrama não-arquivado.
          diagramStore.remove(id)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (msg.includes('not archived')) {
            throw new Error(
              `diagram ${id} is still active — deletion is two-step: archive first (diagram_archive), then delete.`,
            )
          }
          throw err
        }
        notify.broadcast('diagram:deleted', { id })
        return ok({ id, deleted: true })
      },
    },
    {
      name: 'diagram_link',
      title: 'Link diagram to a parent',
      description:
        'Attach a diagram to a parent entity (project | repo | feature | task | objective | key_result | session | handoff) so it shows up in that context. Idempotent. Returns the full link set.',
      inputSchema: diagramLinkSchema,
      handler: (args) => {
        const { id, parentType, parentId } = diagramLinkSchema.parse(args)
        const links = diagramStore.link({
          diagramId: id,
          parentType,
          parentId,
        })
        notify.broadcast('diagramLinks:updated', { diagramId: id, links })
        return ok({ links })
      },
    },
    {
      name: 'diagram_unlink',
      title: 'Unlink diagram from a parent',
      description:
        'Remove one parent link from a diagram (the diagram itself is untouched). Returns the remaining link set.',
      inputSchema: diagramLinkSchema,
      handler: (args) => {
        const { id, parentType, parentId } = diagramLinkSchema.parse(args)
        const links = diagramStore.unlink({
          diagramId: id,
          parentType,
          parentId,
        })
        notify.broadcast('diagramLinks:updated', { diagramId: id, links })
        return ok({ links })
      },
    },
  ]
}

// ---- diagram library (.excalidrawlib) ----
//
// Biblioteca de shapes GLOBAL (compartilhada por todos os diagramas). Install
// aceita URL (fetch no main, mesmo caminho do IPC) ou o JSON já parseado;
// merge por id — reinstalar atualiza, nunca duplica. Retornos sem `elements`:
// payload de shape não serve pro agente.

const diagramLibraryInstallSchema = z
  .object({
    catalogId: z.string().min(1).optional(),
    url: z.url().optional(),
    library_json: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (v) =>
      [v.catalogId, v.url, v.library_json].filter((x) => x !== undefined).length === 1,
    { message: 'provide exactly one of catalogId, url or library_json' },
  )

const diagramLibraryListSchema = z.object({
  includeCatalog: z.boolean().optional(),
})

function libraryItemMeta(item: DiagramLibraryItem): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    status: item.status,
    elementCount: item.elements.length,
  }
}

function diagramLibraryTools(notify: McpNotify): ToolDef[] {
  return [
    {
      name: 'diagram_library_list',
      title: 'List shape library items',
      description:
        'List the items installed in the global Excalidraw shape library (shared by every diagram canvas). Returns id, name, status and elementCount per item — element payloads stay out. includeCatalog: true also returns the curated catalog (id, name, category, description, installed) — install an entry with diagram_library_install { catalogId }.',
      inputSchema: diagramLibraryListSchema,
      handler: (args) => {
        const { includeCatalog } = diagramLibraryListSchema.parse(args ?? {})
        const items = diagramLibraryStore.getItems()
        if (!includeCatalog) return ok({ items: items.map(libraryItemMeta) })
        const installed = new Set(installedCatalogIds(items))
        return ok({
          items: items.map(libraryItemMeta),
          catalog: DIAGRAM_LIBRARY_CATALOG.map((e) => ({
            id: e.id,
            name: e.name,
            category: e.category,
            description: e.description,
            installed: installed.has(e.id),
          })),
        })
      },
    },
    {
      name: 'diagram_library_install',
      title: 'Install shape library',
      description:
        'Install an Excalidraw shape library (.excalidrawlib) into the global library. Exactly one of: catalogId = id from the curated catalog (diagram_library_list { includeCatalog: true }; e.g. aws-architecture, gcp-icons, uml-er, c4-architecture) — preferred; url = direct link to a .excalidrawlib file (the public catalog at https://libraries.excalidraw.com hosts many — pass the library file URL); or library_json = the .excalidrawlib content as a JSON object. Re-installing a catalog entry replaces its previous items; other sources merge by item id (legacy v1 files have no ids and duplicate on re-install). Returns how many items the file brought (added) plus the full library.',
      inputSchema: diagramLibraryInstallSchema,
      handler: async (args) => {
        const input = diagramLibraryInstallSchema.parse(args)
        const result =
          input.catalogId !== undefined
            ? await installCatalogLibrary(input.catalogId)
            : input.url !== undefined
              ? await installLibraryFromUrl(input.url)
              : installLibraryJson(input.library_json)
        notify.broadcast('diagramLibrary:updated', { items: result.items })
        return ok({
          added: result.added,
          items: result.items.map(libraryItemMeta),
        })
      },
    },
    {
      name: 'diagram_library_remove',
      title: 'Remove shape library item',
      description:
        'Remove one item from the global shape library by id (see diagram_library_list). Returns the remaining item metas.',
      inputSchema: idSchema,
      handler: (args) => {
        const { id } = idSchema.parse(args)
        const items = diagramLibraryStore.removeItem(id)
        notify.broadcast('diagramLibrary:updated', { items })
        return ok({ id, removed: true, items: items.map(libraryItemMeta) })
      },
    },
  ]
}

export function buildTools(
  notify: McpNotify,
  ctx: McpRequestContext = ANONYMOUS_CONTEXT,
): ToolDef[] {
  return [
    ...overviewTools(),
    ...objectiveTools(notify),
    ...taskTools(notify),
    ...featureTools(notify),
    ...loopTools(notify),
    ...handoffTools(notify, ctx),
    ...repoPullTools(),
    ...diagramTools(notify, ctx),
    ...diagramLibraryTools(notify),
    ...designTools(notify, ctx),
    ...canvasTools(notify, ctx),
    ...serviceTools(ctx),
  ]
}

// readOnlyHint: em --permission-mode plan o claude (2.1.316) pede permissão para MCP
// tool sem a anotação, e o allow do --settings não vale ali (sonda com `claude -p
// --permission-mode plan`: allow → negado; readOnlyHint → passa). Sem ela a filha em
// plan trava num menu ao ler o próprio estado (handoff_result, handoff_list…).
//
// Reporte da filha ao handoff: só escrevem no registro do próprio handoff.
// handoff_wait entra porque a filha em needs_input só recebe a resposta por ele
// (o Pitwall não digita nela).
const CHILD_REPORT_TOOLS = ['handoff_report', 'handoff_progress', 'handoff_ask', 'handoff_wait']

// Tools que só leem. handoff_result marca o done como consumido (recibo de leitura
// no próprio handoff): bookkeeping, não escrita do agente. Ficam de fora
// design_screenshot (persiste a altura medida) e os exports (escrevem em disco).
// Todo *_list/*_get entra pelo sufixo; o teste guarda.
const READ_ONLY_TOOLS = [
  'handoff_result',
  'service_list',
  'design_guide',
  'design_tree_summary',
  'design_computed_styles',
  'feature_pulse_history',
]

function isReadOnlyTool(name: string): boolean {
  return (
    CHILD_REPORT_TOOLS.includes(name) || READ_ONLY_TOOLS.includes(name) || /_(list|get)$/.test(name)
  )
}

export function registerTools(
  server: McpServer,
  notify: McpNotify,
  ctx: McpRequestContext = ANONYMOUS_CONTEXT,
): void {
  for (const tool of buildTools(notify, ctx)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(isReadOnlyTool(tool.name) ? { annotations: { readOnlyHint: true } } : {}),
      },
      (args: unknown) => tool.handler(args),
    )
  }
}
