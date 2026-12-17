/** @vitest-environment node */
// O índice reverso sessão → feature do renderer, montado com UMA chamada
// (sessions:list-feature-index), sai igual ao do caminho antigo (um
// sessions:list-by-feature por feature), inclusive na ordem de sessionIdsByCc,
// que decide a feature de uma conversa com linhas em mais de uma feature.
// Produtores reais: SQLite com as migrations do app, feature-store, e os handlers
// de sessions de verdade (o vínculo entra por sessions:set-feature).
import { rmSync } from 'node:fs'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from '../services/migrations/index'

const { HOME } = vi.hoisted(() => ({
  HOME: `${process.env.TMPDIR ?? '/tmp'}/cm-feature-index-${process.pid}-${Date.now()}`,
}))

const seam = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  handlers: new Map<string, (event: unknown, ...args: never[]) => unknown>(),
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => HOME }
})
vi.mock('electron', () => ({
  app: { getPath: () => `${HOME}/userdata`, getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => unknown) => {
      seam.handlers.set(channel, fn)
    },
    on: () => {},
  },
}))
vi.mock('chokidar', () => ({
  default: { watch: () => ({ on: () => {}, close: async () => {} }) },
}))
vi.mock('../services/db', () => ({
  getDb: () => seam.db,
  handoffsInterruptedAtOpen: () => [],
}))
vi.mock('../services/pty-manager', () => ({
  ptyManager: {
    on: () => {},
    off: () => {},
    write: () => {},
    isRunning: () => false,
    runningIds: () => [],
    getPid: () => null,
    sessionIdByPid: () => null,
    spawn: () => {},
  },
}))
vi.mock('../services/custom-env', () => ({ sessionSpawnEnv: () => ({}) }))
vi.mock('../services/feature-memory', () => ({ featureMemory: { onSessionExit: () => {} } }))
vi.mock('../services/mcp/server', () => ({ getMcpRuntime: () => null }))
vi.mock('../services/mcp/config', () => ({
  mcpClientConfigPath: () => '/tmp/mcp.json',
  writeSessionMcpClientConfig: () => '/tmp/mcp-session.json',
  removeSessionMcpConfig: () => {},
}))
vi.mock('../services/notify', () => ({ broadcast: () => {} }))

import * as featureStore from '../services/feature-store'
import { buildSessionFeatureIndex } from '../../../shared/session-feature-index'
import type { FeatureSessionSummary, SessionFeatureLink } from '../../../shared/types/ipc'
import { registerSessionIpc } from './sessions'

function applyAllMigrations(db: Database.Database): void {
  for (const m of migrations) {
    if (m.disableForeignKeys) {
      db.pragma('foreign_keys = OFF')
      try {
        m.up(db)
      } finally {
        db.pragma('foreign_keys = ON')
      }
    } else {
      m.up(db)
    }
  }
}

function call<T>(channel: string, ...args: unknown[]): T {
  const handler = seam.handlers.get(channel)
  if (!handler) throw new Error(`handler ausente: ${channel}`)
  return handler({}, ...(args as never[])) as T
}

function insertSession(id: string, cc: string | null, startedAt: number): void {
  seam.db
    .prepare(
      `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at)
       VALUES (?, 'r1', ?, 'exited', ?)`,
    )
    .run(id, cc, startedAt)
}

// O hydrate de antes, literal: uma chamada a list-by-feature por feature com sessão.
async function indexViaListByFeature() {
  const feats = featureStore
    .listWithStats({ includeArchived: true })
    .filter((f) => f.sessionCount > 0)
  const lists = await Promise.all(
    feats.map((f) => call<FeatureSessionSummary[]>('sessions:list-by-feature', f.id)),
  )
  const bySessionId: Record<string, string> = {}
  const sessionIdsByCc: Record<string, string[]> = {}
  const featureTitles: Record<string, string> = {}
  feats.forEach((f, i) => {
    featureTitles[f.id] = f.title
    for (const s of lists[i]) {
      bySessionId[s.id] = f.id
      if (s.ccSessionId) (sessionIdsByCc[s.ccSessionId] ??= []).push(s.id)
    }
  })
  return { bySessionId, sessionIdsByCc, featureTitles }
}

// O hydrate de agora: listWithStats + o índice numa chamada só.
async function indexViaFeatureIndex() {
  const [all, links] = await Promise.all([
    featureStore.listWithStats({ includeArchived: true }),
    call<SessionFeatureLink[]>('sessions:list-feature-index'),
  ])
  return buildSessionFeatureIndex(
    all.filter((f) => f.sessionCount > 0),
    links,
  )
}

beforeAll(() => {
  registerSessionIpc()
})

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true })
})

describe('sessions:list-feature-index', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    seam.db = new Database(':memory:')
    seam.db.pragma('foreign_keys = ON')
    applyAllMigrations(seam.db)
    seam.db
      .prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)')
      .run('p1', 'Loja')
    seam.db
      .prepare(
        `INSERT INTO repos (id, project_id, label, path, position, created_at)
         VALUES ('r1', 'p1', 'api', '/r/api', 0, 1)`,
      )
      .run()
  })

  it('monta o mesmo índice que um list-by-feature por feature, na mesma ordem', async () => {
    // updated_at distintos: a ordem das features (listWithStats) decide a ordem
    // de sessionIdsByCc para a conversa que passou por duas features.
    vi.setSystemTime(1_000)
    const checkout = featureStore.create({ projectId: 'p1', title: 'Checkout' })
    vi.setSystemTime(2_000)
    const painel = featureStore.create({ projectId: 'p1', title: 'Painel' })
    vi.setSystemTime(3_000)
    const antiga = featureStore.create({ projectId: 'p1', title: 'Antiga' })
    featureStore.archive(antiga.id)
    vi.setSystemTime(4_000)
    const rascunho = featureStore.create({ projectId: 'p1', title: 'Rascunho', origin: 'auto' })

    // cc-x passou por duas features, e a linha MAIS ANTIGA está na feature listada
    // primeiro: a ordem das features vence a de started_at. cc-y foi retomada na
    // mesma feature (resume abre linha nova).
    const rows: Array<[string, string | null, number, string | null]> = [
      ['s1', 'cc-x', 100, painel.id],
      ['s2', 'cc-x', 300, checkout.id],
      ['s3', 'cc-y', 200, checkout.id],
      ['s4', 'cc-y', 400, checkout.id],
      ['s5', null, 150, painel.id],
      ['s6', 'cc-z', 250, antiga.id],
      ['s7', 'cc-w', 350, rascunho.id],
      ['s8', 'cc-v', 120, null],
    ]
    for (const [id, cc, startedAt, featureId] of rows) {
      insertSession(id, cc, startedAt)
      if (featureId) call('sessions:set-feature', id, featureId)
    }

    const before = await indexViaListByFeature()
    const after = await indexViaFeatureIndex()

    expect(after).toEqual(before)
    // A igualdade acima só vale se o cenário exercita o que importa:
    expect(Object.keys(before.bySessionId).sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6'])
    expect(before.sessionIdsByCc['cc-x']).toEqual(['s1', 's2'])
    expect(after.sessionIdsByCc['cc-x']).toEqual(['s1', 's2'])
    expect(after.sessionIdsByCc['cc-y']).toEqual(['s4', 's3'])
    expect(after.featureTitles[antiga.id]).toBe('Antiga')
    expect(after.featureTitles[rascunho.id]).toBeUndefined()
  })

  it('devolve as sessões com feature da mais recente para a mais antiga, sem as sem feature', () => {
    vi.setSystemTime(1_000)
    const f = featureStore.create({ projectId: 'p1', title: 'Checkout' })
    insertSession('a', 'cc-a', 100)
    insertSession('b', null, 300)
    insertSession('c', 'cc-c', 200)
    call('sessions:set-feature', 'a', f.id)
    call('sessions:set-feature', 'b', f.id)

    expect(call<SessionFeatureLink[]>('sessions:list-feature-index')).toEqual([
      { id: 'b', featureId: f.id, ccSessionId: null },
      { id: 'a', featureId: f.id, ccSessionId: 'cc-a' },
    ])
  })
})
