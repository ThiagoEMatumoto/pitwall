/** @vitest-environment node */
// Equivalência do carregamento em lote (sem N+1) de task-store.list() e das
// pendências de getOverview(): a saída nova tem de ser idêntica à do algoritmo
// antigo (um SELECT de task_links por tarefa e um SELECT de título por
// vínculo), copiado literalmente abaixo. Dados semeados pelos stores reais;
// DB real em tmp dir, electron mockado (mesmo setup de task-store.test.ts).
import { rmSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'overview-batch-test-'))
  return {
    app: { getPath: () => dir, getVersion: () => '0.0.0-test' },
    BrowserWindow: { getAllWindows: () => [] },
  }
})

import { app } from 'electron'
import { closeDb, getDb } from './db'
import * as featureStore from './feature-store'
import * as objectiveStore from './objective-store'
import { getOverview } from './overview-store'
import * as taskStore from './task-store'
import { isPendingStatus, sortPendingTasks } from '../../../shared/pending'
import type {
  OverviewTaskParentRef,
  Task,
  TaskLink,
  TaskListFilter,
  TaskOrigin,
  TaskParentType,
  TaskPriority,
  TaskStatus,
} from '../../../shared/types/ipc'

// ---- Cópia literal do algoritmo antigo (task-store.ts / overview-store.ts) ----

interface TaskRow {
  id: string
  title: string
  description: string | null
  status: string
  priority: string | null
  due_date: number | null
  started_at: number | null
  completed_at: number | null
  tags: string
  notes: string | null
  position: number
  origin: string
  source_session_id: string | null
  created_at: number
  updated_at: number
}

interface TaskLinkRow {
  task_id: string
  parent_type: string
  parent_id: string
}

function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : []
  } catch {
    return []
  }
}

function rowToTask(row: TaskRow, links: TaskLink[]): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority | null,
    dueDate: row.due_date,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    tags: parseTags(row.tags),
    notes: row.notes,
    position: row.position,
    links,
    origin: row.origin as TaskOrigin,
    sourceSessionId: row.source_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function loadLinks(taskId: string): TaskLink[] {
  const rows = getDb()
    .prepare('SELECT * FROM task_links WHERE task_id = ? ORDER BY parent_type ASC, parent_id ASC')
    .all(taskId) as TaskLinkRow[]
  return rows.map((r) => ({ parentType: r.parent_type as TaskParentType, parentId: r.parent_id }))
}

function legacyList(filter?: TaskListFilter): Task[] {
  const db = getDb()
  const where: string[] = []
  const params: unknown[] = []
  if (filter?.status) {
    where.push('t.status = ?')
    params.push(filter.status)
  }
  if (filter?.priority) {
    where.push('t.priority = ?')
    params.push(filter.priority)
  }
  let join = ''
  if (filter?.parentType && filter?.parentId) {
    join = 'JOIN task_links l ON l.task_id = t.id'
    where.push('l.parent_type = ? AND l.parent_id = ?')
    params.push(filter.parentType, filter.parentId)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db
    .prepare(`SELECT t.* FROM tasks t ${join} ${clause} ORDER BY t.position ASC, t.created_at ASC`)
    .all(...params) as TaskRow[]

  let tasks = rows.map((row) => rowToTask(row, loadLinks(row.id)))

  if (filter?.tag) {
    const wanted = filter.tag
    tasks = tasks.filter((t) => t.tags.includes(wanted))
  }
  if (filter?.search?.trim()) {
    const q = filter.search.trim().toLowerCase()
    tasks = tasks.filter(
      (t) => t.title.toLowerCase().includes(q) || (t.description ?? '').toLowerCase().includes(q),
    )
  }
  return tasks
}

const PARENT_TABLE: Record<TaskParentType, string> = {
  objective: 'objectives',
  key_result: 'key_results',
  feature: 'features',
}

function resolveParent(link: TaskLink): OverviewTaskParentRef | null {
  const row = getDb()
    .prepare(`SELECT title FROM ${PARENT_TABLE[link.parentType]} WHERE id = ?`)
    .get(link.parentId) as { title: string } | undefined
  if (!row) return null
  return { type: link.parentType, id: link.parentId, title: row.title }
}

function legacyPending(): Array<Task & { parents: OverviewTaskParentRef[] }> {
  const pendingTasks = sortPendingTasks(legacyList().filter((t) => isPendingStatus(t.status)))
  return pendingTasks.map((t) => ({
    ...t,
    parents: t.links.map(resolveParent).filter((p): p is OverviewTaskParentRef => p !== null),
  }))
}

// ---- Setup ----

afterAll(() => {
  closeDb()
  rmSync(app.getPath('userData'), { recursive: true, force: true })
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-18T15:00:00') })
  getDb().exec(
    `DELETE FROM task_links; DELETE FROM tasks; DELETE FROM feature_links; DELETE FROM key_results;
     DELETE FROM objectives; DELETE FROM features; DELETE FROM projects;`,
  )
  // Projeto não tem store (é criado inline no IPC projects.ts) — mesmo INSERT
  // de task-store.test.ts.
  const now = Date.now()
  getDb()
    .prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('proj-1', 'Projeto de teste', now, now)
})

afterEach(() => {
  vi.useRealTimers()
})

interface Parents {
  objective: string
  keyResult: string
  feature: string
  orphanObjective: string
}

function seedParents(): Parents {
  const objective = objectiveStore.create({ title: 'Objetivo A', kind: 'okr' })
  const keyResult = objectiveStore.createKeyResult({ objectiveId: objective.id, title: 'KR A1' })
  const feature = featureStore.create({ projectId: 'proj-1', title: 'Feature A' })
  const orphanObjective = objectiveStore.create({ title: 'Objetivo que some', kind: 'okr' })
  return {
    objective: objective.id,
    keyResult: keyResult.id,
    feature: feature.id,
    orphanObjective: orphanObjective.id,
  }
}

function countPrepares(fn: () => void): number {
  const spy = vi.spyOn(getDb(), 'prepare')
  try {
    fn()
    return spy.mock.calls.length
  } finally {
    spy.mockRestore()
  }
}

const DAY = 24 * 60 * 60 * 1000
const STATUSES: TaskStatus[] = [
  'todo',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
  'todo',
  'done',
]
const PRIORITIES: Array<TaskPriority | undefined> = ['high', 'low', undefined, 'medium']

// Tarefas com 0, 1, 2 e 3 vínculos de tipos diferentes, status pendentes e
// não pendentes, um vínculo que fica órfão (parent deletado fora do fluxo).
function seedVariedTasks(p: Parents): void {
  const linkSets: TaskLink[][] = [
    [],
    [{ parentType: 'objective', parentId: p.objective }],
    [
      { parentType: 'key_result', parentId: p.keyResult },
      { parentType: 'feature', parentId: p.feature },
    ],
    [
      { parentType: 'feature', parentId: p.feature },
      { parentType: 'objective', parentId: p.objective },
      { parentType: 'key_result', parentId: p.keyResult },
    ],
    [
      { parentType: 'objective', parentId: p.orphanObjective },
      { parentType: 'feature', parentId: p.feature },
    ],
  ]
  for (let i = 0; i < 21; i++) {
    taskStore.create({
      title: i % 3 === 0 ? `Revisar contrato ${i}` : `Tarefa ${i}`,
      description: i % 4 === 0 ? 'Detalhe com CONTRATO no meio' : null,
      status: STATUSES[i % STATUSES.length],
      priority: PRIORITIES[i % PRIORITIES.length],
      dueDate: i % 3 === 1 ? Date.now() - DAY : i % 3 === 2 ? Date.now() : undefined,
      tags: i % 2 === 0 ? ['urgente', `t${i % 5}`] : [],
      links: linkSets[i % linkSets.length],
    })
  }
  // Vínculo órfão: o parent é apagado fora do fluxo normal (task_links é
  // polimórfico, sem FK em parent_id) — resolveParent devolve null.
  getDb().prepare('DELETE FROM objectives WHERE id = ?').run(p.orphanObjective)
}

function seedUniformTasks(p: Parents, n: number): void {
  for (let i = 0; i < n; i++) {
    taskStore.create({
      title: `Tarefa ${i}`,
      links: [
        { parentType: 'objective', parentId: p.objective },
        { parentType: 'key_result', parentId: p.keyResult },
        { parentType: 'feature', parentId: p.feature },
      ],
    })
  }
}

// ---- Testes ----

describe('task-store.list — links em lote', () => {
  it('produz exatamente a saída do algoritmo antigo (loadLinks por tarefa) para cada filtro', () => {
    const p = seedParents()
    seedVariedTasks(p)

    const filters: Array<TaskListFilter | undefined> = [
      undefined,
      {},
      { status: 'todo' },
      { status: 'done' },
      { priority: 'high' },
      { tag: 'urgente' },
      { tag: 't2' },
      { search: 'contrato' },
      { search: '   ' },
      { parentType: 'feature', parentId: p.feature },
      { parentType: 'objective', parentId: p.objective, status: 'todo' },
      { parentType: 'key_result', parentId: p.keyResult, priority: 'high', tag: 'urgente' },
      { parentType: 'objective', parentId: p.orphanObjective },
      { parentType: 'objective', parentId: 'nao-existe' },
      { status: 'blocked', search: 'tarefa' },
    ]
    for (const filter of filters) {
      expect(taskStore.list(filter), JSON.stringify(filter)).toStrictEqual(legacyList(filter))
    }
    expect(taskStore.listByParent('feature', p.feature)).toStrictEqual(
      legacyList({ parentType: 'feature', parentId: p.feature }),
    )

    // A fixture exercita os casos que importam: 0, 1 e 2+ links, e o filtro
    // por parent devolve TODOS os links da tarefa, não só o que casou.
    const all = legacyList()
    expect(all).toHaveLength(21)
    expect(all.some((t) => t.links.length === 0)).toBe(true)
    expect(all.some((t) => t.links.length === 1)).toBe(true)
    expect(all.some((t) => t.links.length >= 3)).toBe(true)
    const byFeature = legacyList({ parentType: 'feature', parentId: p.feature })
    expect(byFeature.some((t) => t.links.length >= 2)).toBe(true)
  })

  it('o número de prepares não cresce com o número de tarefas', () => {
    const p = seedParents()
    seedUniformTasks(p, 3)
    const small = countPrepares(() => taskStore.list())
    seedUniformTasks(p, 27)
    expect(taskStore.list()).toHaveLength(30)
    const large = countPrepares(() => taskStore.list())

    expect(large).toBe(small)
    expect(small).toBe(2) // SELECT de tasks + SELECT de task_links em lote
  })
})

describe('getOverview — parents das pendências em lote', () => {
  it('produz exatamente as pendências calculadas com o resolveParent antigo', () => {
    const p = seedParents()
    seedVariedTasks(p)

    const expected = legacyPending()
    const overview = getOverview()
    expect(overview.pending).toStrictEqual(expected)
    expect(overview.counts.pendingTasks).toBe(expected.length)

    // Cobertura positiva dos ramos de resolveParent.
    expect(expected.some((t) => t.links.length === 0 && t.parents.length === 0)).toBe(true)
    expect(expected.some((t) => t.parents.length >= 2)).toBe(true)
    expect(expected.some((t) => t.parents.length < t.links.length)).toBe(true) // órfão → null
    expect(
      expected.every((t) =>
        t.parents.every((x) => x.type !== 'objective' || x.id !== p.orphanObjective),
      ),
    ).toBe(true)
    const titles = new Set(expected.flatMap((t) => t.parents.map((x) => x.title)))
    expect(titles).toEqual(new Set(['Objetivo A', 'KR A1', 'Feature A']))
    expect(legacyList().length).toBeGreaterThan(expected.length) // há não pendentes
  })

  it('o número de prepares não cresce com o número de pendências nem de vínculos', () => {
    const p = seedParents()
    seedUniformTasks(p, 3)
    const small = countPrepares(() => getOverview())
    seedUniformTasks(p, 27)
    expect(getOverview().pending).toHaveLength(30)
    const large = countPrepares(() => getOverview())

    expect(large).toBe(small)
  })
})
