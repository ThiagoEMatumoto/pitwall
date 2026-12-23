/** @vitest-environment node */
// Gate dos handlers 'baton:pass' / 'baton:distill' (etapa I — subir a sucessora).
// Não exercita o claude real: captura os callbacks que register*Ipc passam a
// ipcMain.handle e o innerCmd que o ptyManager receberia.
import { markBatonReady } from '../services/baton/readiness'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assistantLine, createRollout, queuedTurn } from '../services/test-support/codex-rollout'

// O denylist e a política da filha vivem no ARQUIVO apontado por --settings.
function settingsOf(cmd: string): { permissions?: { deny?: string[] } } {
  const m = cmd.match(/--settings '([^']+)'/)
  if (!m) throw new Error(`sem --settings no comando: ${cmd}`)
  return JSON.parse(readFileSync(m[1], 'utf8'))
}
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/cm-test-userdata' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, cb: (e: unknown, ...args: unknown[]) => unknown) => {
      handlers.set(channel, cb)
    },
    on: () => {},
  },
}))

// DB falso roteado por trecho do SQL. Os filtros que importam (dismissed_at IS
// NULL, child_session_id) são aplicados AQUI contra o SQL que o código escreveu,
// pra o teste de herança valer alguma coisa.
let predecessorRow: Record<string, unknown> | undefined
let handoffRow: Record<string, unknown> | undefined
let repoRow: { path: string; label: string } | undefined = { path: '/tmp', label: 'Repo 1' }
let distillLookupRow: Record<string, unknown> | undefined
const codexSessions = new Set<string>()
const insertedSessions: unknown[][] = []
const predecessorUpdates: unknown[][] = []
const sessionStatusUpdates: string[] = []
const titleUpdates: unknown[][] = []

vi.mock('../services/db', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      run: (...args: unknown[]) => {
        if (sql.includes('INSERT INTO sessions')) insertedSessions.push(args)
        if (sql.includes('predecessor_session_id')) predecessorUpdates.push(args)
        if (sql.includes('UPDATE sessions SET status')) sessionStatusUpdates.push(sql)
        if (sql.includes("UPDATE sessions SET title = ?, title_source = 'manual'")) {
          titleUpdates.push(args)
        }
        return { changes: 1 }
      },
      get: (...args: unknown[]) => {
        if (sql.includes('FROM handoffs')) {
          if (!handoffRow) return undefined
          // O código PRECISA filtrar por child_session_id e por dispensa.
          if (args[0] !== handoffRow.child_session_id) return undefined
          if (sql.includes('dismissed_at IS NULL') && handoffRow.dismissed_at !== null) {
            return undefined
          }
          return handoffRow
        }
        if (sql.includes('LEFT JOIN repos r')) return distillLookupRow
        if (sql.includes('SELECT provider FROM sessions')) {
          return { provider: codexSessions.has(String(args[0])) ? 'codex' : 'claude' }
        }
        if (sql.includes('FROM sessions')) return predecessorRow
        if (sql.includes('FROM repos')) return repoRow
        return undefined
      },
      all: () => [],
    }),
  }),
}))

const spawns: Array<{ sessionId: string; innerCmd: string; cwd: string }> = []
let codexRunning = false
const killed: unknown[][] = []
vi.mock('../services/pty-manager', () => ({
  ptyManager: {
    on: () => {},
    off: () => {},
    write: () => {},
    kill: (...args: unknown[]) => {
      killed.push(args)
    },
    isRunning: () => codexRunning,
    runningIds: () => [],
    spawn: (opts: { sessionId: string; args: string[]; cwd: string }) => {
      spawns.push({ sessionId: opts.sessionId, innerCmd: opts.args.join(' '), cwd: opts.cwd })
    },
  },
}))
vi.mock('../services/custom-env', () => ({
  sessionSpawnEnv: () => ({}),
  createSecretRedactor: () => (text: string) => text.replaceAll('private-value', '[REDACTED]'),
}))
vi.mock('../services/codex-thread', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/codex-thread')>()),
  codexTranscriptPath: vi.fn(),
}))
vi.mock('../services/feature-store', () => ({ get: () => null, linkedObjectiveTitles: () => [] }))
vi.mock('../services/feature-memory', () => ({ featureMemory: { onSessionExit: () => {} } }))
let mcpAvailable = false
vi.mock('../services/mcp/server', () => ({
  getMcpRuntime: () =>
    mcpAvailable ? { url: 'http://127.0.0.1:12345/mcp', token: 'fixture' } : null,
}))
vi.mock('../services/mcp/config', () => ({
  mcpClientConfigPath: () => '/tmp/mcp.json',
  writeSessionMcpClientConfig: () => '/tmp/mcp.json',
  removeSessionMcpConfig: () => {},
}))
const broadcasts = vi.hoisted(() => [] as Array<[string, unknown]>)
vi.mock('../services/notify', () => ({
  broadcast: (channel: string, payload: unknown) => broadcasts.push([channel, payload]),
}))
vi.mock('../services/session-activity', () => ({
  sessionActivityService: { trackPty: vi.fn() },
  findTranscriptPath: () => null,
  buildSessionsFileIndex: () => sessionFiles,
  readTranscriptTitle: () => null,
  readTail: () => null,
  deriveEnrichment: () => ({}),
  isPidAlive: () => false,
  mapStatus: () => 'idle',
  ptyStatusFor: () => 'idle',
}))

let activeNames: string[] = []
// Session files do CLI por cc_session_id: o nome vivo (o `-n`) de quem não tem título.
let sessionFiles = new Map<string, { name: string | null; status?: string }>()
vi.mock('../services/handoff-store', () => ({
  get: () =>
    handoffRow?.mother_session_id ? { motherSessionId: handoffRow.mother_session_id } : null,
  workDirOf: () => null,
  activeSessionNames: () => activeNames,
  markRunning: vi.fn((id: string, childSessionId: string) => ({
    id,
    status: 'running',
    childSessionId,
  })),
  getByChildSession: () => null,
  failIfRunning: () => null,
  childAlias: (id: string | null) => (id ? (childAliases[id] ?? null) : null),
  listRelinkableByMother: (id: string) => (id === motherOf ? motherHandoffs : []),
  transferMother: vi.fn((from: string, to: string) => {
    if (transferError) throw transferError
    return from === motherOf ? motherHandoffs.map((h) => ({ ...h, motherSessionId: to })) : []
  }),
}))

// Mãe passando o bastão: os handoffs dela e os apelidos das filhas.
let motherOf: string | null = null
let motherHandoffs: Array<Record<string, unknown>> = []
let childAliases: Record<string, string> = {}
let transferError: Error | null = null

vi.mock('../services/baton/distill', () => ({
  distillBaton: vi.fn(async () => '## Estado atual\nx'),
}))

// Aviso à mãe: o seam é mockado pra o teste medir QUEM o bastão avisa (e com
// quê), sem depender de PTY. O comportamento interno dele (mãe viva, ausente,
// PTY que morre no meio) está coberto em services/handoff/notify-mother-alias.
const notifyMotherOfAliasChange = vi.fn(
  async (_args: { handoffId: string; alias: string; previousAlias?: string | null }) =>
    ({ delivered: true }) as { delivered: boolean },
)
type Delivery = { handoffId: string; delivered: boolean; reason?: 'inject-refused' }
const notifyChildrenOfNewMother = vi.fn(
  async (_args: {
    handoffs: Array<{ id: string }>
    alias: string
    previousAlias?: string | null
  }): Promise<Delivery[]> => [],
)
vi.mock('../services/handoff/notify-mother-alias', () => ({
  notifyMotherOfAliasChange: (args: {
    handoffId: string
    alias: string
    previousAlias?: string | null
  }) => notifyMotherOfAliasChange(args),
  notifyChildrenOfNewMother: (args: {
    handoffs: Array<{ id: string }>
    alias: string
    previousAlias?: string | null
  }) => notifyChildrenOfNewMother(args),
}))

import { registerBatonIpc, withActiveChildren } from './baton'
import { HANDOFF_CHILD_DENY } from '../services/spawn-flags'
import { registerSessionIpc } from './sessions'
import * as handoffStore from '../services/handoff-store'
import { codexTranscriptPath } from '../services/codex-thread'
import { distillBaton } from '../services/baton/distill'
const markRunning = vi.mocked(handoffStore.markRunning)
const transferMother = vi.mocked(handoffStore.transferMother)
const distillMock = vi.mocked(distillBaton)

const PRED_CC = '11111111-2222-3333-4444-555555555555'
const BRIEFING =
  '## Estado atual\nO parser de bastão está pela metade.\n## Próximo passo\nRodar os testes.'

function predecessor(over: Record<string, unknown> = {}): void {
  predecessorRow = {
    id: 'sess-antiga',
    repo_id: 'r1',
    cc_session_id: PRED_CC,
    title: 'mauricio-auth-refactor',
    feature_id: 'f1',
    ...over,
  }
}

function linkedHandoff(over: Record<string, unknown> = {}): void {
  handoffRow = {
    id: 'h1',
    status: 'running',
    mode: 'auto-edits',
    task: 'Auth refactor',
    child_session_id: 'sess-antiga',
    dismissed_at: null,
    ...over,
  }
}

function resetSeams(): void {
  mcpAvailable = false
  codexRunning = false
  handlers.clear()
  codexSessions.clear()
  markRunning.mockClear()
  notifyMotherOfAliasChange.mockClear()
  notifyMotherOfAliasChange.mockResolvedValue({ delivered: true })
  distillMock.mockClear()
  killed.length = 0
  spawns.length = 0
  insertedSessions.length = 0
  predecessorUpdates.length = 0
  sessionStatusUpdates.length = 0
  titleUpdates.length = 0
  transferMother.mockClear()
  notifyChildrenOfNewMother.mockClear()
  notifyChildrenOfNewMother.mockImplementation(async () => [])
  motherOf = null
  motherHandoffs = []
  childAliases = {}
  transferError = null
  predecessorRow = undefined
  handoffRow = undefined
  distillLookupRow = undefined
  repoRow = { path: '/tmp', label: 'Repo 1' }
  activeNames = []
  registerSessionIpc()
  registerBatonIpc()
}

interface PassResult {
  session: { id: string; repoId: string | null; title?: string | null }
  relinkedChildren?: number
  handoff: { id: string; childSessionId: string } | null
  alias: string | null
  aliasChanged: boolean
}

function pass(input: Record<string, unknown> = {}): PassResult {
  return handlers.get('baton:pass')!(null, {
    ccSessionId: PRED_CC,
    briefing: BRIEFING,
    ...input,
  }) as PassResult
}

// O `--append-system-prompt-file` aponta pra um arquivo REAL escrito no spawn:
// ler o conteúdo é a única prova de que o briefing aprovado chegou à sucessora.
function systemPromptOf(innerCmd: string): string {
  const match = /--append-system-prompt-file '([^']+)'/.exec(innerCmd)
  expect(match).not.toBeNull()
  return readFileSync(match![1], 'utf8')
}

describe('baton:pass — sucessora sem herança', () => {
  beforeEach(() => {
    resetSeams()
    predecessor()
  })

  it('nasce no mesmo repo/feature, com o briefing aprovado no system prompt', () => {
    const result = pass()

    expect(spawns).toHaveLength(1)
    expect(spawns[0].cwd).toBe('/tmp')
    expect(result.session.repoId).toBe('r1')
    // feature_id da antecessora vai junto (é o mesmo trabalho, outra sessão).
    expect(insertedSessions[0][8]).toBe('f1')
    expect(systemPromptOf(spawns[0].innerCmd)).toContain('O parser de bastão está pela metade.')
  })

  it('preserva a restrição de leitura nas duas direções', () => {
    predecessor({ spawn_args: JSON.stringify({ permissionMode: 'plan', cwd: '/tmp' }) })
    pass({ provider: 'codex' })
    expect(spawns[0].innerCmd).toContain("-s 'read-only'")
    predecessor({ cc_session_id: null, spawn_args: JSON.stringify({ permissionMode: 'plan' }) })
    pass({ ccSessionId: undefined, codexSessionId: 'sess-antiga' })
    expect(spawns[1].innerCmd).toContain("--permission-mode 'plan'")
  })

  it('bloqueia a troca de checkout antes de criar uma sessão', () => {
    predecessor({ spawn_args: JSON.stringify({ cwd: '/tmp/worktree-removido' }) })
    expect(() => pass({ provider: 'codex' })).toThrow('worktree')
    expect(spawns).toHaveLength(0)
  })

  it('arquivos de contexto Claude são privados e exclusivos até no mesmo milissegundo', () => {
    vi.useFakeTimers()
    try {
      pass()
      pass({ briefing: 'outro contexto' })
      const file = /--append-system-prompt-file '([^']+)'/.exec(spawns[0].innerCmd)![1]
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(systemPromptOf(spawns[0].innerCmd)).toContain(BRIEFING)
      expect(systemPromptOf(spawns[1].innerCmd)).toContain('outro contexto')
    } finally {
      vi.useRealTimers()
    }
  })

  it('sobe sessão LIMPA: sem --resume e com --session-id novo', () => {
    const result = pass()
    expect(spawns[0].innerCmd).not.toContain('--resume')
    expect(spawns[0].innerCmd).toContain('--session-id')
    expect(spawns[0].innerCmd).not.toContain(PRED_CC)
    expect(result.session.id).not.toBe('sess-antiga')
  })

  it('nasce solta: sem apelido de peer, sem --settings, sem permissão herdada', () => {
    const result = pass()
    expect(result.handoff).toBeNull()
    expect(result.alias).toBeNull()
    expect(spawns[0].innerCmd).not.toContain('--settings')
    expect(spawns[0].innerCmd).not.toContain('--permission-mode')
    expect(markRunning).not.toHaveBeenCalled()
    expect(predecessorUpdates).toHaveLength(0)
  })

  it('kickoff manda assumir o trabalho e repassa a instrução do humano', () => {
    pass({ task: 'Comece rodando a suíte de baton.' })
    expect(spawns[0].innerCmd).toContain('assumindo o trabalho de uma sessão anterior')
    expect(spawns[0].innerCmd).toContain('Comece rodando a suíte de baton.')
  })

  it('recusa briefing vazio (a sucessora subiria cega)', () => {
    expect(() => pass({ briefing: '   ' })).toThrow(/[Bb]riefing vazio/)
    expect(spawns).toHaveLength(0)
  })

  it('recusa cc_session_id desconhecido', () => {
    predecessorRow = undefined
    expect(() => pass()).toThrow(/não encontrada/)
  })

  // A antecessora fica VIVA: quem a encerra é o humano, não a passagem de bastão.
  it('não encerra a antecessora', () => {
    pass()
    expect(killed).toHaveLength(0)
    expect(sessionStatusUpdates).toHaveLength(0)
  })
})

describe('baton:pass — herança do papel de filha de handoff', () => {
  beforeEach(() => {
    resetSeams()
    predecessor()
    linkedHandoff()
  })

  it.each([{ mode: 'plan' }, { mother_session_id: 'nova-mae' }])(
    'não relinka a filha se mudar a permissão ou a mãe durante o login (%o)',
    async (change) => {
      linkedHandoff({ mother_session_id: 'mae' })
      mcpAvailable = codexRunning = true
      const result = pass({ provider: 'codex' })
      linkedHandoff({ mother_session_id: 'mae', ...change })
      markBatonReady(spawns[0].sessionId)
      await expect(result).rejects.toThrow('vínculos mudaram')
      expect(markRunning).not.toHaveBeenCalled()
    },
  )

  it('filha Claude de mãe Codex reporta pelo MCP, sem endereço de peer', () => {
    linkedHandoff({ mother_session_id: 'mae-codex' })
    mcpAvailable = true
    codexSessions.add('mae-codex')
    activeNames = ['mauricio-auth-refactor']
    pass()
    expect(spawns[0].innerCmd).toContain('Com a sessão-mãe use o MCP')
    expect(spawns[0].innerCmd).not.toContain('Seu endereço de peer agora')
    expect(notifyMotherOfAliasChange).toHaveBeenCalledWith(
      expect.objectContaining({ viaMcp: true }),
    )
  })

  it('relinka o handoff pra sucessora e grava a linhagem', () => {
    const result = pass()

    expect(markRunning).toHaveBeenCalledWith('h1', result.session.id)
    expect(result.handoff?.childSessionId).toBe(result.session.id)
    // predecessor_session_id preserva de quem veio o bastão — o markRunning
    // sobrescreve child_session_id e apagaria o elo.
    expect(predecessorUpdates).toEqual([['sess-antiga', 'h1']])
  })

  // Herdar o papel de filha sem herdar as permissões é afrouxamento silencioso:
  // a sucessora de uma filha `plan` nasceria podendo editar, e a de uma autônoma
  // sem o HANDOFF_CHILD_DENY que o spawnSession aplica a partir do modo.
  it('herda as permissões do modo: acceptEdits + denylist da filha', () => {
    pass()
    expect(spawns[0].innerCmd).toContain("--permission-mode 'acceptEdits'")
    expect(spawns[0].innerCmd).not.toContain('--disallowedTools')
    // Filha recebe o deny PRÓPRIO no arquivo de settings: sem `git push:*` nem
    // `rm:*`, que anulariam o allow de push de feat/* e o ask de rm.
    const deny = settingsOf(spawns[0].innerCmd).permissions?.deny ?? []
    expect(deny).toEqual(expect.arrayContaining(HANDOFF_CHILD_DENY))
    expect(deny).not.toContain('Bash(git push:*)')
    expect(deny).not.toContain('Bash(rm:*)')
  })

  it('modo plan: a sucessora volta read-only, sem denylist (nada a negar)', () => {
    linkedHandoff({ mode: 'plan' })
    pass()
    expect(spawns[0].innerCmd).toContain("--permission-mode 'plan'")
    expect(spawns[0].innerCmd).not.toContain('--disallowedTools')
    // O deny que resta é o read-only do settings da filha plan.
    expect(settingsOf(spawns[0].innerCmd).permissions?.deny).toContain('Edit')
  })

  it('herda o endereço: --settings da filha + apelido espelhado no título', () => {
    const result = pass()
    expect(spawns[0].innerCmd).toContain('--settings')
    expect(spawns[0].innerCmd).toContain(`-n '${result.alias}'`)
  })

  it('ignora handoff em status terminal (não ressuscita card morto)', () => {
    for (const status of ['done', 'rejected', 'failed']) {
      resetSeams()
      predecessor()
      linkedHandoff({ status })
      const result = pass()
      expect(result.handoff).toBeNull()
      expect(markRunning).not.toHaveBeenCalled()
    }
  })

  it('ignora handoff dispensado no Crew Dock', () => {
    linkedHandoff({ dismissed_at: Date.now() })
    const result = pass()
    expect(result.handoff).toBeNull()
    expect(markRunning).not.toHaveBeenCalled()
  })
})

// A decisão: com a antecessora VIVA o apelido dela continua ocupado no processo
// real, e `sessions:rename` só mexeria no SQLite (o `-n` do processo vivo não
// muda). Liberar o nome no banco seria mentir sobre o processo — então quem
// desambigua é a SUCESSORA, preservando o escopo e trocando só o nome humano.
describe('baton:pass — conflito de apelido com a antecessora viva', () => {
  beforeEach(() => {
    resetSeams()
    predecessor()
    linkedHandoff()
  })

  it('antecessora viva: sucessora troca o nome humano e mantém o escopo', () => {
    activeNames = ['mauricio-auth-refactor']
    const result = pass()

    expect(result.aliasChanged).toBe(true)
    expect(result.alias).not.toBe('mauricio-auth-refactor')
    expect(result.alias).toMatch(/-auth-refactor$/)
    expect(spawns[0].innerCmd).toContain(`-n '${result.alias}'`)
  })

  it('avisa a sucessora do endereço novo (é ela quem conta pra mãe)', () => {
    activeNames = ['mauricio-auth-refactor']
    const result = pass()
    expect(spawns[0].innerCmd).toContain(`Seu endereço de peer agora é "${result.alias}"`)
  })

  it('antecessora já encerrada: o apelido está livre e é reusado tal e qual', () => {
    activeNames = ['outra-coisa']
    const result = pass()

    expect(result.aliasChanged).toBe(false)
    expect(result.alias).toBe('mauricio-auth-refactor')
    expect(spawns[0].innerCmd).toContain("-n 'mauricio-auth-refactor'")
    expect(spawns[0].innerCmd).not.toContain('Seu endereço de peer agora é')
  })

  // Regressão: enquanto ninguém avisava a mãe, o SendMessage dela continuava
  // chegando na ANTECESSORA (viva, mas fora do trabalho) — misdelivery silenciosa
  // cuja única defesa era o humano ler o aviso do diálogo e repassar. O aviso sai
  // do BACKEND: vale por qualquer caminho, não só pelo diálogo.
  it('endereço trocado: o próprio passBaton avisa a mãe (sem passar pela UI)', () => {
    activeNames = ['mauricio-auth-refactor']
    const result = pass()

    expect(notifyMotherOfAliasChange).toHaveBeenCalledTimes(1)
    expect(notifyMotherOfAliasChange).toHaveBeenCalledWith({
      handoffId: 'h1',
      alias: result.alias,
      previousAlias: 'mauricio-auth-refactor',
    })
  })

  it('apelido reusado (antecessora encerrada): nada a avisar', () => {
    activeNames = ['outra-coisa']
    pass()
    expect(notifyMotherOfAliasChange).not.toHaveBeenCalled()
  })

  it('mãe encerrada: o aviso não chega e o bastão segue de pé', () => {
    activeNames = ['mauricio-auth-refactor']
    notifyMotherOfAliasChange.mockResolvedValue({ delivered: false })
    const result = pass()

    expect(result.handoff).not.toBeNull()
    expect(result.aliasChanged).toBe(true)
    expect(spawns).toHaveLength(1)
    expect(markRunning).toHaveBeenCalled()
  })

  it('aviso que rejeita (assíncrono) também não derruba o bastão', async () => {
    activeNames = ['mauricio-auth-refactor']
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    notifyMotherOfAliasChange.mockRejectedValue(new Error('fila caiu'))
    const result = pass()
    await Promise.resolve()
    await Promise.resolve()

    expect(result.handoff).not.toBeNull()
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })

  it('falha do aviso NÃO derruba um bastão que já deu certo', () => {
    activeNames = ['mauricio-auth-refactor']
    notifyMotherOfAliasChange.mockImplementation(() => {
      throw new Error('banco caiu no meio do aviso')
    })
    const result = pass()

    expect(result.handoff).not.toBeNull()
    expect(result.session.id).not.toBe('sess-antiga')
  })

  it('apelido legado sem escopo cai na task do handoff', () => {
    predecessor({ title: 'handoff' })
    activeNames = ['handoff']
    const result = pass()
    expect(result.aliasChanged).toBe(true)
    expect(result.alias).toMatch(/-auth-refactor$/)
  })
})

// Bastão da MÃE: a liderança transfere. Sem o relink, as filhas continuariam
// presas à antecessora (baton.ts antes da F3) e a sucessora não lideraria ninguém.
describe('baton:pass — antecessora é mãe', () => {
  function asMother(): void {
    motherOf = 'sess-antiga'
    motherHandoffs = [
      {
        id: 'hc1',
        childSessionId: 'c1',
        task: 'Mapa por feature',
        status: 'running',
        currentStep: 'testes',
      },
      { id: 'hc2', childSessionId: 'c2', task: 'Modal', status: 'needs_input', currentStep: null },
    ]
    childAliases = { c1: 'mauricio-mapa', c2: 'otavio-modal' }
  }

  beforeEach(() => {
    resetSeams()
    predecessor({ title: 'ana-mission-control' })
    asMother()
  })

  it('abre a mãe Codex sem turno automático e preserva quatro filhas via MCP', async () => {
    motherHandoffs.push(
      ...motherHandoffs.map((h) => ({
        ...h,
        id: h.id + 'b',
        childSessionId: h.childSessionId + 'b',
      })),
    )
    mcpAvailable = true
    codexRunning = true
    const started = pass({ provider: 'codex' })
    expect(transferMother).not.toHaveBeenCalled()
    expect(() => pass()).toThrow('Transferência em andamento')
    markBatonReady(spawns[0].sessionId)
    const result = await started
    codexRunning = false
    expect(result.relinkedChildren).toBe(4)
    expect(spawns[0].innerCmd).toContain('codex')
    const cmd = spawns[0].innerCmd
    expect(JSON.parse(String(insertedSessions[0][11])).systemPromptText).toBeNull()
    expect(cmd).not.toContain('handoff_list')
    expect(cmd).not.toContain('--session-id')
    const value = cmd.match(/'developer_instructions=(".*?")'$/)![1]
    const path = JSON.parse(JSON.parse(value).match(/em (".*?")\./)[1])
    expect(readFileSync(path, 'utf8')).toContain('handoff_list')
  })

  it('exibe o terminal só para a solicitação certa e cancela sem encerrar a mãe', async () => {
    mcpAvailable = codexRunning = true
    const send = vi.fn()
    const started = handlers.get('baton:pass')!(
      { sender: { send } },
      { ccSessionId: PRED_CC, briefing: BRIEFING, provider: 'codex' },
      'dialogo-1',
    )
    const id = spawns[0].sessionId
    expect(send).toHaveBeenCalledWith('baton:connecting:dialogo-1', expect.objectContaining({ id }))
    const cancel = handlers.get('baton:cancel-connection')!
    expect(cancel(null, 'sess-antiga')).toBe(false)
    expect(cancel(null, id)).toBe(true)
    markBatonReady(id)
    await expect(started).rejects.toThrow('cancelada')
    expect(killed).toEqual([[id]])
    expect(transferMother).not.toHaveBeenCalled()
    expect(cancel(null, id)).toBe(false)
  })

  it('mantém os vínculos se o Codex encerrar logo após o spawn', async () => {
    mcpAvailable = true
    await expect(pass({ provider: 'codex' })).rejects.toThrow('encerrou')
    expect(transferMother).not.toHaveBeenCalled()
  })

  it('recusa a transferência da equipe sem MCP antes do spawn', () => {
    expect(() => pass({ provider: 'codex' })).toThrow('indisponível')
    expect(spawns).toHaveLength(0)
  })

  it('preserva a equipe se as filhas mudarem antes de conectar', async () => {
    mcpAvailable = codexRunning = true
    const started = pass({ provider: 'codex' })
    motherHandoffs.pop()
    markBatonReady(spawns[0].sessionId)
    await expect(started).rejects.toThrow('vínculos mudaram')
    expect(transferMother).not.toHaveBeenCalled()
  })

  it('recusa a origem ocupada', () => {
    mcpAvailable = codexRunning = true
    sessionFiles.set(PRED_CC, { name: 'Mãe', status: 'busy' })
    try {
      expect(() => pass({ provider: 'codex' })).toThrow('Pause o turno')
      expect(spawns).toHaveLength(0)
    } finally {
      sessionFiles.clear()
    }
  })

  it('aceita uma origem Codex pelo id interno e recusa origem ambígua', async () => {
    expect(() => pass({ codexSessionId: 'sess-antiga' })).toThrow('Origem')
    expect(spawns).toHaveLength(0)
    mcpAvailable = codexRunning = true
    predecessor({ cc_session_id: null })
    const started = pass({ ccSessionId: undefined, codexSessionId: 'sess-antiga' })
    expect(transferMother).not.toHaveBeenCalled()
    markBatonReady(spawns[0].sessionId)
    const result = await started
    expect(spawns[0].innerCmd).not.toContain('Você está assumindo')
    expect(result.relinkedChildren).toBe(2)
    expect(spawns[0].innerCmd).toContain('--session-id')
  })

  it('relinka os handoffs da antecessora para a sucessora', () => {
    const result = pass()
    expect(transferMother).toHaveBeenCalledWith('sess-antiga', result.session.id)
    expect(result.relinkedChildren).toBe(2)
  })

  it('SEMPRE ganha alias novo, gravado como manual, mesmo com o nome antigo "livre"', () => {
    activeNames = []
    const result = pass()
    expect(result.alias).toBeTruthy()
    expect(result.alias).not.toBe('ana-mission-control')
    expect(result.session.title).toBe(result.alias)
    expect(titleUpdates).toEqual([[result.alias, result.session.id]])
    expect(spawns[0].innerCmd).toContain(`-n '${result.alias}'`)
    // Mãe não é filha: nada de --settings nem markRunning.
    expect(spawns[0].innerCmd).not.toContain('--settings')
    expect(markRunning).not.toHaveBeenCalled()
    expect(predecessorUpdates).toHaveLength(0)
  })

  it('o alias novo não colide com sessões vivas', () => {
    activeNames = ['ana-mission-control', 'otavio-mission-control']
    const result = pass()
    expect(activeNames).not.toContain(result.alias)
    expect(activeNames).toEqual(['ana-mission-control', 'otavio-mission-control'])
  })

  it('avisa as filhas com o endereço antigo e o novo', () => {
    const result = pass()
    expect(notifyChildrenOfNewMother).toHaveBeenCalledTimes(1)
    const args = notifyChildrenOfNewMother.mock.calls[0]![0]
    expect(args.alias).toBe(result.alias)
    expect(args.previousAlias).toBe('ana-mission-control')
    expect(args.handoffs).toHaveLength(2)
  })

  it('mãe sem título salvo: o endereço antigo é o nome vivo do CLI', () => {
    predecessor({ title: null })
    sessionFiles = new Map([[PRED_CC, { name: 'mae-sem-titulo' }]])
    activeNames = []
    const result = pass()
    expect(result.alias).not.toBe('mae-sem-titulo')
    expect(notifyChildrenOfNewMother.mock.calls[0]![0].previousAlias).toBe('mae-sem-titulo')
    sessionFiles = new Map()
  })

  it('a mãe Claude abre canal de peer apenas para filhas Claude', () => {
    mcpAvailable = true
    codexSessions.add('c1')
    pass()
    expect(spawns[0].innerCmd).toContain('filhas Codex (hc1) somente pelo MCP')
    expect(spawns[0].innerCmd).toContain('apenas às filhas Claude (otavio-modal)')
    expect(notifyChildrenOfNewMother).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHandoffs: new Set(['hc1']),
      }),
    )
  })

  it('kickoff lista as filhas e manda abrir o canal com SendMessage', () => {
    pass()
    expect(spawns[0].innerCmd).toContain('papel de MÃE de 2 filhas')
    expect(spawns[0].innerCmd).toContain('mauricio-mapa')
    expect(spawns[0].innerCmd).toContain('SendMessage')
  })

  it('briefing escrito à mão ganha a seção Filhas ativas', () => {
    pass({ briefing: 'Escrevi na mão: continue o mapa.' })
    const sp = systemPromptOf(spawns[0].innerCmd)
    expect(sp).toContain('Escrevi na mão: continue o mapa.')
    expect(sp).toContain('## Filhas ativas')
    expect(sp).toContain('"otavio-modal"')
    expect(sp).toContain('último progresso: testes')
  })

  it('kickoff não promete que toda filha foi avisada', () => {
    pass()
    expect(spawns[0].innerCmd).toContain('tentou avisar cada filha')
    expect(spawns[0].innerCmd).not.toContain('e avisou cada filha')
  })

  // Regressão: o resultado da nota era descartado — ninguém sabia quais filhas
  // continuavam escrevendo para a antecessora.
  it('filha que não recebeu a nota vira broadcast baton:children-missed', async () => {
    broadcasts.length = 0
    notifyChildrenOfNewMother.mockImplementation(async (args) =>
      args.handoffs.map((h, i) =>
        i === 0
          ? { handoffId: h.id, delivered: true }
          : { handoffId: h.id, delivered: false, reason: 'inject-refused' as const },
      ),
    )
    const result = pass()
    await new Promise((r) => setTimeout(r, 0))
    const missed = broadcasts.filter(([c]) => c === 'baton:children-missed')
    expect(missed).toHaveLength(1)
    const payload = missed[0]![1] as {
      alias: string
      missed: Array<{ handoffId: string; reason: string }>
    }
    expect(payload.alias).toBe(result.alias)
    expect(payload.missed).toHaveLength(1)
    expect(payload.missed[0]!.reason).toBe('inject-refused')
  })

  it('todas avisadas: nenhum broadcast de nota perdida', async () => {
    broadcasts.length = 0
    notifyChildrenOfNewMother.mockImplementation(async (args) =>
      args.handoffs.map((h) => ({ handoffId: h.id, delivered: true })),
    )
    pass()
    await new Promise((r) => setTimeout(r, 0))
    expect(broadcasts.some(([c]) => c === 'baton:children-missed')).toBe(false)
  })

  it('falha na nota às filhas NÃO desfaz o bastão', async () => {
    notifyChildrenOfNewMother.mockImplementation(async () => {
      throw new Error('PTY morreu')
    })
    const result = pass()
    await Promise.resolve()
    expect(result.relinkedChildren).toBe(2)
    expect(spawns).toHaveLength(1)
    expect(killed).toHaveLength(0)
  })

  it('sem filhas: nada de relink, alias ou nota', () => {
    motherOf = null
    const result = pass()
    expect(transferMother).not.toHaveBeenCalled()
    expect(notifyChildrenOfNewMother).not.toHaveBeenCalled()
    expect(result.alias).toBeNull()
    expect(result.relinkedChildren).toBe(0)
  })

  it('mãe que também é filha: herda o handoff E lidera as filhas', () => {
    linkedHandoff()
    activeNames = ['ana-mission-control']
    const result = pass()
    expect(markRunning).toHaveBeenCalledWith('h1', result.session.id)
    expect(transferMother).toHaveBeenCalledWith('sess-antiga', result.session.id)
    expect(result.aliasChanged).toBe(true)
    expect(spawns[0].innerCmd).toContain('--settings')
  })
})

describe('baton:distill', () => {
  beforeEach(() => {
    resetSeams()
  })

  it('retains the Codex objective, decisions and recent messages across large tool results', async ({
    onTestFinished,
  }) => {
    distillLookupRow = {
      session_id: 'codex-a',
      repo_label: 'Repo A',
      feature_title: 'Transferência',
      objective: 'Paridade entre provedores',
      purpose: 'Migrar private-value',
    }
    const home = mkdtempSync(join(tmpdir(), 'pitwall-baton-'))
    onTestFinished(() => rmSync(home, { recursive: true, force: true }))
    const at = Date.now()
    const rollout = createRollout(home, at)
    vi.mocked(codexTranscriptPath).mockResolvedValueOnce(rollout.path)
    rollout.append(queuedTurn(at, 'Corrigir a migração\ntoken=exemplo1234'))
    rollout.append(assistantLine(at, 'Decidimos guardar o histórico localmente'))
    rollout.append(assistantLine(at, 'Falha no servidor de testes'))
    rollout.append(
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'function_call_output', output: 'sensitive-output' + 'x'.repeat(2 ** 21) },
      }) + '\n',
    )
    for (let i = 0; i < 110; i++) {
      rollout.append(queuedTurn(at, 'Etapa ' + i) + assistantLine(at, 'Processando'))
    }
    rollout.append(assistantLine(at, 'Rodei os testes de unidade'))
    const text = await handlers.get('baton:distill')!(null, { codexSessionId: 'codex-a' })
    expect(codexTranscriptPath).toHaveBeenCalledWith('codex-a')
    expect(distillMock).not.toHaveBeenCalled()
    expect(text).toContain('Corrigir a migração')
    expect(text).toContain('Rodei os testes de unidade')
    expect(text).toContain('Decidimos guardar')
    expect(text).toContain('Paridade entre provedores')
    expect(text).toContain('Falha no servidor de testes')
    expect(text).toContain('Etapa 102')
    expect(text).toContain('Etapa 109')
    expect(text).toContain('Registros individuais muito grandes')
    expect(text).not.toMatch(/private-value|exemplo1234|sensitive-output|AGENTS.md/)
  })

  it('sem histórico Codex ou com identidade ambígua, não consulta Claude', async () => {
    distillLookupRow = { session_id: 'codex-a' }
    vi.mocked(codexTranscriptPath).mockResolvedValueOnce(null)
    await expect(
      handlers.get('baton:distill')!(null, { codexSessionId: 'codex-a' }),
    ).rejects.toThrow('Histórico local')
    await expect(
      handlers.get('baton:distill')!(null, { codexSessionId: 'codex-a', ccSessionId: PRED_CC }),
    ).rejects.toThrow('Origem')
    expect(distillMock).not.toHaveBeenCalled()
  })

  it('anexa contexto da sessão Claude com vínculo, progresso e questão pendente', async () => {
    distillLookupRow = { session_id: 'sess-antiga', purpose: 'Conferir o trabalho' }
    linkedHandoff({
      current_step: 'Rodando testes',
      pending_question: 'Qual branch?',
      work_dir: '/dev/null/pitwall-worktree',
    })
    const text = await handlers.get('baton:distill')!(null, {
      ccSessionId: PRED_CC,
      localOnly: true,
    })
    expect(text).toContain('Conferir o trabalho')
    expect(text).toContain('Auth refactor')
    expect(text).toContain('Rodando testes')
    expect(text).toContain('Qual branch?')
    expect(text).toContain('pitwall-worktree')
  })

  it('devolve o briefing destilado enriquecido com repo e feature', async () => {
    distillLookupRow = { repo_label: 'Repo 1', feature_title: 'Passagem de bastão' }
    const text = await handlers.get('baton:distill')!(null, {
      ccSessionId: PRED_CC,
      note: 'foca no parser',
    })

    expect(text).toContain('## Estado atual')
    expect(distillMock).toHaveBeenCalledWith(PRED_CC, {
      repoLabel: 'Repo 1',
      featureTitle: 'Passagem de bastão',
      note: 'foca no parser',
      children: [],
    })
  })

  it('destila mesmo sem repo/feature resolvidos', async () => {
    distillLookupRow = undefined
    await handlers.get('baton:distill')!(null, { ccSessionId: PRED_CC })
    expect(distillMock).toHaveBeenCalledWith(PRED_CC, {
      repoLabel: null,
      featureTitle: null,
      note: null,
      children: [],
    })
  })

  it('mãe: destila com as filhas e anexa a seção Filhas ativas', async () => {
    distillLookupRow = { session_id: 'sess-antiga', repo_label: 'Repo 1', feature_title: 'MC v2' }
    motherOf = 'sess-antiga'
    motherHandoffs = [
      {
        id: 'hc1',
        childSessionId: 'c1',
        task: 'Mapa',
        status: 'running',
        currentStep: 'testes',
        pendingQuestion: 'Podemos integrar?\npassword=privado',
      },
    ]
    childAliases = { c1: 'mauricio-mapa' }
    const text = (await handlers.get('baton:distill')!(null, { ccSessionId: PRED_CC })) as string
    expect(distillMock.mock.calls[0]![1]).toMatchObject({
      children: [
        { handoffId: 'hc1', alias: 'mauricio-mapa', task: 'Mapa', lastProgress: 'testes' },
      ],
    })
    expect(text).toContain('## Filhas ativas')
    expect(text).toContain('Feature: MC v2')
    expect(text).toContain('"mauricio-mapa"')
    expect(text).toContain('Podemos integrar?')
    expect(text).not.toContain('privado')
  })
})

describe('withActiveChildren', () => {
  const child = (handoffId: string, alias: string) => ({
    handoffId,
    alias,
    task: `tarefa ${handoffId}`,
    status: 'running' as const,
    lastProgress: null,
  })
  const kids = [child('h1', 'ana-a'), child('h2', 'bia-b'), child('h3', 'caio-c')]

  // O prompt da destilação mostra a seção ao LLM; se ele a copiar sem uma filha,
  // a lista dele não pode vencer a do banco — filha omitida é filha órfã.
  it('a seção do briefing é trocada pela lista do banco, mesmo se o LLM a copiou incompleta', () => {
    const briefing = [
      '## Estado atual',
      'tudo andando',
      '',
      '## Filhas ativas',
      '- "ana-a" · handoffId h1',
      '- "bia-b" · handoffId h2',
      '',
      '## Próximo passo',
      'revisar',
    ].join('\n')
    const out = withActiveChildren(briefing, kids)
    expect(out.match(/## Filhas ativas/g)).toHaveLength(1)
    expect(out).toContain('"caio-c" · handoffId h3')
    expect(out).toContain('## Próximo passo\nrevisar')
    expect(out).toContain('## Estado atual\ntudo andando')
  })

  // Regressão: o corte ia até o próximo título, e uma instrução escrita pelo
  // humano abaixo da lista (no diálogo) sumia do prompt da sucessora.
  it('preserva o que o humano escreveu abaixo da lista', () => {
    const shown = withActiveChildren('## Estado atual\nok', kids, 'Diligencia')
    const edited = `${shown}\n\nIMPORTANTE: não fazer merge antes da filha ana-a terminar.`
    const out = withActiveChildren(edited, kids, 'Diligencia')
    expect(out).toContain('IMPORTANTE: não fazer merge antes da filha ana-a terminar.')
    expect(out.match(/## Filhas ativas/g)).toHaveLength(1)
    expect(out.match(/"caio-c" · handoffId h3/g)).toHaveLength(1)
    expect(out.endsWith('"caio-c" · handoffId h3 · running · tarefa: tarefa h3')).toBe(true)
  })

  it('é idempotente: aplicar de novo não duplica a seção', () => {
    const once = withActiveChildren('## Estado atual\nok', kids)
    expect(withActiveChildren(once, kids)).toBe(once)
  })
})
