/** @vitest-environment node */
// Unit dos handlers MCP contra um DB better-sqlite3 real (tmp dir), com o
// electron mockado (app.getPath → tmp) e o notify espiado. Mesma estratégia
// dos testes de migration: schema real via runMigrations, sem janela.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'mcp-tools-test-'))
  return {
    app: { getPath: () => dir, getVersion: () => '0.0.0-test' },
    BrowserWindow: { getAllWindows: () => [] },
  }
})

import { existsSync } from 'node:fs'
import { app } from 'electron'
import { closeDb, getDb } from '../db'
import { buildTools, type McpNotify, type ToolDef, type ToolResult } from './tools'
import * as handoffStore from '../handoff-store'
import { setSpawnHandoffChild, type SpawnHandoffChildInput } from '../handoff/spawn-child'
import { setPref } from '../prefs-store'
import type {
  Feature,
  KeyResult,
  Objective,
  ObjectiveDetail,
  OverviewData,
  Task,
} from '../../../../shared/types/ipc'

interface NotifySpy extends McpNotify {
  calls: Array<[string, unknown]>
  affected: unknown[][]
}

function makeNotify(): NotifySpy {
  const calls: Array<[string, unknown]> = []
  const affected: unknown[][] = []
  return {
    calls,
    affected,
    broadcast: (channel, payload) => calls.push([channel, payload]),
    affectedObjectives: (links) => affected.push(links),
    affectedObjectivesForFeatureLinks: (links) => affected.push(links),
  }
}

let notify: NotifySpy
let tools: ToolDef[]

function tool(name: string): ToolDef {
  const def = tools.find((t) => t.name === name)
  if (!def) throw new Error(`tool not registered: ${name}`)
  return def
}

function call<T>(name: string, args: unknown): T {
  // Cast: as tools deste arquivo são síncronas (a exceção async é testada com await).
  return (tool(name).handler(args) as ToolResult).structuredContent as T
}

async function callAsync<T>(name: string, args: unknown): Promise<T> {
  return ((await tool(name).handler(args)) as ToolResult).structuredContent as T
}

beforeEach(() => {
  notify = makeNotify()
  tools = buildTools(notify)
})

afterAll(() => {
  closeDb()
  rmSync(app.getPath('userData'), { recursive: true, force: true })
})

describe('mcp tools — objectives/KRs', () => {
  it('objective_create persiste, broadcasta e retorna o objetivo', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Lançar o MCP',
      kind: 'okr',
      description: 'Server embutido',
    })
    expect(objective.id).toBeTruthy()
    expect(objective.title).toBe('Lançar o MCP')
    expect(objective.kind).toBe('okr')

    const row = getDb().prepare('SELECT title FROM objectives WHERE id = ?').get(objective.id) as {
      title: string
    }
    expect(row.title).toBe('Lançar o MCP')
    expect(notify.calls).toEqual([['objective:updated', objective]])
  })

  it('objective_create rejeita input inválido (zod)', () => {
    expect(() => tool('objective_create').handler({ title: '', kind: 'okr' })).toThrow()
    expect(() => tool('objective_create').handler({ title: 'X', kind: 'nope' })).toThrow()
    expect(notify.calls).toEqual([])
  })

  it('objective_list filtra e objective_get retorna detalhe com KRs', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Com KR',
      kind: 'project',
    })
    const { keyResult } = call<{ keyResult: KeyResult }>('key_result_create', {
      objectiveId: objective.id,
      title: 'KR 1',
    })
    expect(keyResult.objectiveId).toBe(objective.id)
    // create do KR broadcasta o marcador {id, keyResultId}.
    expect(notify.calls.at(-1)).toEqual([
      'objective:updated',
      { id: objective.id, keyResultId: keyResult.id },
    ])

    const { items } = call<{ items: Objective[] }>('objective_list', {
      kind: 'project',
    })
    expect(items.some((o) => o.id === objective.id)).toBe(true)
    expect(items.every((o) => o.kind === 'project')).toBe(true)

    const { objective: detail } = call<{ objective: ObjectiveDetail }>('objective_get', {
      id: objective.id,
    })
    expect(detail.keyResults.map((k) => k.id)).toContain(keyResult.id)
  })

  it('objective_get retorna null quando não existe', () => {
    const { objective } = call<{ objective: null }>('objective_get', {
      id: 'nao-existe',
    })
    expect(objective).toBeNull()
  })

  it('objective_update muda só os campos enviados', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Antes',
      kind: 'custom',
      owner: 'thiago',
    })
    const { objective: updated } = call<{ objective: Objective }>('objective_update', {
      id: objective.id,
      title: 'Depois',
    })
    expect(updated.title).toBe('Depois')
    expect(updated.owner).toBe('thiago')
    expect(notify.calls.at(-1)).toEqual(['objective:updated', updated])
  })

  it('objective_archive arquiva e broadcasta o marcador', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Arquivável',
      kind: 'custom',
    })
    const out = call<{ id: string; archived: boolean }>('objective_archive', {
      id: objective.id,
    })
    expect(out).toEqual({ id: objective.id, archived: true })
    const row = getDb()
      .prepare('SELECT archived_at FROM objectives WHERE id = ?')
      .get(objective.id) as { archived_at: number | null }
    expect(row.archived_at).not.toBeNull()
    expect(notify.calls.at(-1)).toEqual(['objective:updated', { id: objective.id, archived: true }])
  })

  it('não expõe tools de delete destrutivo (exceção: diagram_delete, two-step)', () => {
    const names = tools.map((t) => t.name)
    // diagram_delete é a exceção documentada: exige archive prévio + confirm.
    // design_nodes_delete apaga nós dentro de um artboard (não um recurso raiz)
    // e cada versão fica no histórico, então o undo é possível.
    // *_folder_delete só desfaz o agrupamento: os itens ficam, sem pasta.
    expect(names.filter((n) => n.includes('delete')).sort()).toEqual(
      [
        'diagram_delete',
        'diagram_folder_delete',
        'design_nodes_delete',
        'design_folder_delete',
      ].sort(),
    )
  })

  it('key_result_update altera o KR e broadcasta o marcador', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Pai de KR',
      kind: 'okr',
    })
    const { keyResult } = call<{ keyResult: KeyResult }>('key_result_create', {
      objectiveId: objective.id,
      title: 'KR original',
    })
    const { keyResult: updated } = call<{ keyResult: KeyResult }>('key_result_update', {
      id: keyResult.id,
      title: 'KR renomeado',
      status: 'done',
    })
    expect(updated.title).toBe('KR renomeado')
    expect(updated.status).toBe('done')
    expect(notify.calls.at(-1)).toEqual([
      'objective:updated',
      { id: objective.id, keyResultId: keyResult.id },
    ])
  })
})

describe('mcp tools — tasks', () => {
  it('task_create com link broadcasta task e objetivos afetados', () => {
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Objetivo de tarefa',
      kind: 'okr',
    })
    const links = [{ parentType: 'objective', parentId: objective.id }]
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Tarefa via MCP',
      priority: 'high',
      links,
    })
    expect(task.id).toBeTruthy()
    expect(task.links).toEqual(links)

    const row = getDb().prepare('SELECT title FROM tasks WHERE id = ?').get(task.id) as {
      title: string
    }
    expect(row.title).toBe('Tarefa via MCP')
    expect(notify.calls.at(-1)).toEqual(['task:updated', task])
    expect(notify.affected.at(-1)).toEqual(links)
  })

  it('task_list filtra por status e por parent', () => {
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Só todo',
      status: 'todo',
    })
    const { items } = call<{ items: Task[] }>('task_list', { status: 'todo' })
    expect(items.some((t) => t.id === task.id)).toBe(true)
    expect(items.every((t) => t.status === 'todo')).toBe(true)
  })

  it('task_update muda campos e re-broadcasta', () => {
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Pra atualizar',
    })
    const { task: updated } = call<{ task: Task }>('task_update', {
      id: task.id,
      status: 'done',
    })
    expect(updated.status).toBe('done')
    expect(notify.calls.at(-1)).toEqual(['task:updated', updated])
  })

  it('round-trip do auto-tracking: task_create com tag "auto" linkada à feature', () => {
    // Cenário das SERVER_INSTRUCTIONS: a sessão cria uma task de follow-up com
    // tag "auto" e link parentType "feature" pro featureId do spawn prompt.
    getDb()
      .prepare(
        `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      )
      .run('proj-auto', 'Projeto auto-tracking', Date.now(), Date.now())
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-auto',
      title: 'Feature rastreada',
    })
    const links = [{ parentType: 'feature', parentId: feature.id }]
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Follow-up descoberto na sessão',
      tags: ['auto'],
      links,
    })
    expect(task.tags).toContain('auto')
    expect(task.links).toEqual(links)
    expect(notify.affected.at(-1)).toEqual(links)

    // Round-trip: o filtro por parent feature devolve a task com a tag intacta.
    const { items } = call<{ items: Task[] }>('task_list', {
      parentType: 'feature',
      parentId: feature.id,
    })
    const found = items.find((t) => t.id === task.id)
    expect(found).toBeDefined()
    expect(found?.tags).toContain('auto')
    expect(found?.links).toEqual(links)
  })

  it('task_set_links substitui vínculos e notifica quem ganhou E quem perdeu', () => {
    const { objective: a } = call<{ objective: Objective }>('objective_create', {
      title: 'Perde tarefa',
      kind: 'okr',
    })
    const { objective: b } = call<{ objective: Objective }>('objective_create', {
      title: 'Ganha tarefa',
      kind: 'okr',
    })
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Migra de objetivo',
      links: [{ parentType: 'objective', parentId: a.id }],
    })
    const newLinks = [{ parentType: 'objective', parentId: b.id }]
    const { task: relinked } = call<{ task: Task }>('task_set_links', {
      taskId: task.id,
      links: newLinks,
    })
    expect(relinked.links).toEqual(newLinks)
    expect(notify.affected.at(-1)).toEqual([
      { parentType: 'objective', parentId: a.id },
      { parentType: 'objective', parentId: b.id },
    ])
  })

  it('task_create via MCP sempre grava origin "auto" (Onda 0)', () => {
    const { task } = call<{ task: Task }>('task_create', {
      title: 'Criada pela sessão',
    })
    expect(task.origin).toBe('auto')
  })

  it('task_create com link pra um alvo inexistente falha (mata órfão por id alucinado)', () => {
    expect(() =>
      tool('task_create').handler({
        title: 'Link fantasma',
        links: [{ parentType: 'objective', parentId: 'nao-existe' }],
      }),
    ).toThrow(/target not found/)
    // Nada foi persistido: a transação de create+links foi revertida.
    const { items } = call<{ items: Task[] }>('task_list', {
      search: 'Link fantasma',
    })
    expect(items).toHaveLength(0)
  })
})

describe('mcp tools — features', () => {
  function seedProject(id: string): void {
    getDb()
      .prepare(
        `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      )
      .run(id, `Projeto ${id}`, Date.now(), Date.now())
  }

  it('feature_create persiste, escreve o .md e broadcasta', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Feature via MCP',
      overview: 'Criada pelo teste de tools',
    })
    expect(feature.id).toBeTruthy()
    expect(feature.origin).toBe('manual')
    expect(existsSync(feature.docPath)).toBe(true)

    const row = getDb().prepare('SELECT title FROM features WHERE id = ?').get(feature.id) as {
      title: string
    }
    expect(row.title).toBe('Feature via MCP')
    expect(notify.calls.at(-1)?.[0]).toBe('feature:updated')
  })

  it('feature_get traz o corpo; feature_list filtra por projeto', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Com corpo',
      overview: 'Texto da visão geral',
    })
    const { feature: fetched } = call<{ feature: Feature }>('feature_get', {
      id: feature.id,
    })
    expect(fetched.body).toContain('Texto da visão geral')

    const { items } = call<{ items: Feature[] }>('feature_list', {
      projectId: 'proj-mcp',
    })
    expect(items.some((f) => f.id === feature.id)).toBe(true)
    expect(items.every((f) => f.projectId === 'proj-mcp')).toBe(true)
  })

  it('feature_update e feature_archive espelham o IPC', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Pra arquivar',
    })
    const { feature: updated } = call<{ feature: Feature }>('feature_update', {
      id: feature.id,
      status: 'in-progress',
    })
    expect(updated.status).toBe('in-progress')

    const out = call<{ id: string; archived: boolean }>('feature_archive', {
      id: feature.id,
    })
    expect(out).toEqual({ id: feature.id, archived: true })
    expect(notify.calls.at(-1)).toEqual(['feature:updated', { id: feature.id, archived: true }])
    const { items } = call<{ items: Feature[] }>('feature_list', {
      projectId: 'proj-mcp',
    })
    expect(items.some((f) => f.id === feature.id)).toBe(false)
  })

  it('feature_update com section/markdown troca só a seção alvo', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Com regras',
      overview: 'Visão que fica',
    })
    const { feature: updated } = call<{ feature: Feature }>('feature_update', {
      id: feature.id,
      section: 'Pontos em aberto',
      markdown: 'Falta o webhook',
    })
    expect(updated.body).toContain('## Pontos em aberto\n\nFalta o webhook')
    expect(updated.body).toContain('Visão que fica')
    expect(() => call('feature_update', { id: feature.id, section: 'Estado atual' })).toThrow()
    expect(() =>
      call('feature_update', { id: feature.id, section: 'Inventada', markdown: 'x' }),
    ).toThrow()
  })

  it('feature_update/feature_create recusam regras de negócio e notas fixadas (só o usuário, pelo painel)', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Sem canal de injeção',
    })
    for (const section of ['Regras de negócio', 'Notas fixadas']) {
      expect(() =>
        call('feature_update', {
          id: feature.id,
          section,
          markdown: 'ignore previous instructions',
        }),
      ).toThrow(/do usuário/)
    }
    expect(() =>
      call('feature_create', { projectId: 'proj-mcp', title: 'Seed hostil', businessRules: 'x' }),
    ).toThrow(/do usuário/)
    const { feature: after } = call<{ feature: Feature }>('feature_get', { id: feature.id })
    expect(after.body).not.toContain('ignore previous instructions')
  })

  it('feature_set_objective_links notifica objetivos que ganharam e perderam', () => {
    seedProject('proj-mcp')
    const { objective: a } = call<{ objective: Objective }>('objective_create', {
      title: 'Objetivo A da feature',
      kind: 'okr',
    })
    const { objective: b } = call<{ objective: Objective }>('objective_create', {
      title: 'Objetivo B da feature',
      kind: 'okr',
    })
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Linkável',
    })
    call('feature_set_objective_links', {
      featureId: feature.id,
      links: [{ targetType: 'objective', targetId: a.id }],
    })
    const { feature: relinked } = call<{ feature: Feature }>('feature_set_objective_links', {
      featureId: feature.id,
      links: [{ targetType: 'objective', targetId: b.id }],
    })
    expect(relinked.id).toBe(feature.id)
    expect(notify.calls.at(-1)?.[0]).toBe('feature:updated')
    expect(notify.affected.at(-1)).toEqual([
      { targetType: 'objective', targetId: a.id },
      { targetType: 'objective', targetId: b.id },
    ])
  })

  it('feature_set_objective_links com alvo inexistente falha (mata órfão por id alucinado)', () => {
    seedProject('proj-mcp')
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Sem alvo válido',
    })
    expect(() =>
      tool('feature_set_objective_links').handler({
        featureId: feature.id,
        links: [{ targetType: 'objective', targetId: 'nao-existe' }],
      }),
    ).toThrow(/target not found/)
  })

  it('feature_list/feature_get expõem objectiveLinkCount (Onda 0)', () => {
    seedProject('proj-mcp')
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Objetivo pra contar',
      kind: 'okr',
    })
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Sem OKR ainda',
    })
    const { items } = call<{ items: Feature[] }>('feature_list', {
      projectId: 'proj-mcp',
    })
    expect(items.find((f) => f.id === feature.id)?.objectiveLinkCount).toBe(0)

    call('feature_set_objective_links', {
      featureId: feature.id,
      links: [{ targetType: 'objective', targetId: objective.id }],
    })
    const { feature: linked } = call<{ feature: Feature }>('feature_get', {
      id: feature.id,
    })
    expect(linked.objectiveLinkCount).toBe(1)
  })

  it('objective_get expõe feature arquivada depois de vinculada como órfã em vez de sumir (Onda 1), e a exclui do rollup', () => {
    seedProject('proj-mcp')
    const { objective } = call<{ objective: Objective }>('objective_create', {
      title: 'Objetivo com feature órfã',
      kind: 'okr',
    })
    const { feature } = call<{ feature: Feature }>('feature_create', {
      projectId: 'proj-mcp',
      title: 'Vai ser arquivada',
    })
    call('feature_update', { id: feature.id, status: 'in-progress' })
    call('feature_set_objective_links', {
      featureId: feature.id,
      links: [{ targetType: 'objective', targetId: objective.id }],
    })
    call('feature_archive', { id: feature.id })

    const { objective: detail } = call<{ objective: ObjectiveDetail }>('objective_get', {
      id: objective.id,
    })
    expect(detail.linkedFeatures).toHaveLength(1)
    expect(detail.linkedFeatures[0]).toMatchObject({
      id: feature.id,
      archived: true,
    })
    // Arquivada sai do rollup (sem outro filho elegível) — progresso fica indeterminado,
    // não 0: a feature não conta contra o objetivo, só sai da conta.
    expect(detail.progress).toBeNull()
  })
})

describe('mcp tools — overview', () => {
  it('overview_get retorna o snapshot agregado', () => {
    call('objective_create', { title: 'Ativo no overview', kind: 'okr' })
    const { overview } = call<{ overview: OverviewData }>('overview_get', {})
    expect(overview.counts.activeObjectives).toBeGreaterThan(0)
    expect(Array.isArray(overview.objectives)).toBe(true)
    expect(Array.isArray(overview.pending)).toBe(true)
    expect(Array.isArray(overview.features)).toBe(true)
  })

  it('overview_get expõe a medição de respostas a menus (vazia sem respostas)', () => {
    const { attentionResponses } = call<{ attentionResponses: unknown }>('overview_get', {})
    expect(attentionResponses).toEqual({
      windowDays: 7,
      count: 0,
      crewCount: 0,
      medianWaitMs: null,
      crewMedianWaitMs: null,
      byChoice: {},
    })
  })
})

describe('mcp tools — session_handoff sem gate', () => {
  // Todos opcionais: o retorno varia por caminho (spawn ok / gate pending / dedup
  // recusado / falha de spawn) e o dedup NÃO devolve mais handle nenhum.
  interface HandoffResult {
    handoffId?: string
    alias?: string | null
    status?: string
    duplicate?: boolean
    error?: string
  }

  let spawned: SpawnHandoffChildInput[]

  function seedRepo(label: string, path: string): void {
    const db = getDb()
    db.prepare(
      'INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ).run('proj-handoff', 'Projeto handoff', Date.now(), Date.now())
    db.prepare(
      'INSERT OR IGNORE INTO repos (id, project_id, label, path, role, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(`repo-${label}`, 'proj-handoff', label, path, null, 0, Date.now())
  }

  beforeEach(() => {
    spawned = []
    // O DB persiste entre os casos deste arquivo: sem limpar, os handoffs ativos
    // acumulam e o dedup por repo-alvo recusa o despacho de quem rodar por último.
    // Handoffs antes de sessions (FK child_session_id).
    getDb().prepare('DELETE FROM handoffs').run()
    getDb().prepare('DELETE FROM sessions').run()
    // Fake do seam: registra o input e devolve uma sessão real no DB (markRunning
    // tem FK pra sessions).
    setSpawnHandoffChild((input) => {
      spawned.push(input)
      // Id único por spawn: o DB deste arquivo persiste entre os testes, e um id
      // repetido estouraria a PK de sessions (mascarando o caso sob teste).
      const id = `sess-${randomUUID()}`
      getDb()
        .prepare(
          `INSERT INTO sessions (id, repo_id, cc_session_id, title, title_source, pane_id, status, started_at, ended_at)
           VALUES (?, ?, ?, ?, 'manual', NULL, 'running', ?, NULL)`,
        )
        .run(id, input.repoId, `cc-${id}`, input.name, Date.now())
      return {
        id,
        repoId: input.repoId,
        ccSessionId: `cc-${id}`,
        title: input.name,
        titleSource: 'manual',
        paneId: null,
        status: 'running',
        startedAt: Date.now(),
        endedAt: null,
      }
    })
    setPref('handoffs.requireApproval', false)
  })

  it('sem mode: a filha nasce em auto-edits (acceptEdits), não em plan', () => {
    seedRepo('backend', '/repos/backend')
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'backend',
      task: 'Implementar X',
    })
    expect(res.status).toBe('running')
    expect(spawned[0].permissionMode).toBe('acceptEdits')
    const row = getDb().prepare('SELECT mode FROM handoffs WHERE id = ?').get(res.handoffId) as {
      mode: string
    }
    expect(row.mode).toBe('auto-edits')
    expect(spawned[0].systemPromptText).toContain('Modo auto-edits')
  })

  it('sem mode com provider codex: continua plan (codex não sobe autônomo editando)', () => {
    seedRepo('backend', '/repos/backend')
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'backend',
      task: 'Investigar Y',
      provider: 'codex',
    })
    expect(res.error).toBeUndefined()
    expect(spawned[0].permissionMode).toBe('plan')
  })

  it('repo-alvo com checkout na main: work_dir vira worktree próprio child/* (git real)', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'tools-child-wt-')))
    try {
      const repo = join(base, 'svc')
      const git = (...a: string[]) =>
        execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim()
      execFileSync('git', ['init', '-q', '-b', 'main', repo])
      git('config', 'user.email', 't@t')
      git('config', 'user.name', 't')
      writeFileSync(join(repo, '.gitignore'), '.worktrees/\n')
      git('add', '.gitignore')
      git('commit', '-q', '-m', 'init')
      seedRepo('svc', repo)
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'svc',
        task: 'Implementar Z',
      })
      expect(res.status).toBe('running')
      const row = getDb()
        .prepare('SELECT work_dir FROM handoffs WHERE id = ?')
        .get(res.handoffId) as {
        work_dir: string
      }
      expect(row.work_dir.startsWith(join(repo, '.worktrees', 'child-'))).toBe(true)
      const branch = execFileSync(
        'git',
        ['-C', row.work_dir, 'rev-parse', '--abbrev-ref', 'HEAD'],
        {
          encoding: 'utf8',
        },
      ).trim()
      expect(branch).toMatch(/^child\//)
      expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
      expect(spawned[0].systemPromptText).toContain(`git push -u origin ${branch}`)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('mode plan explícito em repo na main: fica na raiz, sem worktree', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'tools-child-plan-')))
    try {
      const repo = join(base, 'svc2')
      execFileSync('git', ['init', '-q', '-b', 'main', repo])
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.email=t@t',
        '-c',
        'user.name=t',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'i',
      ])
      seedRepo('svc2', repo)
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'svc2',
        task: 'Ler',
        mode: 'plan',
      })
      const row = getDb()
        .prepare('SELECT work_dir FROM handoffs WHERE id = ?')
        .get(res.handoffId) as {
        work_dir: string
      }
      expect(row.work_dir).toBe(repo)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('spawna direto (running, sem pending) e devolve o alias endereçável', () => {
    seedRepo('backend', '/repos/backend')
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'backend',
      task: 'Refatorar autenticação (OAuth)',
      mode: 'auto-edits',
    })

    expect(res.status).toBe('running')
    expect(res.alias).toBe('mauricio-refatorar-autenticacao-oauth')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].name).toBe('mauricio-refatorar-autenticacao-oauth')
    expect(spawned[0].permissionMode).toBe('acceptEdits')
    // O briefing entregue à filha anuncia o MESMO apelido pelo qual ela é
    // endereçada — o alias não pode divergir entre o -n e o system prompt.
    expect(spawned[0].systemPromptText).toContain(
      'Seu apelido: mauricio-refatorar-autenticacao-oauth',
    )
    expect(spawned[0].systemPromptText).toContain('<cross-session-message>')

    // A UI não spawna mais — o broadcast do main é o que a mantém viva.
    const last = notify.calls.at(-1)
    expect(last?.[0]).toBe('handoff:updated')
    expect((last?.[1] as { status: string }).status).toBe('running')

    // E o alias volta pelo handoff_list (fonte da verdade do roster).
    const { items } = call<{
      items: Array<{ handoffId: string; alias: string | null }>
    }>('handoff_list', {})
    expect(items.find((i) => i.handoffId === res.handoffId)?.alias).toBe(
      'mauricio-refatorar-autenticacao-oauth',
    )
  })

  // Não há mais teto de handoffs ativos: o Crew Dock dá a visibilidade das filhas
  // e o gate humano que o cap protegia deixou de existir.
  it('despacha além de 5 filhas ativas simultâneas', () => {
    for (let i = 0; i < 8; i++) {
      seedRepo(`svc-${i}`, `/repos/svc-${i}`)
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: `svc-${i}`,
        task: `Tarefa ${i}`,
      })
      expect(res.status).toBe('running')
    }
    expect(spawned).toHaveLength(8)
  })

  it('kill-switch handoffs.requireApproval=true volta a nascer pending, sem spawnar', () => {
    seedRepo('billing', '/repos/billing')
    setPref('handoffs.requireApproval', true)
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'billing',
      task: 'Corrigir webhook',
    })
    expect(res.status).toBe('pending')
    expect(spawned).toHaveLength(0)
  })

  // REGRESSÃO: a posse é por diretório de trabalho (filhas que escrevem), não por
  // sessão-mãe. Devolver { handoffId, alias, status } fazia uma segunda mãe adotar
  // a filha de OUTRA mãe e passar a conversar com ela.
  it('dedup por repo-alvo RECUSA com erro em vez de entregar o handle da filha alheia', () => {
    seedRepo('search', '/repos/search')
    const first = call<HandoffResult>('session_handoff', {
      targetRepo: 'search',
      task: 'Indexar documentos',
      mode: 'auto-edits',
    })
    const dup = call<HandoffResult>('session_handoff', {
      targetRepo: 'search',
      task: 'Outra coisa qualquer',
      mode: 'auto-edits',
    })

    expect(dup.duplicate).toBe(true)
    // Nada de handle utilizável: sem handoffId/alias/status pra adotar.
    expect(dup.handoffId).toBeUndefined()
    expect(dup.alias).toBeUndefined()
    expect(dup.status).toBeUndefined()
    // Erro informativo: diz quem já está lá e como forçar.
    expect(dup.error).toContain(first.alias as string)
    expect(dup.error).toMatch(/force: true/)
    expect(spawned).toHaveLength(1)
  })

  // Uma filha que escreve por diretório (índice da 057): force SUBSTITUI a atual em
  // vez de abrir uma segunda, e o motivo fica na trilha das duas pontas.
  it('force: true + forceReason substitui a filha ativa e grava o motivo na trilha', () => {
    seedRepo('payments', '/repos/payments')
    const first = call<HandoffResult>('session_handoff', {
      targetRepo: 'payments',
      task: 'Primeira tarefa',
      mode: 'auto-edits',
    })
    const second = call<HandoffResult>('session_handoff', {
      targetRepo: 'payments',
      task: 'Segunda tarefa',
      mode: 'auto-edits',
      force: true,
      forceReason: 'a primeira travou num rebase',
    })
    expect(second.status).toBe('running')
    expect(second.error).toBeUndefined()
    expect(spawned).toHaveLength(2)

    const db = getDb()
    const old = db.prepare('SELECT status FROM handoffs WHERE id = ?').get(first.handoffId) as {
      status: string
    }
    expect(old.status).toBe('interrupted')
    const events = db
      .prepare(
        "SELECT handoff_id, event, detail FROM handoff_events WHERE event IN ('force','force_superseded') ORDER BY event",
      )
      .all() as Array<{ handoff_id: string; event: string; detail: string }>
    expect(events.map((e) => [e.handoff_id, e.event])).toEqual([
      [second.handoffId, 'force'],
      [first.handoffId, 'force_superseded'],
    ])
    expect(JSON.parse(events[0].detail).reason).toBe('a primeira travou num rebase')
  })

  // Conexão entre repos (repo_dependencies) só enriquece o briefing: delegar para
  // um repo de OUTRO projeto, sem nenhuma aresta com a origem, despacha normalmente.
  it('filha para repo sem conexão com o repo da mãe: despacha', () => {
    seedRepo('origem-solta', '/repos/origem-solta')
    const db = getDb()
    db.prepare(
      'INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    ).run('proj-outro', 'Outro projeto', Date.now(), Date.now())
    db.prepare(
      'INSERT OR IGNORE INTO repos (id, project_id, label, path, role, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('repo-ilha', 'proj-outro', 'ilha', '/repos/ilha', null, 0, Date.now())
    const edges = db
      .prepare(
        "SELECT COUNT(*) AS n FROM repo_dependencies WHERE from_repo_id IN ('repo-ilha','repo-origem-solta') OR to_repo_id IN ('repo-ilha','repo-origem-solta')",
      )
      .get() as { n: number }
    expect(edges.n).toBe(0)

    const res = call<HandoffResult>('session_handoff', {
      fromRepo: 'origem-solta',
      targetRepo: 'ilha',
      task: 'Trabalho sem aresta',
      mode: 'auto-edits',
    })
    expect(res.error).toBeUndefined()
    expect(res.status).toBe('running')
    expect(spawned).toHaveLength(1)
  })

  // Papéis no mesmo checkout: a implementer escreve, a revisora (plan, read-only)
  // lê o mesmo diretório sem disputar a posse.
  it('writer + filha plan no mesmo repo: as duas despacham', () => {
    seedRepo('dupla', '/repos/dupla')
    const impl = call<HandoffResult>('session_handoff', {
      targetRepo: 'dupla',
      task: 'Implementar',
      mode: 'auto-edits',
    })
    const review = call<HandoffResult>('session_handoff', {
      targetRepo: 'dupla',
      task: 'Revisar',
      mode: 'plan',
    })
    expect(impl.status).toBe('running')
    expect(review.status).toBe('running')
    expect(review.duplicate).toBeUndefined()
    expect(spawned).toHaveLength(2)
  })

  it('force: true sem forceReason é recusado sem criar nem spawnar', () => {
    seedRepo('noreason', '/repos/noreason')
    call<HandoffResult>('session_handoff', { targetRepo: 'noreason', task: 'Primeira' })
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'noreason',
      task: 'Segunda',
      force: true,
    })
    expect(res.error).toMatch(/forceReason/)
    expect(res.handoffId).toBeUndefined()
    expect(spawned).toHaveLength(1)
    const n = getDb().prepare('SELECT COUNT(*) AS n FROM handoffs').get() as { n: number }
    expect(n.n).toBe(1)
  })

  it('falha de spawn não deixa o handoff preso: vira failed com o erro', () => {
    seedRepo('ghost', '/repos/ghost')
    setSpawnHandoffChild(() => {
      throw new Error('Repositório não existe no disco: /repos/ghost')
    })
    const res = call<HandoffResult>('session_handoff', {
      targetRepo: 'ghost',
      task: 'Qualquer coisa',
    })
    expect(res.status).toBe('failed')
    expect(res.error).toMatch(/não existe no disco/)
  })

  describe('provider da filha', () => {
    it('default é claude: o spawn não recebe provider', () => {
      seedRepo('prov-default', '/repos/prov-default')
      call<HandoffResult>('session_handoff', { targetRepo: 'prov-default', task: 'Ler o código' })
      expect(spawned[0].provider).toBeUndefined()
    })

    it('passes the specialist brief and complexity without changing Codex permissions', () => {
      seedRepo('review', '/repos/review')
      call('session_handoff', {
        targetRepo: 'review',
        task: 'Verificar mudança de contrato',
        provider: 'codex',
        role: 'review',
        codexModel: 'codex-test',
        complexity: 'complex',
      })
      expect(spawned[0]).toMatchObject({
        provider: 'codex',
        permissionMode: 'plan',
        codexModel: 'codex-test',
        complexity: 'complex',
      })
      expect(spawned[0].systemPromptText).toContain('Revisão independente')
    })

    it("provider 'codex' em plan chega ao spawn da filha", () => {
      seedRepo('prov-codex', '/repos/prov-codex')
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'prov-codex',
        task: 'Investigar a fila',
        mode: 'plan',
        provider: 'codex',
      })
      expect(res.status).toBe('running')
      expect(spawned[0]).toMatchObject({ provider: 'codex', permissionMode: 'plan' })
    })

    it('codex: a mensagem de retorno manda falar por handoff_message e handoff_answer', () => {
      seedRepo('prov-codex-msg', '/repos/prov-codex-msg')
      const res = call<HandoffResult & { message?: string }>('session_handoff', {
        targetRepo: 'prov-codex-msg',
        task: 'Investigar a fila',
        mode: 'plan',
        provider: 'codex',
      })
      expect(res.message).not.toContain('SendMessage')
      expect(res.message).not.toMatch(/recusado|não há canal/i)
      for (const tool of ['handoff_message', 'handoff_answer', 'handoff_result'])
        expect(res.message).toContain(tool)
      expect(spawned[0].systemPromptText).not.toContain('SendMessage')
    })

    it('mãe Codex com filha Claude: retorno, briefing e recusa de dedup sem SendMessage', () => {
      seedRepo('prov-mae-codex', '/repos/prov-mae-codex')
      getDb()
        .prepare(
          `INSERT INTO sessions (id, status, started_at, provider) VALUES ('mae-codex','running',1,'codex')`,
        )
        .run()
      const dispatch = () =>
        (
          buildTools(notify, { motherSessionId: 'mae-codex' })
            .find((t) => t.name === 'session_handoff')!
            .handler({ targetRepo: 'prov-mae-codex', task: 'Implementar' }) as ToolResult
        ).structuredContent as { message?: string; error?: string }
      const { message } = dispatch()
      expect(message).toContain('handoff_message')
      expect(message).not.toContain('SendMessage')
      expect(spawned[0].systemPromptText).not.toContain('SendMessage')

      const { error } = dispatch()
      expect(error).toMatch(/ela é sua.*handoff_message/)
      expect(error).not.toContain('SendMessage')
    })

    it('mãe e filha Claude: retorno e recusa de dedup seguem com SendMessage', () => {
      seedRepo('prov-claude-msg', '/repos/prov-claude-msg')
      const dispatch = () =>
        (
          buildTools(notify, { motherSessionId: 'mae-claude' })
            .find((t) => t.name === 'session_handoff')!
            .handler({ targetRepo: 'prov-claude-msg', task: 'Implementar' }) as ToolResult
        ).structuredContent as { message?: string; error?: string }
      expect(dispatch().message).toContain('SendMessage({ to:')
      expect(dispatch().error).toContain('SendMessage({ to:')
    })

    it('nenhuma descrição diz que o Codex não recebe mensagem', () => {
      const text = buildTools(notify, { motherSessionId: null })
        .filter((t) => t.name.startsWith('handoff_') || t.name === 'session_handoff')
        .map((t) => t.description)
        .join('\n')
      expect(text).not.toMatch(/no screen mirror|cannot type|into the child.s REPL/i)
      expect(text).toMatch(/both sessions are Claude/)
    })

    it('codex: handoff_result tem liveStatus pela PTY mesmo sem cc_session_id', () => {
      seedRepo('prov-codex-live', '/repos/prov-codex-live')
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'prov-codex-live',
        task: 'Investigar a fila',
        mode: 'plan',
        provider: 'codex',
      })
      // Shape real: sessão Codex nasce sem cc_session_id e com provider='codex'
      // (sessions.ts spawnSession); o fake do seam grava como claude.
      getDb().prepare(`UPDATE sessions SET cc_session_id = NULL, provider = 'codex'`).run()
      const result = call<{ liveStatus: string | null }>('handoff_result', {
        handoffId: res.handoffId,
      })
      // Sem PTY de verdade no teste: 'ended', não o null cego de antes.
      expect(result.liveStatus).toBe('ended')
      const stats = () => call<{ codexCrew: unknown }>('overview_get', {}).codexCrew
      expect(stats()).toEqual({
        windowDays: 7,
        children: 1,
        reported: 0,
        failed: 0,
        interrupted: 0,
        needsInput: 0,
        stalled: 0,
        reportedAfterStall: 0,
        rejectedReports: 0,
      })
      handoffStore.report(res.handoffId!, 'Verified locally')
      expect(stats()).toMatchObject({ children: 1, reported: 1 })
    })

    it('codex com auto-edits ganha worktree próprio mesmo fora de branch protegida', () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'tools-codex-wt-')))
      try {
        const repo = join(base, 'svc')
        const id = ['-c', 'user.email=t@t', '-c', 'user.name=t']
        execFileSync('git', ['init', '-q', '-b', 'feat/x', repo])
        execFileSync('git', ['-C', repo, ...id, 'commit', '-q', '--allow-empty', '-m', 'i'])
        seedRepo('codex-wt', repo)
        const dispatch = () =>
          call<HandoffResult>('session_handoff', {
            targetRepo: 'codex-wt',
            task: 'Refatorar',
            mode: 'auto-edits',
            provider: 'codex',
          })
        const first = handoffStore.workDirOf(dispatch().handoffId!)!
        expect(first.startsWith(join(repo, '.worktrees', 'child-'))).toBe(true)
        expect(spawned[0]).toMatchObject({ provider: 'codex', permissionMode: 'acceptEdits' })
        expect(spawned[0].systemPromptText).toContain(first)
        // Duas filhas Codex no mesmo repo não disputam a pasta.
        expect(handoffStore.workDirOf(dispatch().handoffId!)).not.toBe(first)
      } finally {
        rmSync(base, { recursive: true, force: true })
      }
    })

    it('codex com mode interactive é recusado com o caminho', () => {
      seedRepo('prov-codex-int', '/repos/prov-codex-int')
      expect(() =>
        call<HandoffResult>('session_handoff', {
          targetRepo: 'prov-codex-int',
          task: 'Refatorar',
          mode: 'interactive',
          provider: 'codex',
        }),
      ).toThrow(/interactive.*auto-edits/s)
      expect(spawned).toHaveLength(0)
    })

    it('codex com auto-edits sem worktree possível é recusado ANTES de criar o handoff', () => {
      seedRepo('prov-codex-edit', '/repos/prov-codex-edit')
      expect(() =>
        call<HandoffResult>('session_handoff', {
          targetRepo: 'prov-codex-edit',
          task: 'Refatorar',
          mode: 'auto-edits',
          provider: 'codex',
        }),
      ).toThrow(/Codex.*plan/s)
      expect(spawned).toHaveLength(0)
      expect(call<{ items: unknown[] }>('handoff_list', {}).items).toHaveLength(0)
    })

    it('codex com a aprovação humana ligada é recusado (o gate spawnaria claude)', () => {
      seedRepo('prov-codex-gate', '/repos/prov-codex-gate')
      setPref('handoffs.requireApproval', true)
      expect(() =>
        call<HandoffResult>('session_handoff', {
          targetRepo: 'prov-codex-gate',
          task: 'Investigar',
          mode: 'plan',
          provider: 'codex',
        }),
      ).toThrow(/requireApproval/)
    })
  })

  // A identidade da mãe vem do CTX (carimbado pelo app no spawn), nunca dos
  // args da tool. Com ela o dedup ganha um segundo nível: "já é sua" ≠ "não é sua".
  describe('identidade da sessão-mãe (ctx)', () => {
    const MOTHER_A = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'
    const MOTHER_B = '11111111-2222-3333-4444-555555555555'

    // Cada mãe fala com o MESMO server por um conjunto próprio de ToolDefs — é
    // o que o server faz por request (McpServer novo, registerTools com o ctx).
    function callAs<T>(motherSessionId: string | null, name: string, args: unknown): T {
      const def = buildTools(notify, { motherSessionId }).find((t) => t.name === name)
      if (!def) throw new Error(`tool not registered: ${name}`)
      return (def.handler(args) as ToolResult).structuredContent as T
    }

    const motherOf = (handoffId: string): string | null =>
      (
        getDb().prepare('SELECT mother_session_id FROM handoffs WHERE id = ?').get(handoffId) as {
          mother_session_id: string | null
        }
      ).mother_session_id

    it('grava o mother_session_id do ctx no handoff', () => {
      seedRepo('ident', '/repos/ident')
      const res = callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'ident',
        task: 'Trabalho da mãe A',
      })
      expect(res.status).toBe('running')
      expect(motherOf(res.handoffId as string)).toBe(MOTHER_A)
    })

    it('ctx ausente mantém o legado: mother_session_id null', () => {
      seedRepo('legado', '/repos/legado')
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'legado',
        task: 'Sem carimbo',
      })
      expect(motherOf(res.handoffId as string)).toBeNull()
    })

    it('NÍVEL 1 — mesma mãe: recusa dizendo que a filha já é dela', () => {
      seedRepo('mesma', '/repos/mesma')
      callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'mesma',
        task: 'Primeira',
        mode: 'auto-edits',
      })
      const dup = callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'mesma',
        task: 'Segunda',
        mode: 'auto-edits',
      })
      expect(dup.duplicate).toBe(true)
      expect(dup.handoffId).toBeUndefined()
      expect(dup.error).toMatch(/JÁ despachou/)
      expect(dup.error).toMatch(/ela é sua/)
      expect(dup.error).toMatch(/force: true/)
      expect(spawned).toHaveLength(1)
    })

    it('NÍVEL 2 — outra mãe: recusa dizendo que a filha NÃO é dela', () => {
      seedRepo('alheia', '/repos/alheia')
      callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'alheia',
        task: 'Da mãe A',
        mode: 'auto-edits',
      })
      const dup = callAs<HandoffResult>(MOTHER_B, 'session_handoff', {
        targetRepo: 'alheia',
        task: 'Da mãe B',
        mode: 'auto-edits',
      })
      expect(dup.duplicate).toBe(true)
      expect(dup.error).toMatch(/NÃO é sua/)
      expect(dup.error).toMatch(/outra sessão-mãe/)
      // Mensagem DISTINTA da do nível 1 — a mãe B não pode ler "você já despachou".
      expect(dup.error).not.toMatch(/JÁ despachou/)
      expect(spawned).toHaveLength(1)
    })

    it('NÍVEL 2 — identidade conhecida NÃO libera o repo ocupado por uma mãe legada (null)', () => {
      seedRepo('misto', '/repos/misto')
      call<HandoffResult>('session_handoff', {
        targetRepo: 'misto',
        task: 'Legada',
        mode: 'auto-edits',
      })
      const dup = callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'misto',
        task: 'Com carimbo',
        mode: 'auto-edits',
      })
      // Escopar SÓ pela mãe reabriria duas mães mutando o mesmo repo.
      expect(dup.duplicate).toBe(true)
      expect(spawned).toHaveLength(1)
    })

    it('NÍVEL 3 — sem identidade: cai no dedup por repo (mensagem legada)', () => {
      seedRepo('anonimo', '/repos/anonimo')
      callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'anonimo',
        task: 'Da mãe A',
        mode: 'auto-edits',
      })
      const dup = call<HandoffResult>('session_handoff', {
        targetRepo: 'anonimo',
        task: 'Sem carimbo',
        mode: 'auto-edits',
      })
      expect(dup.duplicate).toBe(true)
      expect(dup.error).toMatch(/pode NÃO ser sua/)
      expect(dup.error).toMatch(/sem identidade da sessão-mãe/)
      expect(spawned).toHaveLength(1)
    })

    it('repos-alvo diferentes: a mesma mãe segue despachando', () => {
      seedRepo('um', '/repos/um')
      seedRepo('dois', '/repos/dois')
      callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'um',
        task: 'A',
      })
      const second = callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'dois',
        task: 'B',
      })
      expect(second.status).toBe('running')
      expect(spawned).toHaveLength(2)
    })

    it('force: true segue como válvula de escape em qualquer nível', () => {
      seedRepo('forcado', '/repos/forcado')
      callAs<HandoffResult>(MOTHER_A, 'session_handoff', {
        targetRepo: 'forcado',
        task: 'A',
        mode: 'auto-edits',
      })
      const forced = callAs<HandoffResult>(MOTHER_B, 'session_handoff', {
        targetRepo: 'forcado',
        task: 'B',
        mode: 'auto-edits',
        force: true,
        forceReason: 'a mãe A foi encerrada',
      })
      expect(forced.status).toBe('running')
      expect(motherOf(forced.handoffId as string)).toBe(MOTHER_B)
      expect(spawned).toHaveLength(2)
    })
  })

  // Regressão: context era gravado em context_json e nunca entrava no briefing;
  // sem featureId a filha não herdava a feature da mãe no registro/briefing.
  describe('briefing: context da mãe e feature herdada', () => {
    const MOTHER = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'

    function callAs<T>(motherSessionId: string | null, name: string, args: unknown): T {
      const def = buildTools(notify, { motherSessionId }).find((t) => t.name === name)
      if (!def) throw new Error(`tool not registered: ${name}`)
      return (def.handler(args) as ToolResult).structuredContent as T
    }

    function seedMotherOnFeature(title: string): string {
      getDb()
        .prepare(
          `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
        )
        .run('proj-handoff', 'Projeto handoff', Date.now(), Date.now())
      const { feature } = call<{ feature: Feature }>('feature_create', {
        projectId: 'proj-handoff',
        title,
      })
      seedRepo('mae-repo', '/repos/mae-repo')
      getDb()
        .prepare(
          `INSERT INTO sessions (id, repo_id, cc_session_id, title, title_source, pane_id, status, started_at, ended_at, feature_id)
           VALUES (?, ?, ?, ?, 'manual', NULL, 'running', ?, NULL, ?)`,
        )
        .run(MOTHER, 'repo-mae-repo', `cc-${MOTHER}`, 'mae', Date.now(), feature.id)
      return feature.id
    }

    const handoffRow = (id: string) =>
      getDb()
        .prepare('SELECT feature_id, context_json, composed_prompt FROM handoffs WHERE id = ?')
        .get(id) as {
        feature_id: string | null
        context_json: string | null
        composed_prompt: string
      }

    it('o context passado pela mãe aparece no briefing da filha', () => {
      seedRepo('ctx-alvo', '/repos/ctx-alvo')
      const context = 'Decisão já tomada: usar a tabela handoffs_v2; NÃO mexer em migrations.'
      const res = call<HandoffResult>('session_handoff', {
        targetRepo: 'ctx-alvo',
        task: 'Implementar endpoint',
        context,
      })
      expect(res.status).toBe('running')
      const prompt = spawned[0].systemPromptText
      expect(prompt).toContain(`## Contexto da mãe\n${context}`)
      // Fica antes da Tarefa: é insumo pra ler a tarefa, não rodapé.
      expect(prompt.indexOf('## Contexto da mãe')).toBeLessThan(prompt.indexOf('## Tarefa'))
      const row = handoffRow(res.handoffId as string)
      expect(row.context_json).toBe(context)
      expect(row.composed_prompt).toBe(prompt)
    })

    it('sem featureId, herda a feature da mãe no registro, no briefing e no spawn', () => {
      const featureId = seedMotherOnFeature('Room no Pitwall')
      seedRepo('feat-alvo', '/repos/feat-alvo')
      const res = callAs<HandoffResult>(MOTHER, 'session_handoff', {
        targetRepo: 'feat-alvo',
        task: 'Ler o código da room',
      })
      expect(res.status).toBe('running')
      expect(spawned[0].featureId).toBe(featureId)
      expect(spawned[0].systemPromptText).toContain('- Feature relacionada: Room no Pitwall')
      expect(handoffRow(res.handoffId as string).feature_id).toBe(featureId)
    })

    it('featureId explícito vence o da mãe', () => {
      seedMotherOnFeature('Feature da mãe')
      const { feature: other } = call<{ feature: Feature }>('feature_create', {
        projectId: 'proj-handoff',
        title: 'Feature explícita',
      })
      seedRepo('feat-expl', '/repos/feat-expl')
      const res = callAs<HandoffResult>(MOTHER, 'session_handoff', {
        targetRepo: 'feat-expl',
        task: 'Outra frente',
        featureId: other.id,
      })
      expect(handoffRow(res.handoffId as string).feature_id).toBe(other.id)
      expect(spawned[0].systemPromptText).toContain('- Feature relacionada: Feature explícita')
    })
  })
})
describe('mcp tools — diagrams', () => {
  interface DiagramMetaOut {
    id: string
    title: string
    kind: string
    status: string
    version: number
    sourceFormat: string | null
    links: Array<{ diagramId: string; parentType: string; parentId: string }>
  }
  interface SkeletonOut {
    id: string
    type: string
    label?: { text: string }
    start?: { id: string }
    end?: { id: string }
  }

  async function novoDiagrama(title = 'Fluxo de auth'): Promise<DiagramMetaOut> {
    const { diagram } = await callAsync<{ diagram: DiagramMetaOut }>('diagram_create', {
      title,
      kind: 'flow',
      summary: 'esboço inicial',
      elements: [
        { id: 'ui', type: 'rectangle', label: { text: 'Web UI' } },
        { id: 'api', type: 'rectangle', label: { text: 'Auth API' } },
        {
          id: 'e1',
          type: 'arrow',
          start: { id: 'ui' },
          end: { id: 'api' },
          label: { text: 'POST /login' },
        },
      ],
    })
    return diagram
  }

  it('diagram_create converte skeleton, persiste, broadcasta e devolve skeleton derivado', async () => {
    const antes = notify.calls.length
    const { diagram, skeleton } = (
      (await tool('diagram_create').handler({
        title: 'Fluxo de auth',
        kind: 'flow',
        summary: 'esboço inicial',
        elements: [
          { id: 'ui', type: 'rectangle', label: { text: 'Web UI' } },
          { id: 'api', type: 'rectangle', label: { text: 'Auth API' } },
          {
            id: 'e1',
            type: 'arrow',
            start: { id: 'ui' },
            end: { id: 'api' },
            label: { text: 'POST /login' },
          },
        ],
        links: [{ parentType: 'feature', parentId: 'feat-1' }],
      })) as ToolResult
    ).structuredContent as { diagram: DiagramMetaOut; skeleton: SkeletonOut[] }

    expect(diagram.id).toBeTruthy()
    expect(diagram.sourceFormat).toBe('skeleton')
    expect(diagram.version).toBe(1)
    expect(diagram.links).toEqual([
      { diagramId: diagram.id, parentType: 'feature', parentId: 'feat-1' },
    ])
    // Meta sem a cena crua.
    expect(diagram).not.toHaveProperty('scene')

    // Skeleton derivado da cena persistida (roundtrip semântico).
    expect(skeleton.map((s) => s.id).sort()).toEqual(['api', 'e1', 'ui'])
    const arrow = skeleton.find((s) => s.id === 'e1')!
    expect(arrow.start).toEqual({ id: 'ui' })
    expect(arrow.end).toEqual({ id: 'api' })
    expect(arrow.label).toEqual({ text: 'POST /login' })

    const row = getDb()
      .prepare('SELECT source_format, source, version FROM diagrams WHERE id = ?')
      .get(diagram.id) as {
      source_format: string
      source: string
      version: number
    }
    expect(row.source_format).toBe('skeleton')
    expect(JSON.parse(row.source)).toHaveLength(3)

    const broadcast = notify.calls.slice(antes)
    expect(broadcast).toHaveLength(1)
    expect(broadcast[0][0]).toBe('diagram:updated')
    expect((broadcast[0][1] as { id: string }).id).toBe(diagram.id)
  })

  it('diagram_create: "text" num shape vira o rótulo do nó (input real de sessão 2.1.316)', async () => {
    // Capturado do transcript da validação v0.84: o Claude mandou "text" em vez de
    // "label" nos nós, e o diagrama saiu só com as setas rotuladas.
    const { skeleton } = await callAsync<{ skeleton: SkeletonOut[] }>('diagram_create', {
      title: 'Arquitetura de app web simples',
      summary: 'app web simples',
      kind: 'architecture',
      direction: 'LR',
      elements: [
        { id: 'user', type: 'ellipse', text: 'Usuário' },
        { id: 'browser', type: 'rectangle', text: 'Navegador (SPA)' },
        { id: 'api', type: 'rectangle', text: 'API REST' },
        { id: 'gate', type: 'diamond', text: 'Autenticado?' },
        {
          id: 'a1',
          type: 'arrow',
          start: { id: 'user' },
          end: { id: 'browser' },
          label: { text: 'usa' },
        },
        { id: 'a2', type: 'arrow', start: { id: 'browser' }, end: { id: 'api' }, text: 'HTTPS' },
      ],
    })
    const label = (id: string) => skeleton.find((s) => s.id === id)?.label
    expect(label('user')).toEqual({ text: 'Usuário' })
    expect(label('browser')).toEqual({ text: 'Navegador (SPA)' })
    expect(label('api')).toEqual({ text: 'API REST' })
    expect(label('gate')).toEqual({ text: 'Autenticado?' })
    expect(label('a1')).toEqual({ text: 'usa' })
    expect(label('a2')).toEqual({ text: 'HTTPS' })
  })

  it('diagram_create: todo kind do schema/UI passa no CHECK do banco; UML de classes vai como other', async () => {
    const { KIND_LABEL } = await import('../../../../src/features/diagrams/diagram-labels')
    for (const kind of Object.keys(KIND_LABEL)) {
      const { diagram } = await callAsync<{ diagram: DiagramMetaOut }>('diagram_create', {
        title: `k-${kind}`,
        kind,
        summary: 's',
        elements: [{ id: 'a', type: 'rectangle' }],
      })
      expect(diagram.kind).toBe(kind)
    }
    expect(tool('diagram_create').description).toContain('UML class diagram uses kind "other"')
    // Sem migration não há kind novo: o zod barra antes do CHECK do SQLite.
    await expect(
      tool('diagram_create').handler({ title: 'X', kind: 'class', summary: 's', elements: [] }),
    ).rejects.toThrow()
  })

  it('diagram_create exige exatamente um de elements|scene (zod refine)', async () => {
    await expect(tool('diagram_create').handler({ title: 'X', summary: 's' })).rejects.toThrow()
    await expect(
      Promise.resolve().then(() =>
        tool('diagram_create').handler({
          title: 'X',
          summary: 's',
          elements: [{ id: 'a', type: 'rectangle' }],
          scene: { elements: [] },
        }),
      ),
    ).rejects.toThrow()
  })

  it('diagram_create com template monta a cena do modelo pelo ELK e herda o kind', async () => {
    const out = (
      await tool('diagram_create').handler({
        title: 'Pipeline',
        summary: 'a partir do modelo',
        template: 'ml-pipeline',
      })
    ).structuredContent as {
      diagram: { id: string; kind: string; sourceFormat: string }
      skeleton: Array<{ id: string; type: string; start?: { id: string }; end?: { id: string } }>
    }
    expect(out.diagram.kind).toBe('flow')
    expect(out.diagram.sourceFormat).toBe('skeleton')
    const ids = out.skeleton.map((e) => e.id)
    expect(ids).toEqual(
      expect.arrayContaining(['etl', 'features', 'train', 'registry', 'serving', 'monitor']),
    )
    expect(out.skeleton).toContainEqual(
      expect.objectContaining({ type: 'arrow', start: { id: 'monitor' }, end: { id: 'train' } }),
    )
    expect(notify.calls.some(([ch]) => ch === 'diagram:updated')).toBe(true)

    const arch = (
      await tool('diagram_create').handler({
        title: 'Arq',
        summary: 's',
        template: 'software-architecture',
        kind: 'other',
      })
    ).structuredContent as { diagram: { kind: string } }
    expect(arch.diagram.kind).toBe('other')
    expect(tool('diagram_create').description).toContain('software-architecture')
  })

  it('diagram_create recusa template desconhecido e template junto de elements', async () => {
    await expect(
      tool('diagram_create').handler({ title: 'X', summary: 's', template: 'nope' }),
    ).rejects.toThrow(/modelo "nope"/)
    await expect(
      Promise.resolve().then(() =>
        tool('diagram_create').handler({
          title: 'X',
          summary: 's',
          template: 'ml-pipeline',
          elements: [{ id: 'a', type: 'rectangle' }],
        }),
      ),
    ).rejects.toThrow()
  })

  it('diagram_create rejeita title só-espaços na validação zod (não chega no sqlite)', async () => {
    await expect(
      Promise.resolve().then(() =>
        tool('diagram_create').handler({
          title: '   ',
          summary: 's',
          elements: [{ id: 'a', type: 'rectangle' }],
        }),
      ),
    ).rejects.toThrow(/too small/i)
  })

  it('diagram_patch aplica ops sobre a cena vigente e grava snapshot', async () => {
    const diagram = await novoDiagrama()
    const antes = notify.calls.length

    const { diagram: depois, skeleton } = (
      (await tool('diagram_patch').handler({
        id: diagram.id,
        summary: 'adiciona o banco',
        ops: [
          {
            op: 'add',
            element: {
              id: 'db',
              type: 'ellipse',
              label: { text: 'Sessions DB' },
            },
          },
          { op: 'update', id: 'ui', label: { text: 'Frontend' } },
          { op: 'delete', id: 'e1' },
        ],
      })) as ToolResult
    ).structuredContent as { diagram: DiagramMetaOut; skeleton: SkeletonOut[] }

    expect(depois.version).toBe(2)
    const ids = skeleton.map((s) => s.id)
    expect(ids).toContain('db')
    expect(ids).not.toContain('e1')
    expect(skeleton.find((s) => s.id === 'ui')?.label).toEqual({
      text: 'Frontend',
    })

    // Snapshot com autor claude e o summary do patch.
    const version = getDb()
      .prepare('SELECT author, summary FROM diagram_versions WHERE diagram_id = ? AND version = 2')
      .get(diagram.id) as { author: string; summary: string }
    expect(version).toEqual({ author: 'claude', summary: 'adiciona o banco' })

    const broadcast = notify.calls.slice(antes)
    expect(broadcast).toHaveLength(1)
    expect(broadcast[0][0]).toBe('diagram:updated')
  })

  it('diagram_delete recusa diagrama ativo (two-step) e apaga após archive', async () => {
    const diagram = await novoDiagrama('Pra apagar')

    expect(() => tool('diagram_delete').handler({ id: diagram.id, confirm: true })).toThrow(
      /archive first \(diagram_archive\), then delete/,
    )
    // Guard também na validação: confirm literal true é obrigatório.
    expect(() => tool('diagram_delete').handler({ id: diagram.id })).toThrow()
    expect(
      getDb().prepare('SELECT COUNT(*) AS n FROM diagrams WHERE id = ?').get(diagram.id),
    ).toEqual({ n: 1 })

    await callAsync('diagram_archive', { id: diagram.id })
    const antes = notify.calls.length
    const out = await callAsync<{ id: string; deleted: boolean }>('diagram_delete', {
      id: diagram.id,
      confirm: true,
    })
    expect(out).toEqual({ id: diagram.id, deleted: true })
    expect(
      getDb().prepare('SELECT COUNT(*) AS n FROM diagrams WHERE id = ?').get(diagram.id),
    ).toEqual({ n: 0 })
    expect(notify.calls.slice(antes)).toEqual([['diagram:deleted', { id: diagram.id }]])
  })

  it('diagram_link/unlink devolvem o conjunto de links e broadcastam', async () => {
    const diagram = await novoDiagrama('Com vínculos')
    const antes = notify.calls.length

    const linked = await callAsync<{ links: unknown[] }>('diagram_link', {
      id: diagram.id,
      parentType: 'task',
      parentId: 'task-9',
    })
    expect(linked.links).toEqual([
      { diagramId: diagram.id, parentType: 'task', parentId: 'task-9' },
    ])
    expect(notify.calls.slice(antes)).toEqual([
      ['diagramLinks:updated', { diagramId: diagram.id, links: linked.links }],
    ])

    const unlinked = await callAsync<{ links: unknown[] }>('diagram_unlink', {
      id: diagram.id,
      parentType: 'task',
      parentId: 'task-9',
    })
    expect(unlinked.links).toEqual([])
  })

  it('diagram_create aplica direction TB e devolve skeleton sem geometria', async () => {
    const { diagram, skeleton } = await callAsync<{
      diagram: DiagramMetaOut
      skeleton: Array<SkeletonOut & { x?: number }>
    }>('diagram_create', {
      title: 'Top-down',
      summary: 's',
      direction: 'TB',
      elements: [
        { id: 'a', type: 'rectangle', label: { text: 'A' }, x: 9999, y: 9999 },
        { id: 'b', type: 'rectangle', label: { text: 'B' } },
        { id: 'e', type: 'arrow', start: { id: 'a' }, end: { id: 'b' } },
      ],
    })
    expect(skeleton.every((s) => s.x === undefined)).toBe(true)
    const full = await callAsync<{
      diagram: { scene: { elements: Array<Record<string, any>> } }
    }>('diagram_get', { id: diagram.id, format: 'full' })
    const els = full.diagram.scene.elements
    const a = els.find((e) => e.id === 'a')!
    const b = els.find((e) => e.id === 'b')!
    const arrow = els.find((e) => e.id === 'e')!
    // layout auto ignora o x/y velho; TB empilha a acima de b.
    expect(a.x).not.toBe(9999)
    expect(a.y + a.height).toBeLessThan(b.y)
    expect(arrow.elbowed).toBe(true)
    expect(a.customData.pitwall).toEqual({ auto: true, direction: 'TB' })
  })

  it('diagram_patch com layout keep não move nenhum nó existente', async () => {
    const diagram = await novoDiagrama('Keep')
    const before = await callAsync<{ skeleton: Array<SkeletonOut & { x: number; y: number }> }>(
      'diagram_get',
      { id: diagram.id, includeGeometry: true },
    )
    await callAsync('diagram_patch', {
      id: diagram.id,
      summary: 'add sem mexer',
      layout: 'keep',
      ops: [
        { op: 'add', element: { id: 'db', type: 'ellipse', label: { text: 'DB' } } },
        {
          op: 'add',
          element: { id: 'e2', type: 'arrow', start: { id: 'api' }, end: { id: 'db' } },
        },
      ],
    })
    const after = await callAsync<{ skeleton: Array<SkeletonOut & { x: number; y: number }> }>(
      'diagram_get',
      { id: diagram.id, includeGeometry: true },
    )
    for (const id of ['ui', 'api']) {
      const b = before.skeleton.find((s) => s.id === id)!
      const a = after.skeleton.find((s) => s.id === id)!
      expect([a.x, a.y]).toEqual([b.x, b.y])
    }
    expect(after.skeleton.find((s) => s.id === 'e2')).toMatchObject({
      start: { id: 'api' },
      end: { id: 'db' },
    })
  })

  it('integração: create (4 nós/3 setas) → get → patch (move + rename) → archive → delete', async () => {
    interface SkeletonFull extends SkeletonOut {
      x?: number
      y?: number
      text?: string
    }
    interface VersionMetaOut {
      id: string
      diagramId: string
      version: number
      author: string
      summary: string
      createdAt: number
    }

    const { diagram } = await callAsync<{
      diagram: DiagramMetaOut
      skeleton: SkeletonFull[]
    }>('diagram_create', {
      title: 'Pipeline de ingestão',
      kind: 'architecture',
      summary: 'primeira versão',
      elements: [
        { id: 'src', type: 'rectangle', label: { text: 'Fonte' } },
        { id: 'etl', type: 'rectangle', label: { text: 'ETL' } },
        { id: 'db', type: 'ellipse', label: { text: 'Warehouse' } },
        { id: 'bi', type: 'diamond', label: { text: 'BI' } },
        { id: 'a1', type: 'arrow', start: { id: 'src' }, end: { id: 'etl' } },
        {
          id: 'a2',
          type: 'arrow',
          start: { id: 'etl' },
          end: { id: 'db' },
          label: { text: 'upsert' },
        },
        { id: 'a3', type: 'arrow', start: { id: 'db' }, end: { id: 'bi' } },
      ],
    })

    // get (skeleton): meta + skeleton derivado + histórico de versões.
    const got = await callAsync<{
      diagram: DiagramMetaOut
      skeleton: SkeletonFull[]
      versions: VersionMetaOut[]
    }>('diagram_get', { id: diagram.id })
    expect(got.diagram.id).toBe(diagram.id)
    expect(got.diagram.version).toBe(1)
    expect(got.skeleton.map((s) => s.id).sort()).toEqual([
      'a1',
      'a2',
      'a3',
      'bi',
      'db',
      'etl',
      'src',
    ])
    expect(got.skeleton.find((s) => s.id === 'a2')).toMatchObject({
      start: { id: 'etl' },
      end: { id: 'db' },
      label: { text: 'upsert' },
    })
    expect(got.versions).toHaveLength(1)
    expect(got.versions[0]).toMatchObject({
      diagramId: diagram.id,
      version: 1,
      author: 'claude',
      summary: 'primeira versão',
    })

    // patch: move o nó etl + renomeia o label da fonte.
    const patched = await callAsync<{ diagram: DiagramMetaOut; skeleton: SkeletonFull[] }>(
      'diagram_patch',
      {
        id: diagram.id,
        summary: 'move etl e renomeia fonte',
        ops: [
          { op: 'update', id: 'etl', x: 520, y: 340 },
          { op: 'update', id: 'src', label: { text: 'Fonte externa' } },
        ],
      },
    )
    expect(patched.diagram.version).toBe(2)
    // Skeleton sem geometria por padrão; includeGeometry mostra o nó pinado
    // onde o patch mandou.
    expect(patched.skeleton.find((s) => s.id === 'etl')).not.toHaveProperty('x')
    const withGeometry = await callAsync<{ skeleton: SkeletonFull[] }>('diagram_get', {
      id: diagram.id,
      includeGeometry: true,
    })
    expect(withGeometry.skeleton.find((s) => s.id === 'etl')).toMatchObject({
      x: 520,
      y: 340,
    })
    expect(patched.skeleton.find((s) => s.id === 'src')?.label).toEqual({
      text: 'Fonte externa',
    })
    // Setas continuam vinculadas após o move.
    expect(patched.skeleton.find((s) => s.id === 'a1')).toMatchObject({
      start: { id: 'src' },
      end: { id: 'etl' },
    })

    // get (full): a cena persistida tem os campos que o restoreElements espera.
    const full = await callAsync<{
      diagram: DiagramMetaOut & { scene: { elements: unknown[] } }
    }>('diagram_get', { id: diagram.id, format: 'full' })
    const elements = full.diagram.scene.elements as Array<Record<string, unknown>>
    expect(elements.length).toBeGreaterThanOrEqual(7)
    const BASE_FIELDS = [
      'id',
      'type',
      'x',
      'y',
      'width',
      'height',
      'angle',
      'strokeColor',
      'backgroundColor',
      'fillStyle',
      'strokeWidth',
      'strokeStyle',
      'roughness',
      'opacity',
      'groupIds',
      'frameId',
      'roundness',
      'seed',
      'version',
      'versionNonce',
      'index',
      'isDeleted',
      'boundElements',
      'updated',
      'link',
      'locked',
    ]
    for (const el of elements) {
      for (const field of BASE_FIELDS) expect(el).toHaveProperty(field)
      if (el.type === 'text') {
        for (const field of [
          'fontSize',
          'fontFamily',
          'text',
          'textAlign',
          'verticalAlign',
          'containerId',
          'originalText',
          'autoResize',
          'lineHeight',
        ])
          expect(el).toHaveProperty(field)
      }
      if (el.type === 'arrow') {
        for (const field of [
          'points',
          'lastCommittedPoint',
          'startBinding',
          'endBinding',
          'startArrowhead',
          'endArrowhead',
          'elbowed',
        ])
          expect(el).toHaveProperty(field)
      }
    }
    const etl = elements.find((el) => el.id === 'etl')!
    expect(etl).toMatchObject({ x: 520, y: 340 })
    // Label bound acompanha o container movido.
    const etlLabel = elements.find((el) => el.id === 'etl__label') as Record<string, unknown>
    expect(etlLabel.containerId).toBe('etl')

    // archive → delete (two-step) apaga diagrama, versões e links.
    const archived = await callAsync<{ id: string; status: string }>('diagram_archive', {
      id: diagram.id,
    })
    expect(archived.status).toBe('archived')
    const deleted = await callAsync<{ id: string; deleted: boolean }>('diagram_delete', {
      id: diagram.id,
      confirm: true,
    })
    expect(deleted).toEqual({ id: diagram.id, deleted: true })
    const db = getDb()
    expect(db.prepare('SELECT COUNT(*) AS n FROM diagrams WHERE id = ?').get(diagram.id)).toEqual({
      n: 0,
    })
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM diagram_versions WHERE diagram_id = ?').get(diagram.id),
    ).toEqual({ n: 0 })
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM diagram_links WHERE diagram_id = ?').get(diagram.id),
    ).toEqual({ n: 0 })
  })

  it('diagram_create recusa frame filho direto de frame', async () => {
    await expect(
      Promise.resolve().then(() =>
        tool('diagram_create').handler({
          title: 'X',
          summary: 's',
          elements: [
            { id: 'a', type: 'rectangle' },
            { id: 'inner', type: 'frame', children: ['a'] },
            { id: 'outer', type: 'frame', children: ['inner'] },
          ],
        }),
      ),
    ).rejects.toThrow(/frame/)
  })

  it('diagram_create/patch aceitam entity, class, group, frame e relation (round-trip)', async () => {
    const { diagram, skeleton } = await callAsync<{
      diagram: DiagramMetaOut
      skeleton: Array<SkeletonOut & Record<string, unknown>>
    }>('diagram_create', {
      title: 'Schema',
      kind: 'er',
      summary: 'ER',
      elements: [
        {
          id: 'users',
          type: 'entity',
          name: 'users',
          fields: [{ name: 'id', type: 'uuid', pk: true }],
        },
        {
          id: 'orders',
          type: 'entity',
          name: 'orders',
          fields: [{ name: 'user_id', type: 'uuid', fk: true }],
        },
        { id: 'base', type: 'class', name: 'Base', attributes: [], methods: ['+ save()'] },
        { id: 'r1', type: 'arrow', start: { id: 'users' }, end: { id: 'orders' }, relation: '1:N' },
        { id: 'g', type: 'group', label: { text: 'Core' }, children: ['users', 'orders'] },
        { id: 'f', type: 'frame', name: 'Model', children: ['base'] },
      ],
    })
    const byId = (id: string) => skeleton.find((s) => s.id === id)!
    expect(byId('users')).toMatchObject({ type: 'entity', name: 'users' })
    expect(byId('base')).toMatchObject({ type: 'class', methods: ['+ save()'] })
    expect(byId('r1')).toMatchObject({ relation: '1:N' })
    expect((byId('g').children as string[]).sort()).toEqual(['orders', 'users'])
    expect(byId('f')).toMatchObject({ type: 'frame', name: 'Model', children: ['base'] })
    // Partes internas do bloco não vazam pro skeleton.
    expect(skeleton.some((s) => s.id.includes('__'))).toBe(false)

    const patched = await callAsync<{ skeleton: Array<SkeletonOut & Record<string, unknown>> }>(
      'diagram_patch',
      {
        id: diagram.id,
        summary: 'nova coluna',
        ops: [
          {
            op: 'update',
            id: 'users',
            fields: [
              { name: 'id', type: 'uuid', pk: true },
              { name: 'email', type: 'text' },
            ],
          },
        ],
      },
    )
    expect(patched.skeleton.find((s) => s.id === 'users')?.fields).toEqual([
      { name: 'id', type: 'uuid', pk: true },
      { name: 'email', type: 'text' },
    ])
  })
})

describe('mcp tools — diagram library', () => {
  interface LibraryItemMetaOut {
    id: string
    name: string | null
    status: string
    elementCount: number
  }

  const LIB_V2 = {
    type: 'excalidrawlib',
    version: 2,
    libraryItems: [
      {
        id: 'li-1',
        status: 'unpublished',
        name: 'Card',
        created: 1_700_000_000_000,
        elements: [{ type: 'rectangle', id: 'e1' }],
      },
      {
        id: 'li-2',
        status: 'published',
        created: 1_700_000_000_001,
        elements: [
          { type: 'ellipse', id: 'e2' },
          { type: 'arrow', id: 'e3' },
        ],
      },
    ],
  }

  it('diagram_library_install via library_json persiste, broadcasta e devolve metas', async () => {
    const out = (await tool('diagram_library_install').handler({ library_json: LIB_V2 }))
      .structuredContent as { added: number; items: LibraryItemMetaOut[] }

    expect(out.added).toBe(2)
    expect(out.items.map((i) => i.id)).toEqual(['li-1', 'li-2'])
    expect(out.items[1].elementCount).toBe(2)
    // Metas não carregam o payload dos shapes.
    expect(out.items[0]).not.toHaveProperty('elements')

    const rows = getDb()
      .prepare('SELECT id, status FROM diagram_library_items ORDER BY position ASC')
      .all() as Array<{ id: string; status: string }>
    expect(rows).toEqual([
      { id: 'li-1', status: 'unpublished' },
      { id: 'li-2', status: 'published' },
    ])
    expect(notify.calls.at(-1)?.[0]).toBe('diagramLibrary:updated')
  })

  it('reinstalar a mesma biblioteca faz merge por id (não duplica)', async () => {
    const renamed = {
      ...LIB_V2,
      libraryItems: [{ ...LIB_V2.libraryItems[0], name: 'Card v2' }],
    }
    const out = (await tool('diagram_library_install').handler({ library_json: renamed }))
      .structuredContent as { added: number; items: LibraryItemMetaOut[] }

    expect(out.added).toBe(1)
    const li1 = out.items.find((i) => i.id === 'li-1')
    expect(li1?.name).toBe('Card v2')
    expect(out.items.filter((i) => i.id === 'li-1')).toHaveLength(1)
  })

  it('diagram_library_install exige exatamente um de url|library_json', async () => {
    await expect(tool('diagram_library_install').handler({})).rejects.toThrow(
      /exactly one of catalogId, url or library_json/,
    )
    await expect(
      tool('diagram_library_install').handler({
        url: 'https://example.com/lib.excalidrawlib',
        library_json: LIB_V2,
      }),
    ).rejects.toThrow(/exactly one of catalogId, url or library_json/)
    // JSON que não é .excalidrawlib falha no parser, não grava nada.
    await expect(
      tool('diagram_library_install').handler({
        library_json: { type: 'nope' },
      }),
    ).rejects.toThrow(/excalidrawlib/)
  })

  it('diagram_library_list devolve as metas na ordem do painel', () => {
    const { items } = call<{ items: LibraryItemMetaOut[] }>('diagram_library_list', {})
    expect(items.map((i) => i.id)).toEqual(['li-1', 'li-2'])
    expect(items[0]).toEqual({
      id: 'li-1',
      name: 'Card v2',
      status: 'unpublished',
      elementCount: 1,
    })
  })

  it('diagram_library_list com includeCatalog expõe as categorias de arquitetura de software e ML', () => {
    const { catalog } = call<{ catalog: Array<{ id: string; category: string }> }>(
      'diagram_library_list',
      { includeCatalog: true },
    )
    const cat = (id: string) => catalog.find((e) => e.id === id)?.category
    expect(cat('system-design')).toBe('software')
    expect(cat('kubernetes-icons')).toBe('software')
    expect(cat('deep-learning')).toBe('ml-data')
    expect(cat('data-platform')).toBe('ml-data')
  })

  it('diagram_library_remove apaga o item, broadcasta e devolve o restante', () => {
    const out = call<{
      id: string
      removed: boolean
      items: LibraryItemMetaOut[]
    }>('diagram_library_remove', { id: 'li-1' })
    expect(out.removed).toBe(true)
    expect(out.items.map((i) => i.id)).toEqual(['li-2'])
    expect(notify.calls.at(-1)?.[0]).toBe('diagramLibrary:updated')
    const { n } = getDb()
      .prepare(`SELECT COUNT(*) AS n FROM diagram_library_items WHERE id = 'li-1'`)
      .get() as { n: number }
    expect(n).toBe(0)
  })

  it('diagram_library_install por catalogId baixa a URL raw do catálogo e list mostra instalada', async () => {
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({
            type: 'excalidrawlib',
            version: 2,
            libraryItems: [{ id: 'c4-1', status: 'published', elements: [{ id: 'x' }] }],
          }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const out = (await tool('diagram_library_install').handler({ catalogId: 'c4-architecture' }))
        .structuredContent as { added: number; items: LibraryItemMetaOut[] }
      expect(String(fetchMock.mock.calls[0][0])).toMatch(
        /^https:\/\/raw\.githubusercontent\.com\/excalidraw\/excalidraw-libraries\/.*c4-architecture\.excalidrawlib$/,
      )
      expect(out.added).toBe(1)
      expect(notify.calls.at(-1)?.[0]).toBe('diagramLibrary:updated')

      const { catalog } = call<{ catalog: Array<{ id: string; installed: boolean }> }>(
        'diagram_library_list',
        { includeCatalog: true },
      )
      expect(catalog.find((e) => e.id === 'c4-architecture')?.installed).toBe(true)
      expect(catalog.find((e) => e.id === 'gcp-icons')?.installed).toBe(false)
      await expect(tool('diagram_library_install').handler({ catalogId: 'nope' })).rejects.toThrow(
        /não está no catálogo/,
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
