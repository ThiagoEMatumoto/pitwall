/** @vitest-environment node */
// Filha Codex no modo nativo, contra os produtores reais: SQLite com as migrations,
// handoff-store, pty-manager, git worktree e um app-server simulado por stdio.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtyExitEvent } from '../../../shared/types/ipc'
import { migrations } from '../services/migrations/index'
import { codexOriginator, codexTerminalThread } from '../services/codex-thread'
import { createRollout } from '../services/test-support/codex-rollout'
import { installCodexStub } from '../services/test-support/codex-app-server'

const seam = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  handlers: new Map<string, (event: unknown, ...args: never[]) => unknown>(),
  wakes: [] as unknown[][],
  sent: [] as unknown[],
  exits: [] as PtyExitEvent[],
  heldReason: null as string | null,
  mcp: null as null | { url: string; token: string; port: number },
}))
vi.mock('../services/db', () => ({ getDb: () => seam.db, handoffsInterruptedAtOpen: () => [] }))
vi.mock('../services/handoff/claude-trust', () => ({ preTrustClaudeDirs: () => true }))
vi.mock('electron', () => ({
  app: { getPath: () => `${process.env.TMPDIR ?? '/tmp'}/cm-test-userdata`, getVersion: () => '0' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => unknown) =>
      seam.handlers.set(channel, fn),
    on: () => {},
  },
}))
vi.mock('../services/custom-env', () => ({
  sessionSpawnEnv: () => ({ PATH: process.env.PATH }),
  createSecretRedactor: () => (text: string) => text,
}))
vi.mock('../services/feature-memory', () => ({ featureMemory: { onSessionExit: () => {} } }))
vi.mock('../services/mcp/server', () => ({ getMcpRuntime: () => seam.mcp }))
vi.mock('../services/notify', () => ({
  broadcast: (channel: string, payload: unknown) => {
    if (channel === 'pty:exit') seam.exits.push(payload as PtyExitEvent)
  },
}))
vi.mock('../services/handoff/handoff-wake', async (original) => ({
  ...(await original<typeof import('../services/handoff/handoff-wake')>()),
  getWakeQueue: () => ({
    send: (input: unknown) => {
      seam.sent.push(input)
      if (seam.heldReason)
        return { ok: true, delivered: false, queued: { id: 'q1', heldReason: seam.heldReason } }
      return Promise.resolve({ ok: true, delivered: true })
    },
  }),
  wakeMotherFor: (...args: unknown[]) => {
    seam.wakes.push(args)
    return Promise.resolve()
  },
}))

import { passBaton } from './baton'
import { registerSessionIpc, resumeChild, spawnSession } from './sessions'
import * as handoffStore from '../services/handoff-store'
import { nativeSessions, nativeCodex } from '../services/codex-native'
import { ptyManager } from '../services/pty-manager'
import { adoptSession } from '../services/handoff/adopt'
import { resumeSweptChildren } from '../services/handoff/boot-resume'
import { childLink, relinkChild } from '../services/handoff/relink'
import { messageAsleepChild } from '../services/handoff/message-asleep-child'
import { markBatonReady } from '../services/baton/readiness'
import { spawnHandoffChild } from '../services/handoff/spawn-child'
import { ensureChildWorkspace } from '../services/handoff/child-worktree'

let root: string
let repoDir: string
let stub: ReturnType<typeof installCodexStub>

function git(cwd: string, ...args: string[]) {
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    stdio: 'ignore',
  })
}

beforeEach(() => {
  vi.stubEnv('SHELL', '/bin/sh')
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-child-')))
  repoDir = join(root, 'repo')
  mkdirSync(repoDir)
  git(repoDir, 'init', '-b', 'main')
  git(repoDir, 'commit', '--allow-empty', '-m', 'init')
  stub = installCodexStub(root)
  const db = new Database(':memory:')
  seam.db = db
  for (const m of migrations) {
    db.pragma(`foreign_keys = ${m.disableForeignKeys ? 'OFF' : 'ON'}`)
    m.up(db)
  }
  db.prepare("INSERT INTO projects (id,name,created_at,updated_at) VALUES ('p1','P',1,1)").run()
  db.prepare(
    "INSERT INTO repos (id,project_id,label,path,position,created_at) VALUES ('r1','p1','Repo',?,0,1)",
  ).run(repoDir)
  db.prepare("INSERT INTO sessions (id,repo_id,status,started_at) VALUES ('mae','r1','running',1)").run()
  db.prepare("INSERT INTO app_prefs (key,value) VALUES ('codex_command',?)").run(stub.command)
  seam.wakes.length = 0
  seam.sent.length = 0
  seam.exits.length = 0
  seam.heldReason = null
  seam.mcp = null
  vi.stubEnv('CODEX_HOME', join(root, 'codex-home'))
  registerSessionIpc()
})

afterEach(async () => {
  for (const id of [...nativeSessions.keys()]) ptyManager.kill(id)
  await vi.waitFor(() => expect(nativeSessions.size).toBe(0))
  seam.db.close()
  rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function createHandoff(mode: 'plan' | 'auto-edits' | 'interactive', own = mode !== 'plan') {
  const id = crypto.randomUUID()
  const workspace = own
    ? ensureChildWorkspace({ workDir: repoDir, alias: 'impl-x', handoffId: id })
    : undefined
  return handoffStore.create({
    id,
    motherSessionId: 'mae',
    targetRepoId: 'r1',
    task: 't',
    composedPrompt: 'BRIEFING',
    mode,
    workDir: workspace?.workDir,
  })
}

// O mesmo que o session_handoff faz: spawn e vínculo no mesmo tick.
const argsOf = (id: string) =>
  JSON.parse(
    (
      seam.db.prepare('SELECT spawn_args FROM sessions WHERE id=?').get(id) as {
        spawn_args: string
      }
    ).spawn_args,
  ) as Record<string, unknown>

function dispatch(
  id: string,
  permissionMode: string | null,
  routing: { complexity?: 'complex'; codexModel?: string } = {},
) {
  const child = spawnHandoffChild({
    ...routing,
    repoId: 'r1',
    name: 'impl-x',
    motherSessionId: 'mae',
    initialPrompt: 'KICKOFF',
    systemPromptText: 'BRIEFING',
    permissionMode,
    provider: 'codex',
    handoffId: id,
  })
  handoffStore.markRunning(id, child.id)
  return child
}

describe('filha Codex nativa', () => {
  it('nasce no app-server: briefing nas instruções, kickoff depois do ready', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    expect(child).toMatchObject({ codexNative: true, title: 'impl-x', titleSource: 'manual' })
    await nativeSessions.get(child.id)!.ready
    expect(stub.calls('thread/start')[0].params).toMatchObject({ sandbox: 'read-only' })
    expect(stub.calls('thread/start')[0].params.developerInstructions).toContain('BRIEFING')
    expect(stub.calls('turn/start').map((c) => c.params.input)).toEqual([
      [{ type: 'text', text: 'KICKOFF' }],
    ])
    expect(handoffStore.get(h.id)?.status).toBe('running')
  })

  it('routes a delegated model and supported effort through the real spawn path', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan', { complexity: 'complex', codexModel: 'codex-test' })
    await nativeSessions.get(child.id)!.ready
    expect(stub.calls('thread/start')[0].params).toMatchObject({
      model: 'codex-test',
      sandbox: 'read-only',
    })
    expect(stub.calls('turn/start')[0].params.effort).toBe('xhigh')
    expect(argsOf(child.id)).toMatchObject({ model: 'codex-test', codexComplexity: 'complex' })
  })

  it('never starts work on a different model when an explicit selection is unavailable', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan', { codexModel: 'unavailable' })
    await expect(nativeSessions.get(child.id)!.ready).rejects.toThrow(/modelo/i)
    expect(stub.calls('turn/start')).toHaveLength(0)
  })

  it('keeps inherited settings if an optional catalog lookup fails', async () => {
    stub.fail('model/list')
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan', { complexity: 'complex' })
    await nativeSessions.get(child.id)!.ready
    expect(stub.calls('model/list')).toHaveLength(1)
    expect(stub.calls('turn/start')[0].params.effort).toBeUndefined()
  })

  it('edita quando o main confirma o worktree próprio do handoff', async () => {
    const h = createHandoff('auto-edits')
    const child = dispatch(h.id, 'acceptEdits')
    await nativeSessions.get(child.id)!.ready
    const [start] = stub.calls('thread/start')
    expect(start.params).toMatchObject({ sandbox: 'workspace-write' })
    expect(start.cwd).toBe(handoffStore.workDirOf(h.id))
    expect(start.cwd).not.toBe(repoDir)
  })

  it('não edita na raiz do repo, num worktree de feature, sem handoff nem no terminal', () => {
    const shared = createHandoff('auto-edits', false)
    expect(() => dispatch(shared.id, 'acceptEdits')).toThrow(/worktree próprio/)

    const own = createHandoff('auto-edits')
    seam.db
      .prepare(
        "INSERT INTO features (id,project_id,slug,title,status,doc_path,created_at,updated_at) VALUES ('f1','p1','f','F','in-progress','/x',1,1)",
      )
      .run()
    seam.db
      .prepare("INSERT INTO feature_repos (feature_id,repo_id,worktree_path) VALUES ('f1','r1',?)")
      .run(handoffStore.workDirOf(own.id))
    expect(() => dispatch(own.id, 'acceptEdits')).toThrow(/worktree próprio/)
    seam.db.prepare('DELETE FROM feature_repos').run()

    const child = {
      repoId: 'r1',
      provider: 'codex',
      handoffChild: true,
      permissionMode: 'acceptEdits',
    } as const
    expect(() => spawnSession({ ...child, codexNative: true })).toThrow(/worktree próprio/)
    expect(() => spawnSession({ ...child, handoffId: own.id })).toThrow(/worktree próprio/)
    expect(nativeSessions.size).toBe(0)
  })

  it('worktree apagado: recusa sem mudar a posse para a raiz do repo', () => {
    const h = createHandoff('auto-edits')
    const workDir = handoffStore.workDirOf(h.id)!
    rmSync(workDir, { recursive: true })
    expect(() => dispatch(h.id, 'acceptEdits')).toThrow(/worktree próprio/)
    expect(handoffStore.workDirOf(h.id)).toBe(workDir)
  })

  it.each(['thread/start', 'turn/start'])(
    'falha em %s interrompe o handoff com o motivo e avisa a mãe',
    async (method) => {
      stub.fail(method)
      const h = createHandoff('plan')
      const child = dispatch(h.id, 'plan')
      await vi.waitFor(() => expect(handoffStore.get(h.id)?.status).toBe('interrupted'))
      expect(handoffStore.get(h.id)?.error).toMatch(/Codex não iniciou/)
      expect(seam.wakes).toEqual([[h.id, 'interrupted']])
      expect(nativeCodex(child.id)).toBeUndefined()
    },
  )

  it('initialCommand continua recusado no nativo', () => {
    expect(() =>
      spawnSession({ repoId: 'r1', provider: 'codex', codexNative: true, initialCommand: '/x' }),
    ).toThrow(/terminal/)
  })
})

const invoke = (channel: string, ...args: unknown[]) =>
  Promise.resolve(seam.handlers.get(channel)!({}, ...(args as never[])))

async function stop(id: string) {
  ptyManager.kill(id)
  await vi.waitFor(() => expect(ptyManager.isRunning(id)).toBe(false))
}

// Filha que rodou o kickoff e cujo processo morreu (app fechado, crash).
async function interruptedChild(mode: 'plan' | 'auto-edits' = 'plan') {
  const h = createHandoff(mode)
  const child = dispatch(h.id, mode === 'plan' ? 'plan' : 'acceptEdits')
  await nativeSessions.get(child.id)!.ready
  await stop(child.id)
  expect(handoffStore.get(h.id)?.status).toBe('interrupted')
  return { id: h.id, childId: child.id }
}

const threadOf = (sessionId: string) =>
  JSON.parse(
    (
      seam.db.prepare('SELECT launch_json FROM sessions WHERE id=?').get(sessionId) as {
        launch_json: string
      }
    ).launch_json,
  ).codexThreadId as string

// O rollout que a CLI publica no primeiro turno de uma sessão no terminal.
function firstTurn(sessionId: string) {
  const { threadId: id, path } = createRollout(process.env.CODEX_HOME!, Date.now())
  const payload = { id, originator: codexOriginator(sessionId), cwd: repoDir, source: 'cli' }
  writeFileSync(path, JSON.stringify({ type: 'session_meta', payload }) + '\n')
}

it.each(['interrupted', 'connected', 'closed'] as const)(
  'distinguishes a terminal resume that exited before MCP discovery (%s)',
  async (outcome) => {
    seam.mcp = { url: 'http://127.0.0.1:1/mcp', token: 't', port: 1 }
    const original = spawnSession({ repoId: 'r1', provider: 'codex' })
    firstTurn(original.id)
    await stop(original.id)
    expect(seam.exits.at(-1)?.codexResumeInterrupted).toBeUndefined()
    const { id } = (await invoke('sessions:resume-codex', original.id, 'workspace')) as {
      id: string
    }
    if (outcome === 'connected') markBatonReady(id)
    if (outcome === 'closed') await invoke('sessions:kill', id)
    else await stop(id)
    await vi.waitFor(() => expect(seam.exits.at(-1)?.sessionId).toBe(id))
    expect(seam.exits.at(-1)?.codexResumeInterrupted).toBe(
      outcome === 'interrupted' ? true : undefined,
    )
  },
)

describe('retomada da filha Codex', () => {
  it('volta na mesma conversa com apelido, diretório, briefing e permissão', async () => {
    const { id, childId } = await interruptedChild('auto-edits')
    expect(handoffStore.get(id)?.resumable).toBe(true)
    expect(handoffStore.isResumableChild('interrupted', childId, 'display')).toBe(true)
    await expect(invoke('handoffs:is-resumable', id)).resolves.toBe(true)

    const resumed = (await invoke('handoffs:resume', id)) as { childSessionId: string }
    expect(resumed).toMatchObject({ id, status: 'running' })
    expect(resumed.childSessionId).not.toBe(childId)
    expect(handoffStore.childAlias(resumed.childSessionId)).toBe('impl-x')
    const [call] = stub.calls('thread/resume')
    expect(call.params).toMatchObject({ threadId: threadOf(childId), sandbox: 'workspace-write' })
    expect(call.params.developerInstructions).toContain('BRIEFING')
    expect(call.cwd).toBe(handoffStore.workDirOf(id))
    expect(stub.calls('turn/start').at(-1)?.params.input?.[0].text).toContain('Retome a tarefa')
  })

  it('não retoma quem nunca teve conversa', async () => {
    stub.fail('thread/start')
    const h = createHandoff('plan')
    dispatch(h.id, 'plan')
    await vi.waitFor(() => expect(handoffStore.get(h.id)?.status).toBe('interrupted'))
    expect(handoffStore.get(h.id)?.resumable).toBe(false)
    await expect(invoke('handoffs:resume', h.id)).rejects.toThrow(/indisponível/)
  })

  it('boot e aba restaurada ao mesmo tempo sobem um processo só', async () => {
    const { id, childId } = await interruptedChild()
    expect(resumeSweptChildren([id], resumeChild)).toEqual([id])
    const tab = (await invoke('sessions:resume-codex', childId, 'workspace')) as {
      id: string
      codexNative?: boolean
    }
    await vi.waitFor(() => expect(handoffStore.get(id)?.status).toBe('running'))
    expect(tab).toMatchObject({ id: handoffStore.get(id)?.childSessionId, codexNative: true })
    expect(nativeSessions.size).toBe(1)
    await nativeSessions.get(tab.id)!.ready
    expect(stub.calls('thread/resume')).toHaveLength(1)
    // Voltar não é pedido de trabalho.
    expect(stub.calls('turn/start')).toHaveLength(1)
  })

  it('falha ao retomar volta a interrompida com o motivo', async () => {
    const { id } = await interruptedChild()
    stub.fail('thread/resume')
    await expect(invoke('handoffs:resume', id)).rejects.toThrow()
    await vi.waitFor(() => expect(handoffStore.get(id)?.error).toMatch(/Codex não iniciou/))
    expect(handoffStore.get(id)).toMatchObject({ status: 'interrupted', resumable: true })
  })

  it('a que já entregou acorda sem reabrir o handoff nem receber trabalho', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.report(h.id, 'feito')
    await stop(child.id)
    const woken = (await invoke('handoffs:wake-child', h.id)) as { sessionId: string }
    expect(handoffStore.get(h.id)?.status).toBe('done')
    expect(stub.calls('turn/start')).toHaveLength(1)
    markBatonReady(woken.sessionId)
    await vi.waitFor(() => expect(handoffStore.get(h.id)?.childSessionId).toBe(woken.sessionId))
  })

  it('mensagem da mãe acorda a que já entregou e segue pela fila, sem esperar tela', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.report(h.id, 'feito')
    await stop(child.id)
    const sent = await messageAsleepChild(handoffStore.get(h.id)!, 'e o caso Y?', 'mae')
    expect(sent).toMatchObject({ childAlias: 'impl-x', delivered: true })
    expect(ptyManager.isRunning(sent.childSessionId)).toBe(true)
    expect(seam.sent).toEqual([
      {
        sessionId: sent.childSessionId,
        text: expect.stringContaining('e o caso Y?'),
        when: 'on-idle',
        fromSessionId: 'mae',
      },
    ])
    expect(handoffStore.get(h.id)?.status).toBe('done')
  })

  it('re-vincular não reinicia a viva que já tem a trava de filha', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    handoffStore.failIfRunning(h.id, 'x')
    expect(childLink(child.id)).toMatchObject({ state: 'relinkable', relinkRestarts: false })
  })

  it('re-vincular passa a filha de leitura do terminal para o modo nativo', async () => {
    const h = createHandoff('plan')
    const child = spawnSession({
      repoId: 'r1',
      provider: 'codex',
      name: 'impl-x',
      permissionMode: 'plan',
      handoffChild: true,
      handoffId: h.id,
    })
    handoffStore.markRunning(h.id, child.id)
    firstTurn(child.id)
    handoffStore.failIfRunning(h.id, 'x')
    expect(childLink(child.id).relinkRestarts).toBe(true)
    const relinked = await relinkChild({ sessionId: child.id })
    expect(relinked.status).toBe('running')
    expect(relinked.childSessionId).not.toBe(child.id)
    expect(nativeCodex(relinked.childSessionId!)).toBeTruthy()
    expect(handoffStore.childAlias(relinked.childSessionId)).toBe('impl-x')
    expect(stub.calls('thread/resume')).toHaveLength(1)
  })
})

// Bastão de verdade: filha Claude que edita o checkout compartilhado, sucessora Codex
// no terminal, com o usuário respondendo às aprovações.
describe('filha Claude que passou o bastão para o Codex', () => {
  async function baton(mode: 'auto-edits' | 'plan' = 'auto-edits') {
    seam.mcp = { url: 'http://127.0.0.1:1/mcp', token: 't', port: 1 }
    const permissionMode = mode === 'plan' ? 'plan' : 'acceptEdits'
    seam.db
      .prepare(
        "INSERT INTO sessions (id,cc_session_id,repo_id,title,status,started_at,spawn_args) VALUES ('filha','cc-filha','r1','impl-x','exited',1,?)",
      )
      .run(JSON.stringify({ cwd: repoDir, permissionMode, handoffChild: true }))
    const h = createHandoff(mode, false)
    handoffStore.markRunning(h.id, 'filha')
    const passed = await passBaton(
      { ccSessionId: 'cc-filha', briefing: 'contexto', task: 'seguir', provider: 'codex' } as never,
      (session) => markBatonReady(session.id),
    )
    const childId = passed.session.id
    expect(handoffStore.get(h.id)).toMatchObject({ status: 'running', childSessionId: childId })
    firstTurn(childId)
    await stop(childId)
    return { id: h.id, childId, alias: handoffStore.childAlias(childId) }
  }
  it.each([
    ['aba restaurada', (_h: string, child: string) => invoke('sessions:resume-codex', child, 'workspace')],
    ['Retomar no handoff', (h: string) => invoke('handoffs:resume', h)],
  ] as const)('volta supervisionada e vinculada: %s', async (_name, resume) => {
    const { id, childId, alias } = await baton()
    expect(handoffStore.get(id)?.status).toBe('interrupted')
    await resume(id, childId)
    await vi.waitFor(() => expect(handoffStore.get(id)?.status).toBe('running'))
    const next = handoffStore.get(id)!.childSessionId!
    expect(next).not.toBe(childId)
    expect(ptyManager.isRunning(next)).toBe(true)
    expect(nativeCodex(next)).toBeFalsy()
    expect(argsOf(next)).toMatchObject({ handoffChild: false, permissionMode: 'default', cwd: repoDir })
    expect(handoffStore.childAlias(next)).toBe(alias)
    await stop(next)
  })

  it('a de leitura volta só leitura', async () => {
    const { id } = await baton('plan')
    await invoke('handoffs:resume', id)
    const next = handoffStore.get(id)!.childSessionId!
    expect(argsOf(next)).toMatchObject({ handoffChild: false, permissionMode: 'plan' })
    await stop(next)
  })

  it('a que já entregou volta sem reabrir o handoff', async () => {
    const { id, childId } = await baton()
    handoffStore.markRunning(id, childId)
    handoffStore.report(id, 'feito')
    const session = (await invoke('sessions:resume-codex', childId)) as { id: string }
    expect(ptyManager.isRunning(session.id)).toBe(true)
    expect(handoffStore.get(id)?.status).toBe('done')
    await stop(session.id)
  })

  // A TUI do Codex abre o rollout da conversa retomada antes de qualquer turno.
  function resumingTui(delay: number) {
    const script = join(root, 'tui.cjs')
    writeFileSync(
      script,
      `const fs = require('node:fs'), root = ${JSON.stringify(join(root, 'codex-home'))}
const id = process.argv[process.argv.indexOf('resume') + 1]
const file = fs.readdirSync(root, { recursive: true }).find((f) => f.endsWith(id + '.jsonl'))
setTimeout(() => fs.openSync(root + '/' + file, 'a+'), ${delay})
setInterval(() => {}, 1000)`,
    )
    seam.db
      .prepare("UPDATE app_prefs SET value=? WHERE key='codex_command'")
      .run(`${process.execPath} ${script}`)
  }

  it('mensagem da mãe acorda a que já entregou, sem esperar por uma tela', async () => {
    const { id, childId } = await baton()
    handoffStore.markRunning(id, childId)
    handoffStore.report(id, 'feito')
    resumingTui(700)
    const sent = await messageAsleepChild(handoffStore.get(id)!, 'e o caso Y?', 'mae')
    expect(sent.delivered).toBe(true)
    expect(seam.sent).toMatchObject([{ sessionId: sent.childSessionId, when: 'on-idle' }])
    // Só foi para a fila quando já havia uma conversa para receber.
    const thread = await codexTerminalThread(
      sent.childSessionId,
      ptyManager.getPid(sent.childSessionId),
    )
    expect(thread).toMatchObject({ threadId: expect.any(String) })
    await stop(sent.childSessionId)
  })

  it('acordada com a conversa ainda abrindo: na fila, com o motivo', async () => {
    const { id, childId } = await baton()
    handoffStore.markRunning(id, childId)
    handoffStore.report(id, 'feito')
    resumingTui(0)
    seam.heldReason = 'thread-ambiguous'
    const sent = await messageAsleepChild(handoffStore.get(id)!, 'e o caso Y?', 'mae')
    expect(sent).toMatchObject({
      delivered: false,
      deliveryDetail: expect.stringContaining('trocando de conversa'),
    })
    await stop(sent.childSessionId)
  })

  it('re-vincular a viva não a reinicia como filha autônoma', async () => {
    const { id } = await baton()
    await invoke('handoffs:resume', id)
    const next = handoffStore.get(id)!.childSessionId!
    handoffStore.failIfRunning(id, 'x')
    expect(childLink(next)).toMatchObject({ state: 'relinkable', relinkRestarts: false })
    await expect(relinkChild({ sessionId: next })).resolves.toMatchObject({
      status: 'running',
      childSessionId: next,
    })
    await stop(next)
  })

  it('uma filha que nasceu autônoma continua presa à trava', async () => {
    const h = createHandoff('plan')
    const child = dispatch(h.id, 'plan')
    await nativeSessions.get(child.id)!.ready
    await stop(child.id)
    seam.db.prepare("UPDATE handoffs SET mode = 'auto-edits' WHERE id = ?").run(h.id)
    await expect(invoke('handoffs:resume', h.id)).rejects.toThrow(/worktree próprio/)
  })
})

describe('adoção de uma sessão Codex aberta à mão', () => {
  async function openByHand(prompt?: string) {
    const session = spawnSession({
      repoId: 'r1',
      provider: 'codex',
      codexNative: true,
      permissionMode: 'default',
      name: 'minha sessão',
      initialPrompt: prompt,
    })
    await nativeSessions.get(session.id)!.ready
    return session.id
  }
  const adopt = (sessionId: string, mode?: 'auto-edits') =>
    adoptSession({ sessionId, motherSessionId: 'mae', task: 'revisar o parser', mode })
  const handoffs = () => seam.db.prepare('SELECT id FROM handoffs').all()

  it('relança a mesma conversa como filha de leitura, com o kickoff da adoção', async () => {
    const id = await openByHand('oi')
    const adopted = await adopt(id)
    expect(ptyManager.isRunning(id)).toBe(false)
    expect(adopted.handoff).toMatchObject({
      status: 'running',
      mode: 'plan',
      childSessionId: adopted.childSessionId,
    })
    expect(handoffStore.workDirOf(adopted.handoff.id)).toBe(repoDir)
    expect(handoffStore.childAlias(adopted.childSessionId)).toBe(adopted.alias)
    expect(stub.calls('thread/resume')[0].params).toMatchObject({
      threadId: threadOf(id),
      sandbox: 'read-only',
    })
    expect(adopted.handoff.composedPrompt).toContain('handoff_ask')
    expect(adopted.handoff.composedPrompt).not.toContain('SendMessage')
    const kickoff = stub.calls('turn/start').at(-1)!.params.input![0].text
    expect(kickoff).toContain(adopted.alias)
    expect(kickoff).toContain('handoff_ask')
    expect(kickoff).not.toContain('SendMessage')
  })

  it('sem nenhum turno recusa e deixa a sessão viva', async () => {
    const id = await openByHand()
    await expect(adopt(id)).rejects.toThrow(/nenhum turno/)
    expect(ptyManager.isRunning(id)).toBe(true)
    expect(handoffs()).toEqual([])
  })

  it('edição num checkout compartilhado recusa antes de encerrar', async () => {
    const id = await openByHand('oi')
    await expect(adopt(id, 'auto-edits')).rejects.toThrow(/worktree próprio/)
    expect(ptyManager.isRunning(id)).toBe(true)
    expect(handoffs()).toEqual([])
  })
})
