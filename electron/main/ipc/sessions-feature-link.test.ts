/** @vitest-environment node */
// O vínculo sessão↔feature nos DOIS caminhos de spawn:
//  - `sessions:resume` herda o feature_id e recebe o MESMO bloco de contexto do
//    spawn (pulso/vitalidade/ponteiro do loop) — antes o resume nascia mudo;
//  - `sessions:list-by-feature` devolve o histórico de sessões da feature;
//  - `sessions:list-by-repo` carrega id interno + feature_id (a marca da frente
//    nas listas por repo), colapsando as várias linhas de uma mesma cc_session_id;
//  - o cwd respeita o worktree registrado em feature_repos (com fallback pro repo).
import { beforeEach, describe, expect, it, vi } from 'vitest'

// vi.hoisted: as fábricas de vi.mock rodam antes de qualquer const do módulo.
const { REPO_PATH, WORKTREE_PATH, CC_SESSION_ID } = vi.hoisted(() => ({
  REPO_PATH: '/repos/pitwall',
  WORKTREE_PATH: '/repos/pitwall/.worktrees/loop',
  CC_SESSION_ID: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
}))

const seam = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: never[]) => unknown>(),
  spawns: [] as Array<{ sessionId: string; innerCmd: string; cwd: string }>,
  // Args do INSERT INTO sessions, na ordem do statement.
  inserted: [] as unknown[][],
  // Args do UPDATE sessions SET feature_id (vínculo de sessão em curso).
  featureUpdates: [] as unknown[][],
  // (canal, payload) de cada broadcast pro renderer.
  broadcasts: [] as Array<{ channel: string; payload: unknown }>,
  // path → conteúdo escrito (system-prompt temporário).
  writtenFiles: new Map<string, string>(),
  // Diretórios que "existem" no disco pro statSync falso.
  existingDirs: new Set<string>(),
  // feature_id devolvido pelo lookup do resume (null = sessão sem feature).
  resumeFeatureId: null as string | null,
  resumeFeatureSource: null as string | null,
  // Args do SELECT do resume (cc_session_id, origem manual).
  resumeLookupArgs: [] as unknown[][],
  // worktree_path registrado em feature_repos (null = nenhum).
  worktreePath: null as string | null,
  featureSessionRows: [] as Record<string, unknown>[],
  repoSessionRows: [] as Record<string, unknown>[],
  lastFeatureSessionsSql: '',
  runningIds: [] as string[],
  feature: null as Record<string, unknown> | null,
  ptyListeners: new Map<string, (e: unknown) => void>(),
  // Linha lida no pty:exit para o auto-registro (null = sessão não encontrada).
  exitRow: null as Record<string, unknown> | null,
  sessionExits: [] as unknown[],
  // Linha anterior da conversa (propósito/grupo/resumo) e o UPDATE que a herda.
  prevCanvasRow: null as Record<string, unknown> | null,
  canvasInherits: [] as unknown[][],
  // Args de cada UPDATE sessions SET title (rename e herança do manual).
  titleUpdates: [] as Array<{ sql: string; args: unknown[] }>,
  ptyWrites: [] as string[],
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cm-test-userdata' },
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string, payload: unknown) =>
            seam.broadcasts.push({ channel, payload }),
        },
      },
    ],
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => unknown) => {
      seam.handlers.set(channel, fn)
    },
    on: () => {},
  },
}))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
  return {
    ...actual,
    mkdirSync: () => undefined,
    readdirSync: () => [],
    unlinkSync: () => undefined,
    writeFileSync: (path: string, content: string) => {
      seam.writtenFiles.set(path, String(content))
    },
    statSync: (path: string) => {
      if (!seam.existingDirs.has(path)) throw new Error(`ENOENT: ${path}`)
      return { isDirectory: () => true, mtimeMs: 0 }
    },
  }
})

vi.mock('../services/db', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      run: (...args: unknown[]) => {
        if (sql.includes('INSERT INTO sessions')) seam.inserted.push(args)
        if (sql.includes('UPDATE sessions SET feature_id')) seam.featureUpdates.push(args)
        if (sql.includes('UPDATE sessions SET purpose')) seam.canvasInherits.push(args)
        if (sql.includes('UPDATE sessions SET title')) seam.titleUpdates.push({ sql, args })
        return { changes: 1 }
      },
      get: (..._args: unknown[]) => {
        if (sql.includes('SELECT purpose, group_id')) return seam.prevCanvasRow ?? undefined
        if (sql.includes('SELECT feature_id, feature_source, cc_session_id, repo_id')) {
          return seam.exitRow ?? undefined
        }
        if (sql.includes('SELECT feature_id, feature_source FROM sessions')) {
          seam.resumeLookupArgs.push(_args)
          return seam.resumeFeatureId || seam.resumeFeatureSource
            ? { feature_id: seam.resumeFeatureId, feature_source: seam.resumeFeatureSource }
            : undefined
        }
        if (sql.includes('SELECT feature_id FROM sessions')) {
          return seam.resumeFeatureId ? { feature_id: seam.resumeFeatureId } : undefined
        }
        if (sql.includes('FROM feature_repos')) {
          return seam.worktreePath ? { worktree_path: seam.worktreePath } : undefined
        }
        if (sql.includes('SELECT path, label FROM repos')) {
          return { path: REPO_PATH, label: 'Pitwall' }
        }
        return undefined
      },
      all: (..._args: unknown[]) => {
        if (sql.includes('FROM sessions WHERE feature_id = ?')) {
          seam.lastFeatureSessionsSql = sql
          return seam.featureSessionRows
        }
        if (sql.includes('s.provider, s.feature_id, s.launch_json')) {
          return seam.repoSessionRows.map((row) => ({
            ...row,
            repo_id: 'r1',
            provider: 'claude',
            session_title: row.title,
            ended_at: 123,
          }))
        }
        return []
      },
    }),
  }),
}))

vi.mock('../services/pty-manager', () => ({
  ptyManager: {
    on: (event: string, fn: (e: unknown) => void) => seam.ptyListeners.set(event, fn),
    off: () => {},
    write: (id: string, data: string) => seam.ptyWrites.push(`${id}:${data}`),
    isRunning: (id: string) => seam.runningIds.includes(id),
    runningIds: () => seam.runningIds,
    spawn: (opts: { sessionId: string; args: string[]; cwd: string }) => {
      seam.spawns.push({ sessionId: opts.sessionId, innerCmd: opts.args.join(' '), cwd: opts.cwd })
    },
  },
}))
vi.mock('../services/custom-env', () => ({ sessionSpawnEnv: () => ({}) }))
vi.mock('../services/feature-store', () => ({
  get: () => seam.feature,
  linkedObjectiveTitles: () => [],
}))
vi.mock('../services/loop-snapshot', () => ({
  loopSnapshot: () => ({
    liveness: 'quente',
    pulse: { body: 'fechando o vínculo do resume' },
    ledger: [{ title: 'IPC list-by-feature', createdAt: 1_700_000_000_000 }],
  }),
}))
vi.mock('../services/repo-dependency-store', () => ({ listByRepo: () => [] }))
vi.mock('../services/feature-memory', () => ({
  featureMemory: { onSessionExit: (info: unknown) => seam.sessionExits.push(info) },
}))
vi.mock('../services/loop-export', () => ({ exportLoopDoc: () => Promise.resolve() }))
vi.mock('../services/handoff-store', () => ({
  get: () => null,
  markRunning: () => null,
  getByChildSession: () => null,
  failIfRunning: () => null,
}))
vi.mock('../services/mcp/server', () => ({ getMcpRuntime: () => null }))
vi.mock('../services/mcp/config', () => ({
  mcpClientConfigPath: () => '/tmp/mcp.json',
  writeSessionMcpClientConfig: () => '/tmp/mcp-session.json',
  removeSessionMcpConfig: () => {},
}))
vi.mock('../services/transcript-index', () => ({
  transcriptIndex: {
    onGrow: () => {},
    refresh: async () => [],
    lookup: () => import.meta.filename,
  },
}))
vi.mock('../services/session-activity', () => ({
  readHistoryTitle: async () => null,
  sessionActivityService: {},
  findTranscriptPath: () => '/tmp/transcript.jsonl',
  buildSessionsFileIndex: () => new Map(),
  buildSessionsFileIndexAsync: async () => new Map(),
  readTranscriptTitle: () => null,
  readTail: () => null,
  deriveEnrichment: () => ({}),
  isPidAlive: () => false,
  mapStatus: () => 'idle',
}))

import { registerSessionIpc, spawnSession } from './sessions'
import { onBroadcast } from '../services/notify'
import {
  IdleHibernator,
  setIdleHibernator,
  type IdleHibernatorDeps,
} from '../services/hibernate/idle-hibernator'
import type { FeatureSessionSummary, SessionSummary } from '../../../shared/types/ipc'

const FEATURE = {
  id: 'feat-1',
  projectId: 'proj-1',
  slug: 'feature-loop-integration',
  title: 'Integração do loop',
  status: 'in_progress',
  objective: 'Fazer o loop chegar na sessão',
  docPath: '/docs/feature.md',
  synthMode: 'threshold',
  model: null,
  repos: [{ repoId: 'r1', branch: null, worktreePath: WORKTREE_PATH }],
  origin: 'app',
  objectiveLinkCount: 0,
  isAppDev: false,
  createdAt: 1,
  updatedAt: 2,
  completedAt: null,
  archivedAt: null,
}

function handler(channel: string): (event: unknown, ...args: never[]) => unknown {
  const fn = seam.handlers.get(channel)
  if (!fn) throw new Error(`handler não registrado: ${channel}`)
  return fn
}

function resume(): { id: string; title: string | null; titleSource?: string | null } {
  return (
    handler('sessions:resume')(null, {
      repoId: 'r1',
      ccSessionId: CC_SESSION_ID,
    } as never) as { session: { id: string; title: string | null; titleSource?: string | null } }
  ).session
}

// Conteúdo do arquivo apontado pelo --append-system-prompt-file do último spawn.
function injectedSystemPrompt(): string | null {
  const match = /--append-system-prompt-file '([^']+)'/.exec(seam.spawns.at(-1)!.innerCmd)
  return match ? (seam.writtenFiles.get(match[1]) ?? null) : null
}

beforeEach(() => {
  seam.prevCanvasRow = null
  seam.canvasInherits.length = 0
  seam.titleUpdates.length = 0
  seam.handlers.clear()
  seam.spawns.length = 0
  seam.inserted.length = 0
  seam.featureUpdates.length = 0
  seam.broadcasts.length = 0
  seam.writtenFiles.clear()
  seam.existingDirs = new Set([REPO_PATH])
  seam.resumeFeatureId = null
  seam.resumeFeatureSource = null
  seam.resumeLookupArgs.length = 0
  seam.worktreePath = null
  seam.featureSessionRows = []
  seam.repoSessionRows = []
  seam.lastFeatureSessionsSql = ''
  seam.runningIds = []
  seam.feature = FEATURE
  registerSessionIpc()
})

// Índices do INSERT INTO sessions (id, repo_id, cc_session_id, title, pane_id,
// status, started_at, ended_at, feature_id).
const INSERTED_FEATURE_ID = 8
const INSERTED_FEATURE_SOURCE = 10

describe('sessions:resume preserva o vínculo com a feature', () => {
  it('herda o feature_id da sessão retomada (sem isso a nova linha nasce NULL)', () => {
    seam.resumeFeatureId = 'feat-1'
    resume()
    expect(seam.inserted).toHaveLength(1)
    expect(seam.inserted[0][INSERTED_FEATURE_ID]).toBe('feat-1')
  })

  it('anexa o MESMO bloco de contexto do spawn: pulso, vitalidade e ponteiro do loop', () => {
    seam.resumeFeatureId = 'feat-1'
    resume()
    const prompt = injectedSystemPrompt()
    expect(prompt).not.toBeNull()
    expect(prompt).toContain('vitalidade: quente')
    expect(prompt).toContain('Pulso vigente: fechando o vínculo do resume')
    expect(prompt).toContain(`${WORKTREE_PATH}/.pitwall/loop-feature-loop-integration.md`)
    expect(prompt).toContain('feature id is feat-1')
  })

  it('sessão sem feature continua sem system-prompt-file (nada inventado)', () => {
    resume()
    expect(seam.inserted[0][INSERTED_FEATURE_ID]).toBeNull()
    expect(seam.spawns[0].innerCmd).not.toContain('--append-system-prompt-file')
  })

  it('herda a origem do vínculo: resolver:branch continua do resolvedor', () => {
    seam.resumeFeatureId = 'feat-1'
    seam.resumeFeatureSource = 'resolver:branch'
    resume()
    expect(seam.inserted[0][INSERTED_FEATURE_ID]).toBe('feat-1')
    expect(seam.inserted[0][INSERTED_FEATURE_SOURCE]).toBe('resolver:branch')
  })

  it('"Sem feature" manual sobrevive ao resume (a busca aceita feature_id NULL + manual)', () => {
    seam.resumeFeatureSource = 'manual'
    resume()
    expect(seam.resumeLookupArgs[0]).toEqual([CC_SESSION_ID, 'manual'])
    expect(seam.inserted[0][INSERTED_FEATURE_ID]).toBeNull()
    expect(seam.inserted[0][INSERTED_FEATURE_SOURCE]).toBe('manual')
  })

  it('mantém o --resume <cc_session_id> do comando', () => {
    seam.resumeFeatureId = 'feat-1'
    resume()
    expect(seam.spawns[0].innerCmd).toContain(`--resume ${CC_SESSION_ID}`)
  })
})

describe('sessions:resume preserva propósito, grupo e "onde parei"', () => {
  it('a linha nova herda os campos da linha anterior da mesma conversa', () => {
    seam.prevCanvasRow = {
      purpose: 'Migrar billing p/ Stripe',
      group_id: 'g-pag',
      last_summary: 'parei no webhook',
      last_summary_at: 42,
      auto_title: 'Corrige login',
      auto_title_source: 'self',
      auto_title_at: 7,
    }
    const { id } = resume()
    expect(seam.canvasInherits).toEqual([
      ['Migrar billing p/ Stripe', 'g-pag', 'parei no webhook', 42, 'Corrige login', 'self', 7, id],
    ])
  })

  it('conversa sem linha anterior não escreve nada', () => {
    resume()
    expect(seam.canvasInherits).toEqual([])
  })

  it('rename manual da linha anterior passa para a linha nova do resume', () => {
    seam.prevCanvasRow = {
      purpose: null,
      group_id: null,
      last_summary: null,
      last_summary_at: null,
      auto_title: 'Teste de título',
      auto_title_source: 'self',
      auto_title_at: 7,
      title: 'Meu nome',
      title_source: 'manual',
    }
    const session = resume()
    expect(seam.titleUpdates.map((u) => u.args)).toEqual([['Meu nome', session.id]])
    expect(seam.titleUpdates[0].sql).toContain("title_source = 'manual'")
    // A aba e o header nascem do Session devolvido, não de um refetch da linha.
    expect(session.title).toBe('Meu nome')
    expect(session.titleSource).toBe('manual')
  })

  it('título não-manual da linha anterior não é herdado', () => {
    seam.prevCanvasRow = {
      purpose: null,
      group_id: null,
      last_summary: null,
      last_summary_at: null,
      auto_title: null,
      auto_title_source: null,
      auto_title_at: null,
      title: 'Nome do CLI',
      title_source: null,
    }
    const session = resume()
    expect(seam.titleUpdates).toEqual([])
    expect(session.title).toBeNull()
  })
})

describe('cwd respeita o worktree registrado da feature', () => {
  it('spawn com worktree existente no disco roda no worktree', () => {
    seam.worktreePath = WORKTREE_PATH
    seam.existingDirs.add(WORKTREE_PATH)
    spawnSession({ repoId: 'r1', featureId: 'feat-1' })
    expect(seam.spawns[0].cwd).toBe(WORKTREE_PATH)
  })

  it('worktree removido do disco cai pro path do repo (não falha)', () => {
    seam.worktreePath = WORKTREE_PATH // registrado, mas ausente de existingDirs
    spawnSession({ repoId: 'r1', featureId: 'feat-1' })
    expect(seam.spawns[0].cwd).toBe(REPO_PATH)
  })

  it('sessão sem feature roda no path do repo', () => {
    spawnSession({ repoId: 'r1' })
    expect(seam.spawns[0].cwd).toBe(REPO_PATH)
  })

  it('resume da sessão com feature também herda o worktree', () => {
    seam.resumeFeatureId = 'feat-1'
    seam.worktreePath = WORKTREE_PATH
    seam.existingDirs.add(WORKTREE_PATH)
    resume()
    expect(seam.spawns[0].cwd).toBe(WORKTREE_PATH)
  })
})

describe('sessions:list-by-feature', () => {
  it('projeta as sessões da feature e marca as que têm PTY viva', () => {
    seam.featureSessionRows = [
      {
        id: 's2',
        repo_id: 'r1',
        cc_session_id: CC_SESSION_ID,
        title: 'Fechar o loop',
        title_source: 'manual',
        status: 'running',
        started_at: 200,
        ended_at: null,
      },
      {
        id: 's1',
        repo_id: 'r1',
        cc_session_id: null,
        title: null,
        title_source: null,
        status: 'exited',
        started_at: 100,
        ended_at: 150,
      },
    ]
    seam.runningIds = ['s2']

    const out = handler('sessions:list-by-feature')(null, 'feat-1' as never) as FeatureSessionSummary[]

    expect(out).toEqual([
      {
        id: 's2',
        ccSessionId: CC_SESSION_ID,
        repoId: 'r1',
        title: 'Fechar o loop',
        titleSource: 'manual',
        status: 'running',
        startedAt: 200,
        endedAt: null,
        isLive: true,
        motherSessionId: null,
      },
      {
        id: 's1',
        ccSessionId: null,
        repoId: 'r1',
        title: null,
        titleSource: null,
        status: 'exited',
        startedAt: 100,
        endedAt: 150,
        isLive: false,
        motherSessionId: null,
      },
    ])
  })

  it('pede ao banco a ordem decrescente por início', () => {
    handler('sessions:list-by-feature')(null, 'feat-1' as never)
    expect(seam.lastFeatureSessionsSql).toContain('ORDER BY started_at DESC')
  })

  it('feature sem sessão devolve lista vazia', () => {
    expect(handler('sessions:list-by-feature')(null, 'feat-vazia' as never)).toEqual([])
  })
})

describe('sessions:list-by-repo', () => {
  it('devolve o id interno e o feature_id de cada sessão', async () => {
    seam.repoSessionRows = [
      { id: 's2', cc_session_id: CC_SESSION_ID, title: 'Fechar o loop', feature_id: 'feat-1' },
    ]

    const out = (await handler('sessions:list-by-repo')(null, 'r1' as never)) as SessionSummary[]

    expect(out).toEqual([
      {
        id: 's2',
        ccSessionId: CC_SESSION_ID,
        featureId: 'feat-1',
        name: 'Fechar o loop',
        title: 'Fechar o loop',
        status: 'ended',
        lastActivityAt: 123,
        isLive: false,
        provider: 'claude',
        isResumable: true,
        isChild: false,
        isMother: false,
        motherTitle: null,
      },
    ])
  })

  it('colapsa as linhas da mesma cc_session_id herdando vínculo e título das antigas', async () => {
    // Cada resume abre outra linha; a mais nova nasce sem título nem feature.
    seam.repoSessionRows = [
      { id: 's3', cc_session_id: CC_SESSION_ID, title: null, feature_id: null },
      { id: 's2', cc_session_id: CC_SESSION_ID, title: 'Fechar o loop', feature_id: 'feat-1' },
    ]

    const out = (await handler('sessions:list-by-repo')(null, 'r1' as never)) as SessionSummary[]

    expect(out).toHaveLength(1)
    expect(out[0].id).toBe('s3')
    expect(out[0].featureId).toBe('feat-1')
    expect(out[0].title).toBe('Fechar o loop')
  })
})

describe('sessions:set-feature — vincular sessão em curso', () => {
  it('grava sessions.feature_id e avisa o renderer', () => {
    handler('sessions:set-feature')(null, 'sess-1' as never, 'feat-1' as never)
    expect(seam.featureUpdates).toEqual([['feat-1', 'manual', 'sess-1']])
    expect(seam.broadcasts).toEqual([
      { channel: 'session:feature-changed', payload: { sessionId: 'sess-1', featureId: 'feat-1' } },
      // A posição salva era relativa ao card antigo: esquecida, o mapa recarrega.
      { channel: 'canvas:updated', payload: { scope: null } },
    ])
  })

  it('featureId null desfaz o vínculo', () => {
    handler('sessions:set-feature')(null, 'sess-1' as never, null as never)
    expect(seam.featureUpdates).toEqual([[null, 'manual', 'sess-1']])
  })
})

// O grafo de sessões escuta pelo onBroadcast do notify: um produtor com broadcast
// próprio (webContents.send direto) chega no renderer e nunca no grafo.
describe('sessions:rename avisa o renderer com o nome salvo', () => {
  it('manual leva o nome aparado; vazio leva null (volta ao auto-título)', () => {
    handler('sessions:rename')(null, 'sess-1' as never, '  Meu nome ' as never)
    handler('sessions:rename')(null, 'sess-1' as never, '   ' as never)
    expect(seam.titleUpdates.map((u) => u.args)).toEqual([
      ['Meu nome', 'manual', 'sess-1'],
      [null, null, 'sess-1'],
    ])
    expect(seam.broadcasts.filter((b) => b.channel === 'session:renamed')).toEqual([
      { channel: 'session:renamed', payload: { sessionId: 'sess-1', title: 'Meu nome' } },
      { channel: 'session:renamed', payload: { sessionId: 'sess-1', title: null } },
    ])
  })
})

describe('broadcasts de sessão chegam aos ouvintes do main (grafo)', () => {
  it('set-feature, rename e pty exit passam pelo notify', () => {
    const heard: string[] = []
    const offs = [
      onBroadcast('session:', (channel) => heard.push(channel)),
      onBroadcast('pty:exit', (channel) => heard.push(channel)),
    ]
    handler('sessions:set-feature')(null, 'sess-1' as never, 'feat-1' as never)
    handler('sessions:rename')(null, 'sess-1' as never, 'Novo nome' as never)
    seam.ptyListeners.get('exit')?.({ sessionId: 'sess-1', exitCode: 0, signal: null })
    for (const off of offs) off()
    expect(heard).toEqual(['session:feature-changed', 'session:renamed', 'pty:exit'])
  })
})

describe('pty:exit respeita o "Sem feature" escolhido pelo usuário', () => {
  const exit = () =>
    seam.ptyListeners.get('exit')?.({ sessionId: 'sess-1', exitCode: 0, signal: null })

  it('manual + NULL: o auto-registro não roda (não revincula nem cria rascunho)', () => {
    seam.sessionExits = []
    seam.exitRow = { feature_id: null, feature_source: 'manual', cc_session_id: 'cc-1', repo_id: 'r1' }
    exit()
    expect(seam.sessionExits).toEqual([])
  })

  it('sem escolha manual, a sessão sem feature segue para o auto-registro', () => {
    seam.sessionExits = []
    seam.exitRow = { feature_id: null, feature_source: null, cc_session_id: 'cc-1', repo_id: 'r1' }
    exit()
    expect(seam.sessionExits).toEqual([
      { sessionId: 'sess-1', ccSessionId: 'cc-1', repoId: 'r1', featureId: null },
    ])
  })
})

// H4: o renderer converte a pane em dormant pelo sessions:hibernated; se o
// pty:exit chegasse antes, ele já teria fechado a pane com o toast.
describe('pty:exit de sessão hibernando', () => {
  const exit = (sessionId: string) =>
    seam.ptyListeners.get('exit')?.({ sessionId, exitCode: 0, signal: null })
  const channels = () => seam.broadcasts.map((b) => b.channel)

  const held: string[] = []
  function hibernating(): IdleHibernator {
    held.length = 0
    const h = new IdleHibernator({
      // O /exit sai na hora; o input segurado entra na fila.
      send: async (input: { text: string; raw?: boolean }) => {
        if (!input.raw) return { ok: true, delivered: true }
        held.push(input.text)
        return { ok: true, delivered: false, queued: { id: 'q1', text: input.text } }
      },
      cancel: () => {},
      replaceText: () => true,
      warn: () => {},
    } as unknown as IdleHibernatorDeps)
    setIdleHibernator(h)
    return h
  }

  it('emite sessions:hibernated ANTES do pty:exit, uma vez só', async () => {
    const h = hibernating()
    await h.hibernate({ sessionId: 'sess-1', ccSessionId: 'cc-1' })
    exit('sess-1')
    exit('sess-1')
    expect(channels().filter((c) => c === 'sessions:hibernated' || c === 'pty:exit')).toEqual([
      'sessions:hibernated',
      'pty:exit',
      'pty:exit',
    ])
    expect(seam.broadcasts[0].payload).toEqual({
      sessionId: 'sess-1',
      ccSessionId: 'cc-1',
      paneId: null,
    })
    expect(h.getStats().hibernated).toBe(1)
    h.dispose()
    setIdleHibernator(null)
  })

  it('sessions:write depois do /exit entregue não chega ao PTY e o exit ainda hiberna', async () => {
    seam.ptyWrites.length = 0
    const h = hibernating()
    await h.hibernate({ sessionId: 'sess-3', ccSessionId: 'cc-3' })
    handler('sessions:write')(null, ...(['sess-3', 'git status\r'] as never[]))
    expect(seam.ptyWrites).toEqual([])
    expect(held).toEqual(['git status\r'])
    exit('sess-3')
    expect(channels()).toContain('sessions:hibernated')
    expect(h.getStats().hibernated).toBe(1)
    h.dispose()
    setIdleHibernator(null)
  })

  it('exit comum (sem /exit da hibernação) só emite pty:exit', () => {
    const h = hibernating()
    exit('sess-2')
    expect(channels()).not.toContain('sessions:hibernated')
    expect(channels()).toContain('pty:exit')
    h.dispose()
    setIdleHibernator(null)
  })
})
