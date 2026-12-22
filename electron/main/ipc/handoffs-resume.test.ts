/** @vitest-environment node */
// Gate do handler 'handoffs:resume' / 'handoffs:is-resumable' (Fase 3 — robustez
// de órfãos) + RELINK no 'sessions:resume' (etapa A — permanência da crew).
// Não exercita o claude real: captura os callbacks que registerSessionIpc passa a
// ipcMain.handle e o que o ptyManager receberia, e valida GATES e innerCmd.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'

// O denylist e a política da filha vivem no ARQUIVO apontado por --settings.
function settingsOf(cmd: string): { permissions?: { deny?: string[] } } {
  const m = cmd.match(/--settings '([^']+)'/)
  if (!m) throw new Error(`sem --settings no comando: ${cmd}`)
  return JSON.parse(readFileSync(m[1], 'utf8'))
}
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Handoff, Session } from '../../../shared/types/ipc'

// Captura os handlers registrados por canal.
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

// DB falso: roteia por trecho do SQL. `linkedHandoffRow` é a linha do lookup de
// relink — o filtro `dismissed_at IS NULL` é aplicado AQUI, contra o SQL real que
// o código escreveu, pra o teste do handoff dispensado valer alguma coisa.
let ccRow: Record<string, unknown> | undefined
let repoRow: { path: string; label: string } | undefined
let linkedHandoffRow: { id: string; status: string; dismissed_at: number | null } | undefined
const insertedSessionIds: string[] = []
// Tabela `sessions` EM MEMÓRIA: o INSERT do startSession e o UPDATE de título
// precisam ser observáveis pelo SELECT seguinte — é isso que permite encadear
// dois resumes e ver se o apelido sobreviveu ao primeiro.
const sessionRows = new Map<string, Record<string, unknown>>()
const titleUpdates: Array<{ id: string; title: unknown }> = []
vi.mock('../services/db', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      run: (...args: unknown[]) => {
        if (sql.includes('INSERT INTO sessions')) {
          insertedSessionIds.push(args[0] as string)
          sessionRows.set(args[0] as string, {
            id: args[0],
            repo_id: args[1],
            cc_session_id: args[2],
            title: args[3],
            title_source: null,
            pane_id: args[4],
            status: args[5],
            started_at: args[6],
            ended_at: args[7],
          })
        }
        if (sql.includes('UPDATE sessions SET title')) {
          const id = args[args.length - 1] as string
          titleUpdates.push({ id, title: args[0] })
          const row = sessionRows.get(id)
          if (row) {
            row.title = args[0]
            row.title_source = 'manual'
          }
        }
        return { changes: 1 }
      },
      get: (...args: unknown[]) => {
        if (sql.includes('FROM handoffs h')) {
          if (!linkedHandoffRow) return undefined
          if (sql.includes('dismissed_at IS NULL') && linkedHandoffRow.dismissed_at !== null) {
            return undefined
          }
          return linkedHandoffRow
        }
        if (sql.includes('FROM app_prefs')) return undefined
        if (sql.includes('FROM sessions')) return sessionRows.get(args[0] as string) ?? ccRow
        return repoRow
      },
      all: () => [],
    }),
  }),
}))

const spawns: Array<{ sessionId: string; innerCmd: string; cwd: string }> = []
let liveSessionIds: string[] = []
// Listeners de 'data' e writes ficam capturados: é por eles que o kickoff do
// relance é observável (injectInitialCommandOnFirstData injeta no 1º byte).
const dataListeners = new Set<(e: { sessionId: string }) => void>()
const writes: Array<{ sessionId: string; data: string }> = []
vi.mock('../services/pty-manager', () => ({
  ptyManager: {
    on: (event: string, cb: (e: { sessionId: string }) => void) => {
      if (event === 'data') dataListeners.add(cb)
    },
    off: (_event: string, cb: (e: { sessionId: string }) => void) => {
      dataListeners.delete(cb)
    },
    write: (sessionId: string, data: string) => {
      writes.push({ sessionId, data })
    },
    isRunning: (sessionId: string) => liveSessionIds.includes(sessionId),
    runningIds: () => [],
    spawn: (opts: { sessionId: string; args: string[]; cwd: string }) => {
      spawns.push({ sessionId: opts.sessionId, innerCmd: opts.args.join(' '), cwd: opts.cwd })
    },
  },
}))
vi.mock('../services/custom-env', () => ({ sessionSpawnEnv: () => ({}) }))
vi.mock('../services/feature-store', () => ({ get: () => null, linkedObjectiveTitles: () => [] }))
vi.mock('../services/feature-memory', () => ({ featureMemory: { onSessionExit: () => {} } }))
vi.mock('../services/mcp/server', () => ({ getMcpRuntime: () => null }))
vi.mock('../services/mcp/config', () => ({
  mcpClientConfigPath: () => '/tmp/mcp.json',
  writeSessionMcpClientConfig: () => '/tmp/mcp.json',
  removeSessionMcpConfig: () => {},
}))
vi.mock('../services/notify', () => ({ broadcast: () => {} }))

let transcriptPath: string | null = null
vi.mock('../services/session-activity', () => ({
  sessionActivityService: {},
  findTranscriptPath: () => transcriptPath,
  buildSessionsFileIndex: () => new Map(),
  readTranscriptTitle: () => null,
  readTail: () => null,
  deriveEnrichment: () => ({}),
  isPidAlive: () => false,
  mapStatus: () => 'idle',
}))

let handoff: Handoff | null = null
// Dona atual do diretório (findActiveWriterByWorkDir): a filha que escreve e que o
// índice da 057 deixaria ativa. null = diretório livre.
let activeOwner: Handoff | null = null
let workDir: string | null = '/tmp/repo'
vi.mock('../services/handoff-store', () => ({
  get: () => handoff,
  workDirOf: () => workDir,
  findActiveWriterByWorkDir: vi.fn(() => activeOwner),
  setWorkDir: vi.fn(),
  adoptResumedConversation: vi.fn(() => []),
  HandoffDuplicateError: class extends Error {
    readonly code = 'HANDOFF_DUPLICATE'
    constructor(readonly existing: Handoff) {
      super(`Repo-alvo já tem um handoff ativo (${existing.id})`)
    }
  },
  markRunning: vi.fn((_id: string, childSessionId: string) => ({
    ...(handoff as Handoff),
    status: 'running',
    childSessionId,
  })),
  getByChildSession: () => null,
  failIfRunning: () => null,
  latestManualTitleOfCc: () => null,
}))

import { registerSessionIpc, resumeHandoffChild } from './sessions'
import { wakeHandoffChild } from '../services/handoff/spawn-child'
import { HANDOFF_CHILD_DENY } from '../services/spawn-flags'
import * as handoffStore from '../services/handoff-store'
const markRunning = vi.mocked(handoffStore.markRunning)
const setWorkDir = vi.mocked(handoffStore.setWorkDir)
const findActiveWriterByWorkDir = vi.mocked(handoffStore.findActiveWriterByWorkDir)

function baseHandoff(over: Partial<Handoff> = {}): Handoff {
  return {
    id: 'h1',
    motherSessionId: null,
    targetRepoId: 'r1',
    targetRepoLabel: 'Repo 1',
    childSessionId: 'child-internal-1',
    featureId: null,
    task: 't',
    contextJson: null,
    composedPrompt: 'p',
    status: 'interrupted',
    mode: 'interactive',
    currentStep: null,
    stepUpdatedAt: null,
    pendingQuestion: null,
    questionAskedAt: null,
    summary: null,
    error: 'Sessão-filha encerrada sem reportar conclusão',
    createdAt: 1,
    updatedAt: 1,
    consumedAt: null,
    fromRepoId: null,
    outcome: null,
    dismissedAt: null,
    resumable: false,
    predecessorSessionId: null,
    endedByUserAt: null,
    childAsleep: false,
    ...over,
  }
}

const VALID_CC = '11111111-2222-3333-4444-555555555555'

function resetSeams(): void {
  handlers.clear()
  markRunning.mockClear()
  setWorkDir.mockClear()
  findActiveWriterByWorkDir.mockClear()
  spawns.length = 0
  writes.length = 0
  dataListeners.clear()
  insertedSessionIds.length = 0
  sessionRows.clear()
  titleUpdates.length = 0
  liveSessionIds = []
  handoff = null
  activeOwner = null
  workDir = '/tmp/repo'
  ccRow = undefined
  repoRow = undefined
  linkedHandoffRow = undefined
  transcriptPath = null
  registerSessionIpc()
}

describe('handoffs:resume / handoffs:is-resumable gates', () => {
  beforeEach(resetSeams)

  function resume(id = 'h1') {
    return handlers.get('handoffs:resume')!(null, id)
  }
  function isResumable(id = 'h1'): boolean {
    return handlers.get('handoffs:is-resumable')!(null, id) as boolean
  }

  it('rejeita resume de handoff rejected/failed', () => {
    for (const status of ['rejected', 'failed'] as const) {
      handoff = baseHandoff({ status })
      expect(() => resume()).toThrow(/Não dá pra retomar/)
    }
    expect(markRunning).not.toHaveBeenCalled()
  })

  // O relink precisa cobrir running/needs_input ÓRFÃOS (o reconcileStuck pode
  // ainda não ter passado), então o guard é "não-terminal", não "== interrupted":
  // esses status passam do guard e param só no gate de cc_session_id/transcript.
  it('aceita status não-terminais além de interrupted (running/needs_input)', () => {
    ccRow = { cc_session_id: null }
    for (const status of ['running', 'needs_input', 'pending', 'approved'] as const) {
      handoff = baseHandoff({ status })
      expect(() => resume()).toThrow(/cc_session_id/)
    }
  })

  // Substituído por force (ou repo ocupado por outro): o índice recusaria o
  // markRunning. A recusa tem que vir ANTES do spawn — senão sobe uma PTY editando
  // o repo sem vínculo com handoff nenhum.
  it('repo ocupado por OUTRO handoff: recusa sem spawnar PTY', () => {
    const wt = mkdtempSync(join(tmpdir(), 'wt-owned-'))
    try {
      handoff = baseHandoff()
      workDir = wt
      activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
      ccRow = { cc_session_id: VALID_CC }
      transcriptPath = '/tmp/t.jsonl'
      repoRow = { path: '/tmp/repo', label: 'Repo 1' }
      expect(() => resume()).toThrow(/handoff ativo \(h2\)/)
      expect(spawns).toHaveLength(0)
      expect(markRunning).not.toHaveBeenCalled()
    } finally {
      rmSync(wt, { recursive: true, force: true })
    }
  })

  // Filha que já entregou não volta a ser writer ativa: retomar não disputa a
  // posse nem reabre o handoff.
  it('handoff done: retoma com outro handoff ativo no diretório, sem markRunning', () => {
    const wt = mkdtempSync(join(tmpdir(), 'wt-done-'))
    try {
      handoff = baseHandoff({ status: 'done', mode: 'auto-edits' })
      workDir = wt
      activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
      ccRow = { cc_session_id: VALID_CC }
      transcriptPath = '/tmp/t.jsonl'
      repoRow = { path: '/tmp/repo', label: 'Repo 1' }
      const updated = resume() as Handoff
      expect(spawns).toHaveLength(1)
      expect(spawns[0].cwd).toBe(wt)
      expect(updated.status).toBe('done')
      expect(markRunning).not.toHaveBeenCalled()
    } finally {
      rmSync(wt, { recursive: true, force: true })
    }
  })

  // Worktree removido do disco: a filha cai na raiz do repo, que é OUTRO
  // diretório e portanto outra posse. A checagem tem que ser contra a raiz.
  describe('worktree sumiu do disco', () => {
    let repoDir: string
    beforeEach(() => {
      repoDir = mkdtempSync(join(tmpdir(), 'repo-root-'))
      workDir = join(repoDir, '.worktrees', 'gone')
      ccRow = { cc_session_id: VALID_CC }
      transcriptPath = '/tmp/t.jsonl'
      repoRow = { path: repoDir, label: 'Repo 1' }
    })
    afterEach(() => rmSync(repoDir, { recursive: true, force: true }))

    it('raiz livre: sobe na raiz e transfere a posse pra ela', () => {
      handoff = baseHandoff()
      resume()
      expect(findActiveWriterByWorkDir).toHaveBeenCalledWith(repoDir)
      expect(setWorkDir).toHaveBeenCalledWith('h1', repoDir)
      expect(spawns[0].cwd).toBe(repoDir)
      expect(markRunning).toHaveBeenCalled()
    })

    it('raiz com outra filha que escreve: recusa com mensagem clara, sem PTY', () => {
      handoff = baseHandoff({ mode: 'auto-edits' })
      activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
      expect(() => resume()).toThrow(/não existe mais.*outra filha que escreve \(h2/)
      expect(spawns).toHaveLength(0)
      expect(setWorkDir).not.toHaveBeenCalled()
      expect(markRunning).not.toHaveBeenCalled()
    })

    it('a própria filha como dona da raiz não conta como conflito', () => {
      handoff = baseHandoff()
      activeOwner = baseHandoff()
      resume()
      expect(spawns[0].cwd).toBe(repoDir)
    })

    it('handoff done sobe na raiz sem disputar nem transferir a posse', () => {
      handoff = baseHandoff({ status: 'done', mode: 'auto-edits' })
      activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
      resume()
      expect(spawns[0].cwd).toBe(repoDir)
      expect(setWorkDir).not.toHaveBeenCalled()
      expect(markRunning).not.toHaveBeenCalled()
    })

    it('filha plan sobe na raiz sem disputar posse', () => {
      handoff = baseHandoff({ mode: 'plan' })
      activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
      resume()
      expect(spawns[0].cwd).toBe(repoDir)
      expect(setWorkDir).not.toHaveBeenCalled()
    })
  })

  // Revisora em plan não disputa a posse: retoma mesmo com a writer no checkout.
  it('filha plan retoma com outra filha escrevendo no mesmo diretório', () => {
    handoff = baseHandoff({ mode: 'plan' })
    activeOwner = baseHandoff({ id: 'h2', status: 'running', childSessionId: 'other' })
    ccRow = { cc_session_id: VALID_CC }
    transcriptPath = '/tmp/t.jsonl'
    repoRow = { path: '/tmp/repo', label: 'Repo 1' }
    expect(() => resume()).not.toThrow()
    expect(spawns).toHaveLength(1)
  })

  // O relance volta pro diretório que a filha ocupava (a chave da posse), não pra
  // raiz do repo.
  it('retoma no work_dir gravado quando ele existe no disco', () => {
    const wt = mkdtempSync(join(tmpdir(), 'wt-resume-'))
    try {
      handoff = baseHandoff()
      workDir = wt
      ccRow = { cc_session_id: VALID_CC }
      transcriptPath = '/tmp/t.jsonl'
      repoRow = { path: '/tmp/repo', label: 'Repo 1' }
      resume()
      expect(spawns[0].cwd).toBe(wt)
    } finally {
      rmSync(wt, { recursive: true, force: true })
    }
  })

  it('rejeita resume quando não há cc_session_id válido', () => {
    handoff = baseHandoff()
    ccRow = { cc_session_id: null }
    expect(() => resume()).toThrow(/cc_session_id/)
  })

  it('rejeita resume quando o transcript não existe (não-resumível)', () => {
    handoff = baseHandoff()
    ccRow = { cc_session_id: VALID_CC }
    transcriptPath = null
    expect(() => resume()).toThrow(/transcript/)
  })

  it('is-resumable: false quando não interrompido; true quando interrompido + transcript', () => {
    handoff = baseHandoff({ status: 'failed' })
    ccRow = { cc_session_id: VALID_CC }
    transcriptPath = '/tmp/t.jsonl'
    expect(isResumable()).toBe(false)

    handoff = baseHandoff() // interrupted
    expect(isResumable()).toBe(true)

    transcriptPath = null
    expect(isResumable()).toBe(false)
  })
})

// O bug que esta suíte tranca: retomar a filha por uma superfície NORMAL
// (switcher, palette, modal) caía no sessions:resume, que gerava um sessions.id
// novo e nunca atualizava handoffs.child_session_id — o handoff apontava pra um
// id morto, a filha sumia do painel e voltava sem apelido nem --settings.
describe('sessions:resume — relink da filha de handoff', () => {
  beforeEach(() => {
    resetSeams()
    repoRow = { path: '/tmp', label: 'Repo 1' }
    transcriptPath = '/tmp/t.jsonl'
  })

  function sessionsResume() {
    return (
      handlers.get('sessions:resume')!(null, {
        repoId: 'r1',
        ccSessionId: VALID_CC,
      }) as { session: { id: string; ccSessionId: string | null } }
    ).session
  }

  function linkedChild(status: string, over: Partial<Handoff> = {}): void {
    handoff = baseHandoff({ status: status as Handoff['status'], ...over })
    linkedHandoffRow = { id: 'h1', status, dismissed_at: over.dismissedAt ?? null }
    ccRow = {
      id: 'child-internal-1',
      repo_id: 'r1',
      cc_session_id: VALID_CC,
      title: 'alias-filha',
      title_source: 'manual',
      pane_id: null,
      status: 'exited',
      started_at: 1,
      ended_at: 2,
    }
  }

  it('relinka o handoff (child_session_id vira o novo sessions.id) e volta a running', () => {
    linkedChild('interrupted')
    const session = sessionsResume()

    expect(session.id).not.toBe('child-internal-1')
    expect(session.ccSessionId).toBe(VALID_CC)
    expect(markRunning).toHaveBeenCalledWith('h1', session.id)
    expect(markRunning.mock.results[0].value).toMatchObject({
      status: 'running',
      childSessionId: session.id,
    })
    // Volta COM o endereço do peer e aceitando mensagem da mãe.
    expect(spawns).toHaveLength(1)
    expect(spawns[0].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[0].innerCmd).toContain('--settings')
    expect(spawns[0].innerCmd).toContain(`--resume ${VALID_CC}`)
  })

  it('relinka também filha ÓRFÃ ainda marcada running (antes do reconcileStuck)', () => {
    linkedChild('running')
    const session = sessionsResume()
    expect(markRunning).toHaveBeenCalledWith('h1', session.id)
  })

  // Dispensar tira o card de vista, não desfaz o vínculo: a filha dispensada volta
  // como filha (apelido + --settings), não como sessão comum no nível de mãe.
  it('handoff DISPENSADO no Crew Dock também relinka', () => {
    linkedChild('interrupted', { dismissedAt: 1700000000000 })
    const session = sessionsResume()

    expect(markRunning).toHaveBeenCalledWith('h1', session.id)
    expect(spawns).toHaveLength(1)
    expect(spawns[0].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[0].innerCmd).toContain('--settings')
  })

  // Retomar não reabre: a filha que entregou volta com a identidade dela, e o
  // handoff não passa por markRunning.
  it('handoff DONE volta como filha (apelido + --settings) sem markRunning', () => {
    linkedChild('done')
    sessionsResume()

    expect(markRunning).not.toHaveBeenCalled()
    expect(spawns).toHaveLength(1)
    expect(spawns[0].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[0].innerCmd).toContain('--settings')
  })

  it('handoff rejected/failed não relinka — segue o caminho normal', () => {
    for (const status of ['rejected', 'failed']) {
      resetSeams()
      repoRow = { path: '/tmp', label: 'Repo 1' }
      transcriptPath = '/tmp/t.jsonl'
      linkedChild(status)
      sessionsResume()
      expect(markRunning).not.toHaveBeenCalled()
      expect(spawns[0].innerCmd).not.toContain('--settings')
    }
  })

  // Dois PTYs sobre o mesmo transcript, e dois xterms brigando pelo resize da
  // mesma PTY: nada disso pode acontecer só porque o usuário clicou "retomar".
  it('filha VIVA não spawna PTY novo — devolve a sessão existente', () => {
    linkedChild('running')
    liveSessionIds = ['child-internal-1']

    const session = sessionsResume()

    expect(spawns).toHaveLength(0)
    expect(insertedSessionIds).toHaveLength(0)
    expect(markRunning).not.toHaveBeenCalled()
    expect(session.id).toBe('child-internal-1')
  })
})

// O kickoff é o 1º (e único) turno da filha relançada. Três coisas precisam ser
// verdade ao mesmo tempo: o painel (handoffs:resume) não pode mudar de texto
// (guard de não-regressão), a adoção precisa conseguir substituí-lo — a sessão
// adotada nunca viu briefing nenhum —, e o relink pelo switcher NÃO pode injetar
// nada: quem retomou foi o usuário, e a sessão sairia trabalhando sozinha.
describe('resumeHandoffChild — kickoff do relance', () => {
  beforeEach(() => {
    resetSeams()
    vi.useFakeTimers()
    repoRow = { path: '/tmp', label: 'Repo 1' }
    transcriptPath = '/tmp/t.jsonl'
    handoff = baseHandoff()
    linkedHandoffRow = { id: 'h1', status: 'interrupted', dismissed_at: null }
    ccRow = {
      id: 'child-internal-1',
      repo_id: 'r1',
      cc_session_id: VALID_CC,
      title: 'alias-filha',
      title_source: 'manual',
      pane_id: null,
      status: 'exited',
      started_at: 1,
      ended_at: 2,
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // Dispara o 1º byte da PTY nova e vence o debounce da injeção.
  function injectedCommands(sessionId: string): string[] {
    for (const listener of [...dataListeners]) listener({ sessionId })
    vi.advanceTimersByTime(1000)
    return writes.filter((w) => w.sessionId === sessionId).map((w) => w.data)
  }

  it('painel (handoffs:resume): mantém o texto original de retomar a tarefa', () => {
    handlers.get('handoffs:resume')!(null, 'h1')
    const cmds = injectedCommands(insertedSessionIds[0])
    expect(cmds).toHaveLength(1)
    expect(cmds[0]).toContain('Retome a tarefa do handoff (handoffId="h1") de onde parou.')
    expect(cmds[0]).toContain('handoff_report com handoffId="h1"')
  })

  it('com kickoff: injeta UM comando, o do chamador (nada de 2º turno)', () => {
    const { session } = resumeHandoffChild('h1', { kickoff: 'Você foi ADOTADA — apelido X' })
    const cmds = injectedCommands(session.id)
    expect(cmds).toHaveLength(1)
    expect(cmds[0]).toContain('Você foi ADOTADA — apelido X')
    expect(cmds[0]).not.toContain('Retome a tarefa do handoff')
  })

  // O bug: o usuário abre pelo switcher uma sessão que um dia foi filha e ela
  // começa a trabalhar sozinha, sem ele ter pedido nada.
  it('relink pelo switcher: relinka a identidade mas NÃO injeta kickoff', () => {
    const { session } = handlers.get('sessions:resume')!(null, {
      repoId: 'r1',
      ccSessionId: VALID_CC,
    }) as { session: { id: string } }

    expect(injectedCommands(session.id)).toHaveLength(0)
    // A identidade continua sendo restaurada: apelido, settings e relink.
    expect(spawns[0].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[0].innerCmd).toContain('--settings')
    expect(markRunning).toHaveBeenCalledWith('h1', session.id)
  })

  // Trabalho entregue: o relance devolve a sessão, não manda refazer a tarefa.
  it('handoff done: nem o kickoff do painel é injetado', () => {
    handoff = baseHandoff({ status: 'done' })
    handlers.get('handoffs:resume')!(null, 'h1')
    expect(spawns).toHaveLength(1)
    expect(injectedCommands(insertedSessionIds[0])).toHaveLength(0)
  })

  it('sem kickoff explícito: resumeHandoffChild não injeta nada', () => {
    const { session } = resumeHandoffChild('h1')
    expect(injectedCommands(session.id)).toHaveLength(0)
  })

  // Acordar a filha que dorme (card "Dormindo" e handoff_message da mãe): o mesmo
  // relance, com a identidade dela, e sem mandar trabalhar.
  it('handoffs:wake-child: sobe a filha concluída sem kickoff e devolve a sessão acordada', () => {
    handoff = baseHandoff({ status: 'done' })
    const woken = handlers.get('handoffs:wake-child')!(null, 'h1') as {
      handoff: Handoff
      sessionId: string
    }
    expect(spawns).toHaveLength(1)
    expect(woken.sessionId).toBe(insertedSessionIds[0])
    expect(woken.handoff.status).toBe('done')
    expect(markRunning).not.toHaveBeenCalled()
    expect(spawns[0].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[0].innerCmd).toContain('--settings')
    expect(injectedCommands(woken.sessionId)).toHaveLength(0)
  })

  it('handoffs:wake-child com a filha já viva: devolve a sessão dela, sem segundo processo', () => {
    handoff = baseHandoff({ status: 'done' })
    liveSessionIds = ['child-internal-1']
    const woken = handlers.get('handoffs:wake-child')!(null, 'h1') as { sessionId: string }
    expect(spawns).toHaveLength(0)
    expect(woken.sessionId).toBe('child-internal-1')
  })

  it('seam do MCP (wakeHandoffChild): o mesmo relance, sem kickoff', () => {
    handoff = baseHandoff({ status: 'done' })
    const session = wakeHandoffChild('h1') as Session
    expect(spawns).toHaveLength(1)
    expect(session.id).toBe(insertedSessionIds[0])
    expect(injectedCommands(session.id)).toHaveLength(0)
  })
})

// O apelido é o ENDEREÇO do peer, e cada resume cria uma LINHA NOVA em `sessions`.
// Se o alias não for re-carimbado nessa linha, o resume SEGUINTE não o acha e o
// endereço da filha muda sozinho — exatamente o que a permanência veio consertar.
describe('resumeHandoffChild — permanência do apelido entre resumes', () => {
  beforeEach(() => {
    resetSeams()
    repoRow = { path: '/tmp', label: 'Repo 1' }
    transcriptPath = '/tmp/t.jsonl'
    handoff = baseHandoff()
    ccRow = {
      id: 'child-internal-1',
      repo_id: 'r1',
      cc_session_id: VALID_CC,
      title: 'alias-filha',
      title_source: 'manual',
      pane_id: null,
      status: 'exited',
      started_at: 1,
      ended_at: 2,
    }
  })

  it('carimba title/manual na linha nova (activeSessionNames enxerga o apelido)', () => {
    const { session } = resumeHandoffChild('h1')
    expect(titleUpdates).toContainEqual({ id: session.id, title: 'alias-filha' })
    expect(session.title).toBe('alias-filha')
    expect(session.titleSource).toBe('manual')
  })

  it('SEGUNDO resume consecutivo mantém o mesmo endereço', () => {
    const first = resumeHandoffChild('h1')
    // markRunning re-aponta o handoff pra linha nova — é dela que o 2º resume
    // vai ler o apelido.
    handoff = baseHandoff({ childSessionId: first.session.id })

    const second = resumeHandoffChild('h1')

    expect(spawns).toHaveLength(2)
    expect(spawns[1].innerCmd).toContain("-n 'alias-filha'")
    expect(spawns[1].innerCmd).not.toContain('handoff: Repo 1')
    expect(second.session.title).toBe('alias-filha')
  })
})

// Uma filha em `plan` que volta do resume podendo editar é regressão de
// permissão, não de UX: o modo do handoff tem que ir junto no relance.
describe('resumeHandoffChild — permissões preservadas no relance', () => {
  beforeEach(() => {
    resetSeams()
    repoRow = { path: '/tmp', label: 'Repo 1' }
    transcriptPath = '/tmp/t.jsonl'
    ccRow = {
      id: 'child-internal-1',
      repo_id: 'r1',
      cc_session_id: VALID_CC,
      title: 'alias-filha',
      title_source: 'manual',
      pane_id: null,
      status: 'exited',
      started_at: 1,
      ended_at: 2,
    }
  })

  it('modo plan volta como --permission-mode plan (sem virar editável)', () => {
    handoff = baseHandoff({ mode: 'plan' })
    resumeHandoffChild('h1')
    expect(spawns[0].innerCmd).toContain("--permission-mode 'plan'")
    // Read-only no settings do processo: sobrevive ao ExitPlanMode aprovado.
    expect(settingsOf(spawns[0].innerCmd).permissions?.deny).toEqual(
      expect.arrayContaining(['Edit', 'Write', 'NotebookEdit']),
    )
  })

  it('modo auto-edits volta com acceptEdits + denylist da filha', () => {
    handoff = baseHandoff({ mode: 'auto-edits' })
    resumeHandoffChild('h1')
    expect(spawns[0].innerCmd).toContain("--permission-mode 'acceptEdits'")
    expect(spawns[0].innerCmd).not.toContain('--disallowedTools')
    // Filha recebe o deny PRÓPRIO no arquivo de settings: sem `git push:*` nem
    // `rm:*`, que anulariam o allow de push de feat/* e o ask de rm.
    const deny = settingsOf(spawns[0].innerCmd).permissions?.deny ?? []
    expect(deny).toEqual(expect.arrayContaining(HANDOFF_CHILD_DENY))
    expect(deny).not.toContain('Bash(git push:*)')
    expect(deny).not.toContain('Bash(rm:*)')
  })

  it('modo interactive fica sem flag (default do claude) e sem denylist', () => {
    handoff = baseHandoff({ mode: 'interactive' })
    resumeHandoffChild('h1')
    expect(spawns[0].innerCmd).not.toContain('--permission-mode')
    expect(spawns[0].innerCmd).not.toContain('--disallowedTools')
  })
})
